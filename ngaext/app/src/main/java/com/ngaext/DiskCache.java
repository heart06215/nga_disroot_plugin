package com.ngaext;

import android.content.Context;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** 解密结果永久磁盘缓存：原子写入、不设数量上限、仅在用户手动清理时删除。 */
final class DiskCache {

    private static final String TAG = "ngaext";

    private DiskCache() {}

    private static void logWarn(String msg, Throwable t) {
        try {
            Log.w(TAG, msg, t);
        } catch (Throwable ignored) {
        }
    }

    private static File dir(Context ctx) {
        if (ctx == null) return null;
        File d = new File(ctx.getFilesDir(), "ngaext_cache");
        if (!d.exists() && !d.mkdirs()) return null;
        return d;
    }

    static String get(Context ctx, String url) {
        return getInDir(dir(ctx), url);
    }

    static String getInDir(File d, String url) {
        if (d == null || url == null) return null;
        File f = new File(d, key(url) + ".json");
        if (!f.exists()) return null;
        try {
            byte[] b;
            try (FileInputStream in = new FileInputStream(f);
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                b = out.toByteArray();
            }
            String s = new String(b, StandardCharsets.UTF_8).trim();
            if (!s.startsWith("{") || !s.endsWith("}")) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                return null;
            }
            return s;
        } catch (Throwable t) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            return null;
        }
    }

    static void put(Context ctx, String url, String payload) {
        putInDir(dir(ctx), url, payload);
    }

    static void putInDir(File d, String url, String payload) {
        if (d == null || url == null || payload == null) return;
        if (!d.exists() && !d.mkdirs()) return;
        String k = key(url);
        File tmp = new File(d, k + ".tmp." + Thread.currentThread().getId());
        File target = new File(d, k + ".json");
        try {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(payload.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            if (target.exists() && !target.delete()) {
                logWarn("disk cache delete old target failed", null);
            }
            if (!tmp.renameTo(target)) {
                try (FileOutputStream out = new FileOutputStream(target)) {
                    out.write(payload.getBytes(StandardCharsets.UTF_8));
                }
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
        } catch (Throwable t) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            logWarn("disk cache write failed: " + t, t);
        }
    }

    /** 返回磁盘缓存 [文件数, 字节数] */
    static long[] stats(Context ctx) {
        if (ctx == null) return new long[]{0, 0};
        return statsInDir(new File(ctx.getFilesDir(), "ngaext_cache"));
    }

    static long[] statsInDir(File d) {
        long count = 0, bytes = 0;
        try {
            if (d == null) return new long[]{0, 0};
            File[] files = d.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.isFile() && f.getName().endsWith(".json")) {
                        count++;
                        bytes += f.length();
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return new long[]{count, bytes};
    }

    /** 设置面板里手动清理永久缓存（同时清理旧版 cacheDir 目录残留） */
    static void clear(Context ctx) {
        if (ctx == null) return;
        clearInDir(new File(ctx.getFilesDir(), "ngaext_cache"));
        clearInDir(new File(ctx.getCacheDir(), "ngaext"));
    }

    static void clearInDir(File d) {
        if (d == null) return;
        try {
            File[] files = d.listFiles();
            if (files != null) {
                for (File f : files) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Throwable t) {
            logWarn("disk cache clear failed: " + t, t);
        }
    }

    private static String key(String url) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] h = md.digest(url.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 16; i++) sb.append(String.format("%02x", h[i]));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(url.hashCode());
        }
    }
}
