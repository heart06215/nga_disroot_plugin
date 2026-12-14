package com.ngaext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

public class DiskCacheTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void permanentCacheHasNoEvictionCapAndSupportsManualClear() throws Exception {
        File dir = tmp.newFolder("cache");
        for (int i = 0; i < 200; i++) {
            DiskCache.putInDir(dir, "https://paste.to/?" + i + "#key", "{\"ok\":true,\"i\":" + i + "}");
        }
        long[] stats = DiskCache.statsInDir(dir);
        assertEquals(200, stats[0]);
        assertEquals("{\"ok\":true,\"i\":0}", DiskCache.getInDir(dir, "https://paste.to/?0#key"));
        assertEquals("{\"ok\":true,\"i\":199}", DiskCache.getInDir(dir, "https://paste.to/?199#key"));

        DiskCache.clearInDir(dir);
        assertEquals(0, DiskCache.statsInDir(dir)[0]);
        assertNull(DiskCache.getInDir(dir, "https://paste.to/?0#key"));
    }

    @Test
    public void corruptedCacheEntryIsDeletedOnRead() throws Exception {
        File dir = tmp.newFolder("corrupt");
        String url = "https://bin.disroot.org/?0123456789abcdef#key";
        DiskCache.putInDir(dir, url, "{\"ok\":true}");
        File[] files = dir.listFiles();
        assertEquals(1, files.length);
        try (FileOutputStream out = new FileOutputStream(files[0])) {
            out.write("{\"ok\":tru".getBytes(StandardCharsets.UTF_8));
        }
        assertNull(DiskCache.getInDir(dir, url));
        assertEquals(0, DiskCache.statsInDir(dir)[0]);
    }
}
