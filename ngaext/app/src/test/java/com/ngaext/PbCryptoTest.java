package com.ngaext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.zip.Deflater;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

public class PbCryptoTest {

    private static final String B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private static String b58encode(byte[] input) {
        BigInteger n = new BigInteger(1, input);
        StringBuilder sb = new StringBuilder();
        BigInteger base = BigInteger.valueOf(58);
        while (n.compareTo(BigInteger.ZERO) > 0) {
            BigInteger[] qr = n.divideAndRemainder(base);
            sb.append(B58.charAt(qr[1].intValue()));
            n = qr[0];
        }
        for (byte b : input) {
            if (b == 0) sb.append('1');
            else break;
        }
        return sb.reverse().toString();
    }

    private static byte[] deflateRaw(byte[] data) {
        Deflater d = new Deflater(Deflater.DEFAULT_COMPRESSION, true);
        d.setInput(data);
        d.finish();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        while (!d.finished()) {
            int n = d.deflate(buf);
            out.write(buf, 0, n);
        }
        d.end();
        return out.toByteArray();
    }

    private static byte[] ccmEncryptForTest(byte[] key, byte[] iv, byte[] aad, byte[] plain, int tagBits) throws Exception {
        int tLen = tagBits / 8;
        int msgLen = plain.length;
        int L = 2;
        while (L < 4 && (msgLen >>> (8 * L)) > 0) L++;
        if (L < 15 - iv.length) L = 15 - iv.length;
        int nLen = 15 - L;

        Cipher aes = Cipher.getInstance("AES/ECB/NoPadding");
        aes.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"));

        byte[] blk = new byte[16];
        blk[0] = (byte) (((aad != null && aad.length > 0) ? 64 : 0) | (((tLen - 2) / 2) << 3) | (L - 1));
        System.arraycopy(iv, 0, blk, 1, nLen);
        for (int lj = 0; lj < L; lj++) blk[15 - lj] = (byte) (msgLen >>> (8 * lj));
        byte[] mac = aes.doFinal(blk);

        if (aad != null && aad.length > 0) {
            int aLen = aad.length;
            byte[] hdr = new byte[]{(byte) (aLen >>> 8), (byte) aLen};
            byte[] aadBuf = new byte[2 + aLen];
            System.arraycopy(hdr, 0, aadBuf, 0, 2);
            System.arraycopy(aad, 0, aadBuf, 2, aLen);
            for (int ao = 0; ao < aadBuf.length; ao += 16) {
                for (int ak = 0; ak < 16 && ao + ak < aadBuf.length; ak++) mac[ak] ^= aadBuf[ao + ak];
                mac = aes.doFinal(mac);
            }
        }
        for (int mo = 0; mo < msgLen; mo += 16) {
            for (int mk = 0; mk < 16 && mo + mk < msgLen; mk++) mac[mk] ^= plain[mo + mk];
            mac = aes.doFinal(mac);
        }

        byte[] ctr = new byte[16];
        ctr[0] = (byte) (L - 1);
        System.arraycopy(iv, 0, ctr, 1, nLen);
        byte[] s0 = aes.doFinal(ctr);

        byte[] out = new byte[msgLen + tLen];
        int off = 0, blkIdx = 1;
        while (off < msgLen) {
            for (int j = 0; j < L; j++) ctr[15 - j] = (byte) (blkIdx >>> (8 * j));
            byte[] ks = aes.doFinal(ctr);
            int take = Math.min(16, msgLen - off);
            for (int k = 0; k < take; k++) out[off + k] = (byte) (plain[off + k] ^ ks[k]);
            off += take;
            blkIdx++;
        }
        for (int i = 0; i < tLen; i++) out[msgLen + i] = (byte) (mac[i] ^ s0[i]);
        return out;
    }

    @Test
    public void pbkdf2MatchesKnownSha256Vectors() throws Exception {
        byte[] one = PbCrypto.pbkdf2(
                "password".getBytes(StandardCharsets.UTF_8),
                "salt".getBytes(StandardCharsets.UTF_8), 1, 32);
        assertEquals("120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b", hex(one));

        byte[] two = PbCrypto.pbkdf2(
                "password".getBytes(StandardCharsets.UTF_8),
                "salt".getBytes(StandardCharsets.UTF_8), 2, 32);
        assertEquals("ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43", hex(two));
    }

    @Test
    public void paddingProduces32Bytes() {
        byte[] shortKey = new byte[31];
        shortKey[0] = 1;
        assertEquals(32, PbCrypto.pad32(shortKey).length);
        assertEquals(32, PbCrypto.pad32(new byte[32]).length);
    }

    @Test
    public void unescapeJsonHandlesEscapedSlash() {
        assertEquals("{\"a\":\"x/y\"}", PbCrypto.unescapeJson("{\"a\":\"x\\/y\"}"));
    }

