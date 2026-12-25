package com.ngaext;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** 取密文 + 解密（支持 PrivateBin v2 / v1 与 notes.henr.ee，重定向域名校验、响应体上限与自定义信任站点）。 */
public final class PbClient {

    private static final int MAX_PASSWORDS = 8;
    private static final int MAX_KEY_LENGTHS = 4;
    static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
    private static final int MAX_REDIRECTS = 3;

    private PbClient() {}

    public static String resolve(String urlWithFragment, String password) throws Exception {
        return resolveMulti(urlWithFragment, new String[]{password == null ? "" : password});
    }

    public static String resolveMulti(String urlWithFragment, String[] passwords) throws Exception {
        return resolveMulti(urlWithFragment, passwords, null).text;
    }

    public static PbCrypto.DecryptResult resolveMulti(String urlWithFragment, String[] passwords, String[] extraHosts) throws Exception {
        if (!isAllowedUrl(urlWithFragment, extraHosts)) {
            throw new IllegalArgumentException("不支持的链接域名");
        }
        if (isHenrNoteUrl(urlWithFragment)) {
            return resolveHenrNote(urlWithFragment, passwords);
        }
        if (plainPasteRawUrl(urlWithFragment) != null) {
            return resolvePlainPaste(urlWithFragment, extraHosts);
        }
        int hash = urlWithFragment.indexOf('#');
        if (hash < 0) throw new IllegalArgumentException("链接缺少解密密钥片段");
        String base = urlWithFragment.substring(0, hash);
        String fragment = normalizeFragment(urlWithFragment.substring(hash + 1));
        if (fragment.isEmpty()) throw new IllegalArgumentException("解密密钥为空");

        String json = fetch(base, extraHosts);
        if (json.contains("\"status\":1")) {
            throw new IllegalStateException("外链已失效（内容不存在、已过期或服务已停止维护）");
        }

        PbCrypto.ParsedPaste parsed = PbCrypto.parse(json);
        String[] pws = normalize(passwords);

        Exception last = null;
        if (parsed.isV1) {
            if (!fragment.matches("[A-Za-z0-9+/=_-]+")) {
                throw new IllegalArgumentException("v1 解密密钥格式无效");
            }
            for (String pw : pws) {
                try {
                    return PbCrypto.decryptParsed(parsed, fragment, pw);
                } catch (Exception e) {
                    last = e;
                }
            }
        } else {
            if (!fragment.matches("[1-9A-HJ-NP-Za-km-z]+")) {
                int validPrefix = 0;
                String b58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
                while (validPrefix < fragment.length() && b58.indexOf(fragment.charAt(validPrefix)) >= 0) {
                    validPrefix++;
                }
                if (validPrefix >= 20 && validPrefix < fragment.length()) {
                    fragment = fragment.substring(0, Math.min(validPrefix, 46));
                } else {
                    throw new IllegalArgumentException("解密密钥包含无效 Base58 字符");
                }
            }
            int[] lens = keyLengths(fragment);
            for (String pw : pws) {
                for (int len : lens) {
                    try {
                        return PbCrypto.decryptParsed(parsed, fragment.substring(0, len), pw);
                    } catch (Exception e) {
                        last = e;
                    }
                }
            }
        }

        if (last != null) {
            String msg = last.getMessage();
            if (msg != null && (msg.contains("GCM") || msg.contains("CCM"))) {
                throw new IllegalArgumentException("密码不匹配或密钥不完整");
            }
            throw new IllegalArgumentException(msg == null ? "解析失败" : msg);
        }
        throw new IllegalArgumentException("解析失败");
    }

    static boolean isHenrNoteUrl(String url) {
        return henrNoteId(url) != null;
    }

    static String henrNoteId(String url) {
        try {
            URL u = new URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return null;
            if (!"notes.henr.ee".equalsIgnoreCase(u.getHost())) return null;
            String path = u.getPath();
            if (path == null) return null;
            while (path.startsWith("/")) path = path.substring(1);
            while (path.endsWith("/")) path = path.substring(0, path.length() - 1);
            if (!path.matches("[A-Za-z0-9_-]{3,64}")) return null;
            String cleaned = path.replaceFirst("(?:19|20)\\d{2}-\\d{1,2}-\\d{1,2}$", "")
                    .replaceFirst("\\d{1,2}-\\d{1,2}$", "");
            if (cleaned.length() < 3) cleaned = path;
            if (cleaned.equalsIgnoreCase("paste") || cleaned.equalsIgnoreCase("api")) return null;
            return cleaned;
        } catch (Throwable t) {
            return null;
        }
    }

