package com.ngaext;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** 取密文 + 解密（支持 PrivateBin v2 / v1、重定向域名校验、响应体上限与自定义信任站点）。 */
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
        int hash = urlWithFragment.indexOf('#');
        if (hash < 0) throw new IllegalArgumentException("链接缺少解密密钥片段");
        String base = urlWithFragment.substring(0, hash);
        String fragment = normalizeFragment(urlWithFragment.substring(hash + 1));
        if (fragment.isEmpty()) throw new IllegalArgumentException("解密密钥为空");

        String json = fetch(base, extraHosts);
        if (json.contains("\"status\":1")) throw new IllegalStateException("密文不存在或已过期");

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
                throw new IllegalArgumentException("解密密钥包含无效 Base58 字符");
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

    /** PrivateBin 阅后即焚链接格式为 #-<Base58Key>；剥离前缀 "-" 后再校验/解密。 */
    static String normalizeFragment(String fragment) {
        String f = fragment == null ? "" : fragment.trim();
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

    /** 只允许内置 PrivateBin 站点或用户显式添加的合法 HTTPS 域名 */
    static boolean isAllowedUrl(String url, String[] extraHosts) {
        try {
            URL u = new URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost();
            if (host == null || host.isEmpty()) return false;
            host = host.toLowerCase(Locale.ROOT);
            if (host.equals("paste.to")
                    || host.equals("disroot.org")
                    || host.endsWith(".disroot.org")
                    || host.equals("privatebin.net")
                    || host.equals("paste.mozilla.org")
                    || host.equals("bin.idrix.fr")) {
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
                c.setRequestProperty("X-Requested-With", "JSONHttpRequest");
                c.setRequestProperty("Accept", "application/json");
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
                if (!body.trim().startsWith("{")) {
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
