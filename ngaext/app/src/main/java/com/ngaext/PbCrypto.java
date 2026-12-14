package com.ngaext;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.zip.Inflater;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * PrivateBin v2（AES-GCM + PBKDF2-SHA256）与 v1（SJCL AES-CCM/GCM + PBKDF2-SHA256）解密器。
 */
public final class PbCrypto {

    private static final String B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    static final int MAX_INFLATE_BYTES = 10 * 1024 * 1024;
    private static final int[] B64_INV = new int[128];

    static {
        Arrays.fill(B64_INV, -1);
        String alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (int i = 0; i < alpha.length(); i++) B64_INV[alpha.charAt(i)] = i;
        B64_INV['-'] = 62;
        B64_INV['_'] = 63;
    }

    private PbCrypto() {}

    public static final class DecryptResult {
        public final String text;
        public final String format;
        public final String attachment;
        public final String attachmentName;
        public final String matchedPassword;

        DecryptResult(String text, String format, String attachment, String attachmentName, String matchedPassword) {
            this.text = text;
            this.format = format == null || format.isEmpty() ? "plaintext" : format;
            this.attachment = attachment == null ? "" : attachment;
            this.attachmentName = attachmentName == null ? "" : attachmentName;
            this.matchedPassword = matchedPassword == null ? "" : matchedPassword;
        }
    }

    static final class ParsedPaste {
        final boolean isV1;
        final byte[] ct;
        final byte[] iv;
        final byte[] salt;
        final int iterations;
        final int keyBits;
        final int tagBits;
        final String mode;
        final byte[] aad;
        final String compression;
        final String format;

        ParsedPaste(boolean isV1, byte[] ct, byte[] iv, byte[] salt, int iterations, int keyBits,
                    int tagBits, String mode, byte[] aad, String compression, String format) {
            this.isV1 = isV1;
            this.ct = ct;
            this.iv = iv;
            this.salt = salt;
            this.iterations = iterations;
            this.keyBits = keyBits;
            this.tagBits = tagBits;
            this.mode = mode;
            this.aad = aad;
            this.compression = compression;
            this.format = format;
        }
    }

    private static void logInfo(String msg) {
        try {
            android.util.Log.i("ngaext", msg);
        } catch (Throwable ignored) {
        }
    }

    static ParsedPaste parse(String json) {
        if (json == null || json.isEmpty()) throw new IllegalArgumentException("空响应");
        int a = json.indexOf("\"adata\":");
        if (a < 0) {
            return parseV1(json);
        }

        String ctB64 = jsonField(json, "ct");
        if (ctB64 == null) throw new IllegalArgumentException("不是有效的 PrivateBin 响应");

        int start = json.indexOf('[', a + 8);
        String arr = extractArray(json, start);
        if (arr == null) throw new IllegalArgumentException("adata 解析失败");
        String adataRaw = unescapeJson(arr);
        String inner = firstArray(adataRaw);
        if (inner == null) throw new IllegalArgumentException("adata 解析失败");

        String[] parts = inner.substring(1, inner.length() - 1).split(",");
        if (parts.length < 8) throw new IllegalArgumentException("adata 字段不足");

        byte[] iv = decodeB64(parts[0].replace("\"", "").trim());
        byte[] salt = decodeB64(parts[1].replace("\"", "").trim());
        int iterations = Integer.parseInt(parts[2].trim());
        int keyBits = Integer.parseInt(parts[3].trim());
        String compression = parts[7].replace("\"", "").trim();
        String format = extractFormatFromAdata(adataRaw);

        validateParams(iterations, keyBits, iv.length, salt.length, false);
        return new ParsedPaste(false, decodeB64(ctB64), iv, salt, iterations, keyBits, 128, "gcm",
                adataRaw.getBytes(StandardCharsets.UTF_8), compression, format);
    }