    /** notes.henr.ee：GET /api/fetch/<id> 返回 JSON；未加密笔记直接取 markdown 正文。 */
    static PbCrypto.DecryptResult resolveHenrNote(String url, String[] passwords) throws Exception {
        String id = henrNoteId(url);
        if (id == null) throw new IllegalArgumentException("不支持的笔记链接格式");
        String json;
        try {
            json = fetch("https://notes.henr.ee/api/fetch/" + id, null);
        } catch (IOException e) {
            String msg = String.valueOf(e.getMessage());
            if (msg.contains("HTTP 404") || msg.contains("HTTP 410")) {
                throw new IllegalArgumentException("外链已失效（笔记不存在或已被删除）");
            }
            throw e;
        }
        return parseHenrNoteJson(json, passwords);
    }

    static PbCrypto.DecryptResult parseHenrNoteJson(String json, String[] passwords) throws Exception {
        if (json == null || json.trim().isEmpty()) throw new IllegalArgumentException("笔记响应为空");
        String metaError = PbCrypto.jsonField(json, "error");
        if (metaError != null && !metaError.isEmpty()) {
            if (metaError.toLowerCase(Locale.ROOT).contains("found")
                    || metaError.toLowerCase(Locale.ROOT).contains("deleted")
                    || metaError.toLowerCase(Locale.ROOT).contains("expired")) {
                throw new IllegalArgumentException("外链已失效（笔记不存在或已被删除）");
            }
            throw new IllegalArgumentException(metaError);
        }
        String content = PbCrypto.jsonField(json, "content");
        if (content == null) throw new IllegalArgumentException("笔记内容解析失败");
        String enc = PbCrypto.jsonField(json, "encryptionMethod");
        if (enc == null || enc.isEmpty() || "null".equalsIgnoreCase(enc)) {
            return new PbCrypto.DecryptResult(content, "markdown", "", "", "");
        }
        String[] pws = normalize(passwords);
        Exception last = null;
        for (String pw : pws) {
            if (pw == null || pw.isEmpty()) continue;
            try {
                String text = decryptHenrEncrypted(content, pw);
                return new PbCrypto.DecryptResult(text, "markdown", "", "", pw);
            } catch (Exception e) {
                last = e;
            }
        }
        if (last != null) throw new IllegalArgumentException("密码不匹配或密钥不正确");
        throw new IllegalArgumentException("该外链需要密码或密钥");
    }

    static String decryptHenrEncrypted(String contentB64, String keyOrPassword) throws Exception {
        byte[] blob = PbCrypto.decodeB64(contentB64);
        byte[] key;
        byte[] iv;
        byte[] ct;
        if (keyOrPassword.length() >= 44) {
            key = PbCrypto.decodeB64(keyOrPassword);
            if (blob.length <= 12) throw new IllegalArgumentException("密文过短");
            iv = java.util.Arrays.copyOfRange(blob, 0, 12);
            ct = java.util.Arrays.copyOfRange(blob, 12, blob.length);
        } else {
            if (blob.length <= 44) throw new IllegalArgumentException("密文过短");
            byte[] salt = java.util.Arrays.copyOfRange(blob, 0, 32);
            iv = java.util.Arrays.copyOfRange(blob, 32, 44);
            ct = java.util.Arrays.copyOfRange(blob, 44, blob.length);
            key = PbCrypto.pbkdf2(keyOrPassword.getBytes(StandardCharsets.UTF_8), salt, 1500000, 32);
        }
        byte[] plain = PbCrypto.gcm(key, iv, null, ct, 128);
        return new String(plain, StandardCharsets.UTF_8);
    }

    /** PrivateBin 阅后即焚链接格式为 #-<Base58Key>；剥离前缀 "-" 后再校验/解密。 */
    static String normalizeFragment(String fragment) {
        String f = fragment == null ? "" : fragment.trim();
        // NGA 楼层 textContent 会把隐藏外链与后面的日期连在一起，如 KEY2025-11-29
        f = f.replaceFirst("(?:19|20)\\d{2}-\\d{1,2}-\\d{1,2}$", "");
        f = f.replaceFirst("\\d{1,2}-\\d{1,2}$", "");
        if (f.length() > 1 && f.charAt(0) == '-' && f.substring(1).matches("[1-9A-HJ-NP-Za-km-z]+")) {
            return f.substring(1);
        }
        return f;
    }

    static String[] normalize(String[] in) {
        if (in == null || in.length == 0) return new String[]{""};
        java.util.LinkedHashSet<String> set = new java.util.LinkedHashSet<>();
        set.add("");
        for (String s : in) {
            if (s == null) continue;
            String v = s.trim();
            if (v.length() == 0) continue;
            if (v.length() > 128) v = v.substring(0, 128);
            set.add(v);
            if (set.size() >= MAX_PASSWORDS) break;
        }
        return set.toArray(new String[0]);
    }