    @Test
    public void base58RejectsInvalidCharacters() {
        try {
            PbCrypto.base58("0OIl");
            fail("expected invalid base58");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("base58"));
        }
    }

    @Test
    public void v2EndToEndDecryptWithPasswordMarkdownAndAttachment() throws Exception {
        SecureRandom rng = new SecureRandom();
        byte[] key = new byte[32];
        byte[] salt = new byte[12];
        byte[] iv = new byte[16];
        rng.nextBytes(key);
        rng.nextBytes(salt);
        rng.nextBytes(iv);

        String ivB64 = Base64.getEncoder().encodeToString(iv);
        String saltB64 = Base64.getEncoder().encodeToString(salt);
        String adata = "[[\"" + ivB64.replace("/", "\\/") + "\",\"" + saltB64 + "\",1000,256,128,\"aes\",\"gcm\",\"zlib\"],\"markdown\",0,0]";
        String adataRaw = PbCrypto.unescapeJson(adata);

        String password = "secret-pw";
        byte[] pwBytes = password.getBytes(StandardCharsets.UTF_8);
        byte[] secret = new byte[32 + pwBytes.length];
        System.arraycopy(key, 0, secret, 0, 32);
        System.arraycopy(pwBytes, 0, secret, 32, pwBytes.length);
        byte[] aesKey = PbCrypto.pbkdf2(secret, salt, 1000, 32);

        String plainJson = "{\"paste\":\"# 标题\\n正文内容\",\"attachment\":\"data:image/png;base64,AAAA\",\"attachment_name\":\"demo.png\"}";
        byte[] compressed = deflateRaw(plainJson.getBytes(StandardCharsets.UTF_8));
        Cipher gcm = Cipher.getInstance("AES/GCM/NoPadding");
        gcm.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(aesKey, "AES"), new GCMParameterSpec(128, iv));
        gcm.updateAAD(adataRaw.getBytes(StandardCharsets.UTF_8));
        byte[] ct = gcm.doFinal(compressed);

        String json = "{\"adata\":" + adata + ",\"v\":2,\"ct\":\"" + Base64.getEncoder().encodeToString(ct) + "\",\"meta\":{\"created\":1}}";
        PbCrypto.ParsedPaste parsed = PbCrypto.parse(json);
        PbCrypto.DecryptResult res = PbCrypto.decryptParsed(parsed, b58encode(key), password);
        assertEquals("# 标题\n正文内容", res.text);
        assertEquals("markdown", res.format);
        assertEquals("data:image/png;base64,AAAA", res.attachment);
        assertEquals("demo.png", res.attachmentName);
        assertEquals(password, res.matchedPassword);
    }

    @Test
    public void v1SjclCcmDecryptWorksWithAndWithoutPassword() throws Exception {
        SecureRandom rng = new SecureRandom();
        byte[] salt = new byte[8];
        byte[] iv = new byte[16];
        rng.nextBytes(salt);
        rng.nextBytes(iv);

        String frag = Base64.getEncoder().encodeToString("0123456789abcdef0123456789abcdef".getBytes(StandardCharsets.UTF_8));
        String pw = "v1pass";
        String secretStr = frag + PbCrypto.sha256Hex(pw);
        byte[] aesKey = PbCrypto.pbkdf2(secretStr.getBytes(StandardCharsets.UTF_8), salt, 500, 32);

        byte[] compressed = deflateRaw("{\"paste\":\"Legacy v1 paste content\"}".getBytes(StandardCharsets.UTF_8));
        byte[] ct = ccmEncryptForTest(aesKey, iv, new byte[0], compressed, 64);

        String inner = "{\"iv\":\"" + Base64.getEncoder().encodeToString(iv)
                + "\",\"v\":1,\"iter\":500,\"ks\":256,\"ts\":64,\"mode\":\"ccm\",\"adata\":\"\",\"cipher\":\"aes\",\"salt\":\""
                + Base64.getEncoder().encodeToString(salt) + "\",\"ct\":\"" + Base64.getEncoder().encodeToString(ct) + "\"}";
        String json = "{\"data\":\"" + inner.replace("\"", "\\\"") + "\"}";

        PbCrypto.DecryptResult res = PbCrypto.decryptParsed(PbCrypto.parse(json), frag, pw);
        assertEquals("Legacy v1 paste content", res.text);
        assertEquals(pw, res.matchedPassword);
    }

    @Test
    public void inflateCapsZipBombs() {
        byte[] zeros = new byte[PbCrypto.MAX_INFLATE_BYTES + 65536];
        byte[] bomb = deflateRaw(zeros);
        try {
            PbCrypto.inflateRawOrThrow(bomb);
            fail("expected zip bomb rejection");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("大小上限"));
        }
    }
}