    private static ParsedPaste parseV1(String json) {
        String innerJson = json;
        String dataStr = jsonField(json, "data");
        if (dataStr != null) {
            innerJson = dataStr;
        } else {
            int di = json.indexOf("\"data\":");
            if (di >= 0) {
                int brace = json.indexOf('{', di + 7);
                if (brace >= 0) {
                    String obj = extractObject(json, brace);
                    if (obj != null) innerJson = obj;
                }
            }
        }
        String ctB64 = jsonField(innerJson, "ct");
        String ivB64 = jsonField(innerJson, "iv");
        String saltB64 = jsonField(innerJson, "salt");
        if (ctB64 == null || ivB64 == null || saltB64 == null) {
            throw new IllegalArgumentException("不是有效的 PrivateBin 响应");
        }
        int iterations = jsonIntField(innerJson, "iter", 10000);
        int keyBits = jsonIntField(innerJson, "ks", 256);
        int tagBits = jsonIntField(innerJson, "ts", 64);
        String mode = jsonField(innerJson, "mode");
        if (mode == null || mode.isEmpty()) mode = "ccm";
        String adataStr = jsonField(innerJson, "adata");
        if (adataStr == null) adataStr = "";

        byte[] iv = decodeB64(ivB64);
        byte[] salt = decodeB64(saltB64);
        validateParams(iterations, keyBits, iv.length, salt.length, true);
        if (tagBits != 64 && tagBits != 96 && tagBits != 128) {
            throw new IllegalArgumentException("AES-CCM tag 长度异常");
        }
        return new ParsedPaste(true, decodeB64(ctB64), iv, salt, iterations, keyBits, tagBits,
                mode.toLowerCase(java.util.Locale.ROOT),
                adataStr.getBytes(StandardCharsets.UTF_8), "zlib", "plaintext");
    }

    private static void validateParams(int iterations, int keyBits, int ivLen, int saltLen, boolean isV1) {
        if (iterations < 1 || iterations > 1000000) {
            throw new IllegalArgumentException("PBKDF2 迭代次数异常");
        }
        if (keyBits != 128 && keyBits != 192 && keyBits != 256) {
            throw new IllegalArgumentException("AES 密钥长度异常");
        }
        if (ivLen < 7 || ivLen > (isV1 ? 32 : 16)) {
            throw new IllegalArgumentException("AES IV 长度异常");
        }
        if (saltLen < 4 || saltLen > 64) {
            throw new IllegalArgumentException("PBKDF2 salt 长度异常");
        }
    }

    private static String extractFormatFromAdata(String adataRaw) {
        int closeInner = adataRaw.indexOf(']');
        if (closeInner < 0) return "plaintext";
        String rest = adataRaw.substring(closeInner + 1);
        int q1 = rest.indexOf('"');
        if (q1 < 0) return "plaintext";
        int q2 = rest.indexOf('"', q1 + 1);
        if (q2 < 0) return "plaintext";
        String fmt = rest.substring(q1 + 1, q2);
        return fmt.isEmpty() ? "plaintext" : fmt;
    }

    public static String decryptPaste(String json, String fragment, String password) throws Exception {
        ParsedPaste parsed = parse(json);
        return decryptParsed(parsed, fragment, password).text;
    }

    static DecryptResult decryptParsed(ParsedPaste p, String fragment, String password) throws Exception {
        if (p.isV1) {
            return decryptV1(p, fragment, password);
        }
        long t1 = System.currentTimeMillis();
        byte[] keyBytes = pad32(base58(fragment));
        byte[] secret;
        if (password != null && password.length() > 0) {
            byte[] pw = password.getBytes(StandardCharsets.UTF_8);
            secret = new byte[keyBytes.length + pw.length];
            System.arraycopy(keyBytes, 0, secret, 0, keyBytes.length);
            System.arraycopy(pw, 0, secret, keyBytes.length, pw.length);
        } else {
            secret = keyBytes;
        }

        byte[] aesKey = pbkdf2(secret, p.salt, p.iterations, p.keyBits / 8);
        long t2 = System.currentTimeMillis();
        byte[] plain = gcm(aesKey, p.iv, p.aad, p.ct, p.tagBits);
        long t3 = System.currentTimeMillis();
        logInfo("crypto pbkdf2=" + (t2 - t1) + "ms gcm=" + (t3 - t2) + "ms");

        byte[] payload = "zlib".equals(p.compression) ? inflateRawOrThrow(plain) : plain;
        String text = new String(payload, StandardCharsets.UTF_8);
        return buildResult(text, p.format, password);
    }

