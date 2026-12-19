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

        assertFalse(PbClient.isAllowedUrl("http://paste.to/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("https://example.com/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("https://evil-disroot.org/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("file:///data/local/tmp/paste"));

        String[] extra = new String[]{"bin.example.org"};
        assertTrue(PbClient.isAllowedUrl("https://bin.example.org/?0123456789abcdef#key", extra));
        assertFalse(PbClient.isAllowedUrl("http://bin.example.org/?0123456789abcdef#key", extra));
        assertFalse(PbClient.isAllowedUrl("https://other.example.org/?0123456789abcdef#key", extra));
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
    }

    @Test
    public void keyLengthDetectionHandles43To46Characters() {
        int[] lens = PbClient.keyLengths("G9HmhBbyLQt4qsvAdKBGAq713nu6vUGxwUh7bmzC12tN2");
        assertTrue(lens.length >= 1);
        assertEquals(44, lens[0]);
    }
}
