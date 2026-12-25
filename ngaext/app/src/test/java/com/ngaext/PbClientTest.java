package com.ngaext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PbClientTest {

    @Test
    public void hostWhitelistAcceptsBuiltinAndCustomPrivateBinSites() {
        assertTrue(PbClient.isAllowedUrl("https://paste.to/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://bin.disroot.org/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://paste.disroot.org/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://privatebin.net/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://paste.mozilla.org/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://bin.idrix.fr/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://notes.henr.ee/untitled-t3j9wn"));
        assertTrue(PbClient.isAllowedUrl("https://rentry.co/abc123"));
        assertTrue(PbClient.isAllowedUrl("https://rentry.org/abc123"));
        assertTrue(PbClient.isAllowedUrl("https://pastebin.com/AbCd1234"));
        assertTrue(PbClient.isAllowedUrl("https://dpaste.org/xyz99"));
        assertTrue(PbClient.isAllowedUrl("https://dpaste.com/XYZ99"));
        assertTrue(PbClient.isAllowedUrl("https://paste.rs/abc12"));
        assertTrue(PbClient.isAllowedUrl("https://paste.ee/p/abcde"));
        assertTrue(PbClient.isAllowedUrl("https://paste.plus/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://anonpaste.org/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://0bin.ch/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://pastes.io/abc12"));
        assertTrue(PbClient.isAllowedUrl("https://paste.debian.net/12345"));
        assertTrue(PbClient.isAllowedUrl("https://bpa.st/XYZ12"));
        assertTrue(PbClient.isAllowedUrl("https://pastecode.io/abc12"));
        assertTrue(PbClient.isAllowedUrl("https://paste.c-net.org/Demo1"));
        assertTrue(PbClient.isAllowedUrl("https://termbin.com/abcd"));
        assertTrue(PbClient.isAllowedUrl("https://hastebin.com/hello123"));
        assertTrue(PbClient.isAllowedUrl("https://paste.centos.org/view/abcdef"));

        assertFalse(PbClient.isAllowedUrl("http://paste.to/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("http://rentry.co/abc123"));
        assertFalse(PbClient.isAllowedUrl("https://example.com/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("https://evil-disroot.org/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("file:///data/local/tmp/paste"));

        String[] extra = new String[]{"bin.example.org"};
        assertTrue(PbClient.isAllowedUrl("https://bin.example.org/?0123456789abcdef#key", extra));
        assertFalse(PbClient.isAllowedUrl("http://bin.example.org/?0123456789abcdef#key", extra));
        assertFalse(PbClient.isAllowedUrl("https://other.example.org/?0123456789abcdef#key", extra));
    }

    @Test
    public void plainPasteRawUrlMappingsWork() {
        assertEquals("https://rentry.co/abc/raw", PbClient.plainPasteRawUrl("https://rentry.co/abc"));
        assertEquals("https://rentry.org/abc/raw", PbClient.plainPasteRawUrl("https://rentry.org/abc/raw"));
        assertEquals("https://pastebin.com/raw/AbC12", PbClient.plainPasteRawUrl("https://pastebin.com/AbC12"));
        assertEquals("https://pastebin.com/raw/AbC12", PbClient.plainPasteRawUrl("https://pastebin.com/raw/AbC12"));
        assertEquals("https://dpaste.org/xyz1/raw", PbClient.plainPasteRawUrl("https://dpaste.org/xyz1"));
        assertEquals("https://dpaste.com/XYZ1.txt", PbClient.plainPasteRawUrl("https://dpaste.com/XYZ1"));
        assertEquals("https://paste.rs/ab12", PbClient.plainPasteRawUrl("https://paste.rs/ab12"));
        assertEquals("https://paste.ee/r/p123", PbClient.plainPasteRawUrl("https://paste.ee/p/p123"));
        assertEquals("https://pastes.io/raw/ab12", PbClient.plainPasteRawUrl("https://pastes.io/ab12"));
        assertEquals("https://paste.debian.net/plain/12345", PbClient.plainPasteRawUrl("https://paste.debian.net/12345"));
        assertEquals("https://bpa.st/raw/XYZ12", PbClient.plainPasteRawUrl("https://bpa.st/XYZ12"));
        assertEquals("https://pastecode.io/raw/abc12", PbClient.plainPasteRawUrl("https://pastecode.io/abc12"));
        assertEquals("https://paste.c-net.org/Demo1", PbClient.plainPasteRawUrl("https://paste.c-net.org/Demo1"));
        assertEquals("https://termbin.com/abcd", PbClient.plainPasteRawUrl("https://termbin.com/abcd"));
        assertEquals("https://hastebin.com/raw/hello123", PbClient.plainPasteRawUrl("https://hastebin.com/hello123"));
        assertEquals("https://paste.centos.org/view/raw/abcdef", PbClient.plainPasteRawUrl("https://paste.centos.org/view/abcdef"));
        assertNull(PbClient.plainPasteRawUrl("https://paste.to/?0123456789abcdef#key"));
    }

    @Test
    public void henrNoteUrlAndContentParsing() throws Exception {
        assertEquals("untitled-t3j9wn", PbClient.henrNoteId("https://notes.henr.ee/untitled-t3j9wn"));
        assertEquals("8rjort", PbClient.henrNoteId("https://notes.henr.ee/8rjort"));
        assertNull(PbClient.henrNoteId("https://notes.henr.ee/paste"));
        assertNull(PbClient.henrNoteId("https://notes.henr.ee/api"));
        assertEquals("custom-long-slug_2026", PbClient.henrNoteId("https://notes.henr.ee/custom-long-slug_2026"));
        assertEquals("abc", PbClient.henrNoteId("https://notes.henr.ee/abc"));
        assertEquals("untitled-4qcbwd", PbClient.henrNoteId("https://notes.henr.ee/untitled-4qcbwd11-20"));
        assertNull(PbClient.henrNoteId("https://evil.example/untitled-t3j9wn"));

        String json = "{\"title\":\"Untitled\",\"content\":\"# 标题\\n正文\",\"encryptionMethod\":null}";
        PbCrypto.DecryptResult res = PbClient.parseHenrNoteJson(json, new String[]{""});
        assertEquals("# 标题\n正文", res.text);
        assertEquals("markdown", res.format);
        assertTrue(res.matchedPassword.isEmpty());

        boolean expired = false;
        try {
            PbClient.parseHenrNoteJson("{\"error\":\"This paste couldn't be found.\"}", new String[]{""});
        } catch (IllegalArgumentException e) {
            expired = e.getMessage().contains("已失效");
        }
        assertTrue(expired);
    }

    @Test
    public void sanitizeHostRejectsInvalidValues() {
        assertEquals("bin.example.com", PbClient.sanitizeHost("https://BIN.Example.com/path"));
        assertNull(PbClient.sanitizeHost("localhost"));
        assertNull(PbClient.sanitizeHost(".bad.com"));
        assertNull(PbClient.sanitizeHost("bad host.com"));
    }

    @Test
    public void passwordCandidatesAlwaysTryEmptyFirstAndAreCapped() {
        String[] out = PbClient.normalize(new String[]{" a ", "b", "a", null, "", "c", "d", "e", "f", "g", "h"});
        assertEquals("", out[0]);
        assertEquals(8, out.length);
        assertEquals("a", out[1]);
    }

    @Test
    public void burnAfterReadingFragmentPrefixIsStripped() {
        String key = "watTcvH6BHy672wQYfkmPMwfeiFVTWfSiR8brXGqE6j";
        assertEquals(key, PbClient.normalizeFragment("-" + key));
        assertEquals(key, PbClient.normalizeFragment(key));
        assertEquals("AbCd+EfG/HiJk=", PbClient.normalizeFragment("AbCd+EfG/HiJk="));
        String k1 = "5Ldu9wEiNxN3XLrRtf3XWxkgAXohozK6LRtV3bofbhiD";
        String k2 = "Dhjs9iugUumM1ZbbGMzcLvp9b8z22WTRXxJR8wiTgiSB";
        assertEquals(k1, PbClient.normalizeFragment(k1 + "2025-11-29"));
        assertEquals(k2, PbClient.normalizeFragment(k2 + "2025-12-1"));
        assertEquals(k1, PbClient.normalizeFragment("-" + k1 + "2025-11-29"));
    }

    @Test
    public void keyLengthDetectionHandles43To46Characters() {
        int[] lens = PbClient.keyLengths("G9HmhBbyLQt4qsvAdKBGAq713nu6vUGxwUh7bmzC12tN2");
        assertTrue(lens.length >= 1);
        assertEquals(44, lens[0]);
    }
}
