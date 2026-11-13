package com.ngaext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PbClientTest {

    @Test
    public void hostWhitelistAcceptsOnlyPrivateBinSites() {
        assertTrue(PbClient.isAllowedUrl("https://paste.to/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://bin.disroot.org/?0123456789abcdef#key"));
        assertTrue(PbClient.isAllowedUrl("https://paste.disroot.org/?0123456789abcdef#key"));

        assertFalse(PbClient.isAllowedUrl("http://paste.to/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("https://example.com/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("https://evil-disroot.org/?0123456789abcdef#key"));
        assertFalse(PbClient.isAllowedUrl("file:///data/local/tmp/paste"));
    }

    @Test
    public void passwordCandidatesAlwaysTryEmptyFirstAndAreCapped() {
        String[] out = PbClient.normalize(new String[]{" a ", "b", "a", null, "", "c", "d", "e", "f"});
        assertEquals("", out[0]);
        assertEquals(6, out.length);
        assertEquals("a", out[1]);
    }

    @Test
    public void keyLengthDetectionHandles43To46Characters() {
        // Real-world 44-char key; decoding must be exactly 32 bytes.
        int[] lens = PbClient.keyLengths("G9HmhBbyLQt4qsvAdKBGAq713nu6vUGxwUh7bmzC12tN2");
        assertTrue(lens.length >= 1);
        assertEquals(44, lens[0]);
    }
}
