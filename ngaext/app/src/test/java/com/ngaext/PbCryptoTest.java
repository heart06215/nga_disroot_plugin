package com.ngaext;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

public class PbCryptoTest {

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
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
            throw new AssertionError("expected invalid base58");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("base58"));
        }
    }
}