    private static DecryptResult decryptV1(ParsedPaste p, String fragment, String password) throws Exception {
        long t1 = System.currentTimeMillis();
        byte[][] secrets;
        if (password == null || password.isEmpty()) {
            byte[] utf8Frag = fragment.getBytes(StandardCharsets.UTF_8);
            byte[] b64Frag = null;
            try { b64Frag = decodeB64(fragment); } catch (Throwable ignored) {}
            secrets = (b64Frag != null && b64Frag.length > 0) ? new byte[][]{utf8Frag, b64Frag} : new byte[][]{utf8Frag};
        } else {
            String pwSha = sha256Hex(password);
            secrets = new byte[][]{
                    (fragment + pwSha).getBytes(StandardCharsets.UTF_8),
                    (fragment + password).getBytes(StandardCharsets.UTF_8)
            };
        }

        Exception last = null;
        for (byte[] secret : secrets) {
            try {
                byte[] aesKey = pbkdf2(secret, p.salt, p.iterations, p.keyBits / 8);
                byte[] plain = "gcm".equals(p.mode)
                        ? gcm(aesKey, p.iv, p.aad, p.ct, p.tagBits)
                        : ccmDecrypt(aesKey, p.iv, p.aad, p.ct, p.tagBits);
                long t2 = System.currentTimeMillis();
                logInfo("crypto v1=" + (t2 - t1) + "ms");
                String text = decodeV1Plaintext(plain);
                return buildResult(text, "plaintext", password);
            } catch (Exception e) {
                last = e;
            }
        }
        throw last != null ? last : new IllegalArgumentException("v1 解密失败");
    }

