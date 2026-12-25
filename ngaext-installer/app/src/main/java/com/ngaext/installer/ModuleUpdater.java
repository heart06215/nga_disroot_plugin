package com.ngaext.installer;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/** 从 GitHub Releases（含国内镜像回退）下载 60KB 模块 APK 并校验 SHA-256。 */
final class ModuleUpdater {

    private static final String REPO = "heart06215/nga_privatebin_plugin";
    private static final String API_LATEST = "https://api.github.com/repos/" + REPO + "/releases/latest";
    private static final String[] MIRRORS = {
            "https://gh-proxy.com/",
            "https://ghproxy.net/",
            ""
    };

    static final class ReleaseInfo {
        String tag = "";
        String moduleName = "";
        String moduleUrl = "";
        String shaUrl = "";
        File downloadedModule;
        boolean upToDate;
    }

    interface Callback {
        void onLog(String line);
        void onReady(ReleaseInfo info);
        void onError(String message);
    }

    private ModuleUpdater() {}

    static void checkAndDownload(Context ctx, String currentVersion, Callback cb) {
        new Thread(() -> {
            try {
                cb.onLog("正在查询最新插件版本…");
                String json = fetchTextWithMirrors(API_LATEST);
                JSONObject rel = new JSONObject(json);
                String tag = rel.optString("tag_name", "").trim();
                String normTag = tag.startsWith("v") ? tag.substring(1) : tag;
                String normCur = currentVersion == null ? "" : currentVersion.trim();
                if (normCur.startsWith("v")) normCur = normCur.substring(1);

                ReleaseInfo info = new ReleaseInfo();
                info.tag = tag;
                if (!normCur.isEmpty() && normTag.equals(normCur)) {
                    info.upToDate = true;
                    cb.onLog("当前已是最新版本 " + tag);
                    cb.onReady(info);
                    return;
                }

                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.getJSONObject(i);
                        String name = a.optString("name", "");
                        String dl = a.optString("browser_download_url", "");
                        if (name.startsWith("NGAExt-Module-") && name.endsWith(".apk")) {
                            info.moduleName = name;
                            info.moduleUrl = dl;
                        } else if (name.equals("SHA256SUMS.txt")) {
                            info.shaUrl = dl;
                        }
                    }
                }
                if (info.moduleUrl.isEmpty()) {
                    cb.onError("最新 Release（" + tag + "）中未找到模块 APK");
                    return;
                }

                String expectedSha = null;
                if (!info.shaUrl.isEmpty()) {
                    cb.onLog("正在下载 SHA256 校验清单…");
                    String sums = fetchTextWithMirrors(info.shaUrl);
                    expectedSha = parseShaFor(sums, info.moduleName);
                }

                cb.onLog("正在下载模块 " + info.moduleName + "…");
                byte[] apkBytes = fetchBytesWithMirrors(info.moduleUrl, 8 * 1024 * 1024);
                String actualSha = sha256Hex(apkBytes);
                if (expectedSha != null && !expectedSha.equalsIgnoreCase(actualSha)) {
                    cb.onError("模块 SHA-256 校验失败，已拒绝安装");
                    return;
                }

                File out = new File(ctx.getCacheDir(), "remote-module.apk");
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    fos.write(apkBytes);
                }
                info.downloadedModule = out;
                cb.onLog("模块下载并校验完成（" + (apkBytes.length / 1024) + " KB）");
                cb.onReady(info);
            } catch (Throwable t) {
                cb.onError(String.valueOf(t.getMessage() == null ? t : t.getMessage()));
            }
        }, "module-updater").start();
    }

    private static String parseShaFor(String sums, String filename) {
        if (sums == null) return null;
        for (String line : sums.split("\\r?\\n")) {
            String trimmed = line.trim();
            if (trimmed.isEmpty()) continue;
            String[] parts = trimmed.split("\\s+");
            if (parts.length >= 2 && parts[1].endsWith(filename)) {
                return parts[0].trim();
            }
        }
        return null;
    }

    private static String fetchTextWithMirrors(String rawUrl) throws Exception {
        return new String(fetchBytesWithMirrors(rawUrl, 2 * 1024 * 1024), StandardCharsets.UTF_8);
    }

    private static byte[] fetchBytesWithMirrors(String rawUrl, int maxBytes) throws Exception {
        Exception last = null;
        for (String prefix : MIRRORS) {
            String url = prefix.isEmpty() ? rawUrl : (prefix + rawUrl);
            try {
                return httpGetBytes(url, maxBytes);
            } catch (Exception e) {
                last = e;
            }
        }
        throw last != null ? last : new IllegalStateException("下载失败");
    }

    private static byte[] httpGetBytes(String urlStr, int maxBytes) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            c.setConnectTimeout(10000);
            c.setReadTimeout(20000);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("Accept", "application/vnd.github+json, application/octet-stream");
            c.setRequestProperty("User-Agent", "NGAExt-Installer");
            int code = c.getResponseCode();
            if (code != 200) throw new IllegalStateException("HTTP " + code);
            try (InputStream is = c.getInputStream();
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) {
                    if (out.size() + n > maxBytes) throw new IllegalStateException("下载内容过大");
                    out.write(buf, 0, n);
                }
                return out.toByteArray();
            }
        } finally {
            c.disconnect();
        }
    }

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : d) sb.append(String.format(Locale.ROOT, "%02x", b & 0xFF));
        return sb.toString();
    }
}