    static int[] keyLengths(String fragment) {
        int max = Math.min(fragment.length(), 46);
        java.util.LinkedHashSet<Integer> set = new java.util.LinkedHashSet<>();
        for (int len : new int[]{44, 43, 45, 46}) {
            if (len > max) continue;
            try {
                if (PbCrypto.base58(fragment.substring(0, len)).length == 32) set.add(len);
            } catch (Throwable ignored) {
            }
        }
        if (set.isEmpty()) {
            for (int len : new int[]{max, 44, 43, 45, 46}) {
                if (len <= max && len >= 40) set.add(len);
            }
        }
        int[] out = new int[Math.min(set.size(), MAX_KEY_LENGTHS)];
        int i = 0;
        for (int v : set) {
            if (i >= out.length) break;
            out[i++] = v;
        }
        return out;
    }

    static boolean isAllowedUrl(String url) {
        return isAllowedUrl(url, null);
    }

    static String plainPasteRawUrl(String url) {
        try {
            URL u = new URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return null;
            String host = u.getHost();
            if (host == null) return null;
            host = host.toLowerCase(Locale.ROOT);
            String path = u.getPath() == null ? "" : u.getPath();
            while (path.endsWith("/")) path = path.substring(0, path.length() - 1);
            if (path.length() < 2) return null;
            if (host.equals("rentry.co") || host.equals("rentry.org")) {
                return "https://" + host + (path.endsWith("/raw") ? path : (path + "/raw"));
            }
            if (host.equals("pastebin.com")) {
                return "https://pastebin.com" + (path.startsWith("/raw/") ? path : ("/raw" + path));
            }
            if (host.equals("dpaste.org")) {
                return "https://dpaste.org" + (path.endsWith("/raw") ? path : (path + "/raw"));
            }
            if (host.equals("dpaste.com")) {
                return "https://dpaste.com" + (path.endsWith(".txt") ? path : (path + ".txt"));
            }
            if (host.equals("paste.rs")) {
                return "https://paste.rs" + path;
            }
            if (host.equals("paste.ee")) {
                return "https://paste.ee" + (path.startsWith("/p/") ? ("/r/" + path.substring(3)) : path);
            }
            if (host.equals("pastes.io")) {
                return "https://pastes.io" + (path.startsWith("/raw/") ? path : ("/raw" + path));
            }
            if (host.equals("paste.debian.net")) {
                return "https://paste.debian.net" + (path.startsWith("/plain/") ? path : ("/plain" + path));
            }
            if (host.equals("bpa.st")) {
                return "https://bpa.st" + (path.startsWith("/raw/") ? path : ("/raw" + path));
            }
            if (host.equals("pastecode.io")) {
                return "https://pastecode.io" + (path.startsWith("/raw/") ? path : ("/raw" + path));
            }
            if (host.equals("paste.c-net.org")) {
                return "https://paste.c-net.org" + path;
            }
            if (host.equals("termbin.com")) {
                return "https://termbin.com" + path;
            }
            if (host.equals("hastebin.com")) {
                return "https://hastebin.com" + (path.startsWith("/raw/") ? path : ("/raw" + path));
            }
            if (host.equals("paste.centos.org")) {
                if (path.startsWith("/view/raw/")) return "https://paste.centos.org" + path;
                if (path.startsWith("/view/")) return "https://paste.centos.org/view/raw/" + path.substring(6);
                return "https://paste.centos.org/view/raw" + path;
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    static PbCrypto.DecryptResult resolvePlainPaste(String url, String[] extraHosts) throws Exception {
        String rawUrl = plainPasteRawUrl(url);
        if (rawUrl == null) throw new IllegalArgumentException("不支持的纯文本粘贴板链接");
        String host = domainOf(url).toLowerCase(Locale.ROOT);
        String body;
        try {
            body = fetchRaw(rawUrl, extraHosts, false);
        } catch (IOException e) {
            String msg = String.valueOf(e.getMessage());
            if (msg.contains("HTTP 404") || msg.contains("HTTP 410")) {
                throw new IllegalArgumentException("外链已失效（内容不存在或已被删除）");
            }
            throw e;
        }
        String fmt = (host.equals("rentry.co") || host.equals("rentry.org")) ? "markdown" : "plaintext";
        return new PbCrypto.DecryptResult(body, fmt, "", "", "");
    }

    /** 只允许内置 PrivateBin/粘贴板站点或用户显式添加的合法 HTTPS 域名 */
    static boolean isAllowedUrl(String url, String[] extraHosts) {
        try {
            URL u = new URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost();
            if (host == null || host.isEmpty()) return false;
            host = host.toLowerCase(Locale.ROOT);
            if (host.equals("paste.to")
                    || host.equals("notes.henr.ee")
                    || host.equals("disroot.org")
                    || host.endsWith(".disroot.org")
                    || host.equals("privatebin.net")
                    || host.equals("paste.mozilla.org")
                    || host.equals("bin.idrix.fr")
                    || host.equals("paste.plus")
                    || host.equals("privatebin.cc")
                    || host.equals("anonpaste.org")
                    || host.equals("0bin.ch")
                    || host.equals("bin.bloat.cat")
                    || host.equals("bin.0xfc.de")
                    || host.equals("bin.2255.me")
                    || host.equals("bin.outv.im")
                    || host.equals("bin.garbaye.fr")
                    || host.equals("0g.gg")
                    || host.equals("0.0g.gg")
                    || host.equals("03c.de")
                    || host.equals("paste.utilibre.org")
                    || host.equals("paste.coalserver.de")
                    || host.equals("paste.dunkelheit.org")
                    || host.equals("paste.encrypt.co.il")
                    || host.equals("privatebin.oxidizer.de")
                    || host.equals("privatebin.unige.ch")
                    || host.equals("p.bittenbyt.es")
                    || host.equals("rentry.co")
                    || host.equals("rentry.org")
                    || host.equals("pastebin.com")
                    || host.equals("dpaste.org")
                    || host.equals("dpaste.com")
                    || host.equals("paste.rs")
                    || host.equals("paste.ee")
                    || host.equals("pastes.io")
                    || host.equals("paste.debian.net")
                    || host.equals("bpa.st")
                    || host.equals("pastecode.io")
                    || host.equals("paste.c-net.org")
                    || host.equals("termbin.com")
                    || host.equals("hastebin.com")
                    || host.equals("paste.centos.org")) {
                return true;
            }
            if (extraHosts != null) {
                for (String raw : extraHosts) {
                    String eh = sanitizeHost(raw);
                    if (eh != null && eh.equals(host)) return true;
                }
            }
            return false;
        } catch (Throwable t) {
            return false;
        }
    }

    static String sanitizeHost(String raw) {
        if (raw == null) return null;
        String s = raw.trim().toLowerCase(Locale.ROOT);
        if (s.startsWith("https://")) s = s.substring(8);
        else if (s.startsWith("http://")) s = s.substring(7);
        int slash = s.indexOf('/');
        if (slash >= 0) s = s.substring(0, slash);
        int colon = s.indexOf(':');
        if (colon >= 0) s = s.substring(0, colon);
        if (!s.matches("[a-z0-9.-]{3,120}") || !s.contains(".") || s.startsWith(".") || s.endsWith(".")) {
            return null;
        }
        return s;
    }

    static String fetch(String url) throws IOException {
        return fetch(url, null);
    }

    static String fetch(String url, String[] extraHosts) throws IOException {
        return fetchRaw(url, extraHosts, true);
    }

    static String fetchRaw(String url, String[] extraHosts, boolean expectJson) throws IOException {
        String current = url;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!isAllowedUrl(current, extraHosts)) {
                throw new IOException("重定向目标不在信任域名白名单内");
            }
            HttpURLConnection c = (HttpURLConnection) new URL(current).openConnection();
            try {
                c.setRequestMethod("GET");
                c.setConnectTimeout(15000);
                c.setReadTimeout(25000);
                c.setInstanceFollowRedirects(false);
                if (expectJson) {
                    c.setRequestProperty("X-Requested-With", "JSONHttpRequest");
                    c.setRequestProperty("Accept", "application/json");
                } else {
                    c.setRequestProperty("Accept", "text/plain,*/*");
                }
                c.setRequestProperty("Accept-Encoding", "gzip");
                c.setRequestProperty("Connection", "keep-alive");
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 12; wv) AppleWebKit/537.36");
                int code = c.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    if (loc == null || loc.isEmpty()) throw new IOException("重定向缺少 Location");
                    current = new URL(new URL(current), loc).toString();
                    continue;
                }
                if (code != 200) throw new IOException("HTTP " + code);

                InputStream is = c.getInputStream();
                String encoding = c.getContentEncoding();
                if (encoding != null && encoding.toLowerCase(Locale.ROOT).contains("gzip")) {
                    is = new java.util.zip.GZIPInputStream(is);
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                int total = 0;
                while ((n = is.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_RESPONSE_BYTES) {
                        throw new IOException("站点响应超过大小上限（8MB）");
                    }
                    out.write(buf, 0, n);
                }
                is.close();
                String body = new String(out.toByteArray(), StandardCharsets.UTF_8);
                if (!body.isEmpty() && body.charAt(0) == '\uFEFF') body = body.substring(1);
                if (expectJson && !body.trim().startsWith("{")) {
                    throw new IOException("站点返回了非 PrivateBin 内容（可能正在维护或被拦截）");
                }
                return body;
            } catch (IOException e) {
                c.disconnect();
                throw e;
            }
        }
        throw new IOException("重定向次数过多");
    }

    static String domainOf(String url) {
        try {
            return new URL(url).getHost();
        } catch (Exception e) {
            return "unknown";
        }
    }
}