    private static String decodeV1Plaintext(byte[] plain) {
        String rawText = new String(plain, StandardCharsets.UTF_8);
        String trimmed = rawText.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            return rawText;
        }
        try {
            byte[] inf1 = inflateRawOrThrow(plain);
            return new String(inf1, StandardCharsets.UTF_8);
        } catch (Throwable ignored) {
        }
        try {
            byte[] inf2 = inflateRawOrThrow(decodeB64(trimmed));
            return new String(inf2, StandardCharsets.UTF_8);
        } catch (Throwable ignored) {
        }
        return rawText;
    }

    private static DecryptResult buildResult(String jsonOrText, String format, String password) {
        String body = jsonField(jsonOrText, "paste");
        String att = jsonField(jsonOrText, "attachment");
        String attName = jsonField(jsonOrText, "attachment_name");
        String text = body != null ? body : jsonOrText;
        return new DecryptResult(text, format, att, attName, password);
    }

    static byte[] decodeB64(String s) {
        if (s == null) return new byte[0];
        ByteArrayOutputStream out = new ByteArrayOutputStream((s.length() * 3) / 4 + 4);
        int buf = 0, bits = 0;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '=' || ch <= ' ') continue;
            if (ch >= 128) throw new IllegalArgumentException("非法 Base64 字符");
            int val = B64_INV[ch];
            if (val < 0) throw new IllegalArgumentException("非法 Base64 字符");
            buf = (buf << 6) | val;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((buf >>> bits) & 0xFF);
            }
        }
        return out.toByteArray();
    }

    static String sha256Hex(String s) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] d = md.digest(s.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(64);
        for (byte b : d) sb.append(String.format("%02x", b & 0xFF));
        return sb.toString();
    }

    static byte[] base58(String s) {
        BigInteger n = BigInteger.ZERO;
        BigInteger base = BigInteger.valueOf(58);
        for (int i = 0; i < s.length(); i++) {
            int d = B58.indexOf(s.charAt(i));
            if (d < 0) throw new IllegalArgumentException("非法 base58 字符: " + s.charAt(i));
            n = n.multiply(base).add(BigInteger.valueOf(d));
        }
        byte[] mag = n.toByteArray();
        if (mag.length > 1 && mag[0] == 0) mag = Arrays.copyOfRange(mag, 1, mag.length);
        int zeros = 0;
        while (zeros < s.length() && s.charAt(zeros) == '1') zeros++;
        byte[] out = new byte[zeros + mag.length];
        System.arraycopy(mag, 0, out, zeros, mag.length);
        return out;
    }

    static byte[] pad32(byte[] in) {
        if (in.length == 32) return in;
        if (in.length > 32) throw new IllegalArgumentException("密钥长度异常: " + in.length);
        byte[] out = new byte[32];
        System.arraycopy(in, 0, out, 32 - in.length, in.length);
        return out;
    }

    static byte[] pbkdf2(byte[] secret, byte[] salt, int iterations, int keyLen) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] k = secret.length > 64 ? md.digest(secret) : secret;
        byte[] ipad = new byte[64];
        byte[] opad = new byte[64];
        Arrays.fill(ipad, (byte) 0x36);
        Arrays.fill(opad, (byte) 0x5c);
        for (int i = 0; i < k.length; i++) {
            ipad[i] ^= k[i];
            opad[i] ^= k[i];
        }
        int blocks = (keyLen + 31) / 32;
        byte[] out = new byte[blocks * 32];
        byte[] u1 = new byte[32];
        byte[] u2 = new byte[32];
        byte[] t = new byte[32];
        byte[] inner = new byte[32];
        byte[] counter = new byte[4];
        for (int b = 1; b <= blocks; b++) {
            counter[0] = (byte) (b >>> 24);
            counter[1] = (byte) (b >>> 16);
            counter[2] = (byte) (b >>> 8);
            counter[3] = (byte) b;
            hmac2(md, ipad, opad, salt, counter, inner, u1);
            System.arraycopy(u1, 0, t, 0, 32);
            for (int c = 1; c < iterations; c++) {
                hmac1(md, ipad, opad, u1, inner, u2);
                for (int i = 0; i < 32; i++) t[i] ^= u2[i];
                byte[] swap = u1;
                u1 = u2;
                u2 = swap;
            }
            System.arraycopy(t, 0, out, (b - 1) * 32, 32);
        }
        return keyLen == out.length ? out : Arrays.copyOf(out, keyLen);
    }

    private static void hmac2(MessageDigest md, byte[] ipad, byte[] opad, byte[] p1, byte[] p2, byte[] inner, byte[] out) throws Exception {
        md.update(ipad);
        md.update(p1);
        md.update(p2);
        md.digest(inner, 0, 32);
        md.update(opad);
        md.update(inner);
        md.digest(out, 0, 32);
    }

    private static void hmac1(MessageDigest md, byte[] ipad, byte[] opad, byte[] p1, byte[] inner, byte[] out) throws Exception {
        md.update(ipad);
        md.update(p1);
        md.digest(inner, 0, 32);
        md.update(opad);
        md.update(inner);
        md.digest(out, 0, 32);
    }

    static byte[] gcm(byte[] key, byte[] iv, byte[] aad, byte[] ct, int tagBits) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(tagBits, iv));
        if (aad != null && aad.length > 0) c.updateAAD(aad);
        return c.doFinal(ct);
    }

    /** RFC 3610 AES-CCM 解密（匹配 SJCL 的 L 长度与 nonce 截断规则） */
    static byte[] ccmDecrypt(byte[] key, byte[] iv, byte[] aad, byte[] ct, int tagBits) throws Exception {
        int tLen = tagBits / 8;
        if (ct.length < tLen) throw new IllegalArgumentException("CCM 密文过短");
        int msgLen = ct.length - tLen;
        int L = 2;
        while (L < 4 && (msgLen >>> (8 * L)) > 0) L++;
        if (L < 15 - iv.length) L = 15 - iv.length;
        int nLen = 15 - L;

        Cipher aes = Cipher.getInstance("AES/ECB/NoPadding");
        aes.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"));

        byte[] ctr = new byte[16];
        ctr[0] = (byte) (L - 1);
        System.arraycopy(iv, 0, ctr, 1, nLen);
        byte[] s0 = aes.doFinal(ctr);

        byte[] tag = new byte[tLen];
        for (int i = 0; i < tLen; i++) tag[i] = (byte) (ct[msgLen + i] ^ s0[i]);

        byte[] plain = new byte[msgLen];
        int off = 0, blkIdx = 1;
        while (off < msgLen) {
            for (int j = 0; j < L; j++) ctr[15 - j] = (byte) (blkIdx >>> (8 * j));
            byte[] ks = aes.doFinal(ctr);
            int take = Math.min(16, msgLen - off);
            for (int k = 0; k < take; k++) plain[off + k] = (byte) (ct[off + k] ^ ks[k]);
            off += take;
            blkIdx++;
        }

        byte[] blk = new byte[16];
        blk[0] = (byte) (((aad != null && aad.length > 0) ? 64 : 0) | (((tLen - 2) / 2) << 3) | (L - 1));
        System.arraycopy(iv, 0, blk, 1, nLen);
        for (int lj = 0; lj < L; lj++) blk[15 - lj] = (byte) (msgLen >>> (8 * lj));
        byte[] mac = aes.doFinal(blk);

        if (aad != null && aad.length > 0) {
            int aLen = aad.length;
            byte[] hdr = aLen < 0xFF00
                    ? new byte[]{(byte) (aLen >>> 8), (byte) aLen}
                    : new byte[]{(byte) 0xFF, (byte) 0xFE, (byte) (aLen >>> 24), (byte) (aLen >>> 16), (byte) (aLen >>> 8), (byte) aLen};
            byte[] aadBuf = new byte[hdr.length + aLen];
            System.arraycopy(hdr, 0, aadBuf, 0, hdr.length);
            System.arraycopy(aad, 0, aadBuf, hdr.length, aLen);
            for (int ao = 0; ao < aadBuf.length; ao += 16) {
                for (int ak = 0; ak < 16 && ao + ak < aadBuf.length; ak++) mac[ak] ^= aadBuf[ao + ak];
                mac = aes.doFinal(mac);
            }
        }

        for (int mo = 0; mo < msgLen; mo += 16) {
            for (int mk = 0; mk < 16 && mo + mk < msgLen; mk++) mac[mk] ^= plain[mo + mk];
            mac = aes.doFinal(mac);
        }

        int diff = 0;
        for (int ti = 0; ti < tLen; ti++) diff |= (mac[ti] ^ tag[ti]);
        if (diff != 0) throw new IllegalArgumentException("CCM tag verify failed");
        return plain;
    }

    static byte[] inflateRawOrThrow(byte[] in) {
        Inflater inf = new Inflater(true);
        try {
            inf.setInput(in);
            byte[] buf = new byte[8192];
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            while (!inf.finished()) {
                int n = inf.inflate(buf);
                if (n == 0) {
                    if (inf.needsInput() || inf.needsDictionary()) break;
                } else {
                    if (out.size() + n > MAX_INFLATE_BYTES) {
                        throw new IllegalArgumentException("解压内容超过大小上限");
                    }
                    out.write(buf, 0, n);
                }
            }
            return out.toByteArray();
        } catch (IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalArgumentException("deflate 解压失败", e);
        } finally {
            inf.end();
        }
    }

    /** 兼容旧调用签名（遇到损坏数据返回 null） */
    static byte[] inflateRaw(byte[] in) {
        try {
            return inflateRawOrThrow(in);
        } catch (IllegalArgumentException e) {
            if (e.getMessage() != null && e.getMessage().contains("大小上限")) throw e;
            return null;
        }
    }

    static String unescapeJson(String s) {
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                char e = s.charAt(i + 1);
                switch (e) {
                    case 'n': sb.append('\n'); i++; break;
                    case 'r': sb.append('\r'); i++; break;
                    case 't': sb.append('\t'); i++; break;
                    case 'b': sb.append('\b'); i++; break;
                    case 'f': sb.append('\f'); i++; break;
                    case 'u': {
                        boolean ok = false;
                        if (i + 5 < s.length()) {
                            try {
                                sb.append((char) Integer.parseInt(s.substring(i + 2, i + 6), 16));
                                i += 5;
                                ok = true;
                            } catch (NumberFormatException ignored) { }
                        }
                        if (!ok) { sb.append(e); i++; }
                        break;
                    }
                    default: sb.append(e); i++;
                }
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    static String extractArray(String json, int start) {
        if (json == null || start < 0 || start >= json.length() || json.charAt(start) != '[') return null;
        int depth = 0;
        boolean inStr = false, esc = false;
        for (int i = start; i < json.length(); i++) {
            char c = json.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (c == '\\') esc = true;
                else if (c == '"') inStr = false;
            } else {
                if (c == '"') inStr = true;
                else if (c == '[') depth++;
                else if (c == ']') {
                    depth--;
                    if (depth == 0) return json.substring(start, i + 1);
                }
            }
        }
        return null;
    }

    static String extractObject(String json, int start) {
        if (json == null || start < 0 || start >= json.length() || json.charAt(start) != '{') return null;
        int depth = 0;
        boolean inStr = false, esc = false;
        for (int i = start; i < json.length(); i++) {
            char c = json.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (c == '\\') esc = true;
                else if (c == '"') inStr = false;
            } else {
                if (c == '"') inStr = true;
                else if (c == '{') depth++;
                else if (c == '}') {
                    depth--;
                    if (depth == 0) return json.substring(start, i + 1);
                }
            }
        }
        return null;
    }

    static String firstArray(String s) {
        int depth = 0, start = -1;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '[') {
                depth++;
                if (depth == 2 && start < 0) start = i;
            } else if (c == ']') {
                depth--;
                if (depth == 1 && start >= 0) return s.substring(start, i + 1);
            }
        }
        return null;
    }

    static int jsonIntField(String json, String field, int def) {
        String pat = "\"" + field + "\"";
        int i = json.indexOf(pat);
        if (i < 0) return def;
        i = json.indexOf(':', i + pat.length());
        if (i < 0) return def;
        i++;
        while (i < json.length() && Character.isWhitespace(json.charAt(i))) i++;
        int start = i;
        while (i < json.length() && Character.isDigit(json.charAt(i))) i++;
        if (i == start) return def;
        try { return Integer.parseInt(json.substring(start, i)); } catch (Exception e) { return def; }
    }

    static String jsonField(String json, String field) {
        if (json == null) return null;
        String pat = "\"" + field + "\"";
        int i = json.indexOf(pat);
        while (i >= 0) {
            int colon = i + pat.length();
            while (colon < json.length() && Character.isWhitespace(json.charAt(colon))) colon++;
            if (colon < json.length() && json.charAt(colon) == ':') {
                int j = colon + 1;
                while (j < json.length() && Character.isWhitespace(json.charAt(j))) j++;
                if (j < json.length() && json.charAt(j) == '"') {
                    return readJsonString(json, j + 1);
                }
                return null;
            }
            i = json.indexOf(pat, i + pat.length());
        }
        return null;
    }

    private static String readJsonString(String text, int start) {
        StringBuilder sb = new StringBuilder();
        int i = start;
        while (i < text.length()) {
            char c = text.charAt(i);
            if (c == '\\') {
                i++;
                if (i >= text.length()) break;
                char e = text.charAt(i);
                switch (e) {
                    case 'n': sb.append('\n'); break;
                    case 'r': sb.append('\r'); break;
                    case 't': sb.append('\t'); break;
                    case 'b': sb.append('\b'); break;
                    case 'f': sb.append('\f'); break;
                    case 'u':
                        if (i + 4 < text.length()) {
                            try {
                                sb.append((char) Integer.parseInt(text.substring(i + 1, i + 5), 16));
                                i += 4;
                            } catch (NumberFormatException ignored) { }
                        }
                        break;
                    default: sb.append(e);
                }
                i++;
                continue;
            }
            if (c == '"') break;
            sb.append(c);
            i++;
        }
        return sb.toString();
    }

    /** 兼容旧测试与单测调用 */
    static String extractPasteField(String text) {
        return jsonField(text, "paste");
    }
}
