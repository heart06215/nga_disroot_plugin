package com.ngaext.installer;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import com.android.apksig.ApkSigner;

import org.lsposed.patch.LSPatch;
import org.lsposed.patch.util.Logger;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** 负责：环境体检、读取 NGA APK / 本地 APK、现场 LSPatch 补丁或 3 秒模块热更新。 */
public final class PatchManager {

    private static final String TAG = "NGAEXT";
    public static final String TARGET = "gov.pianzong.androidnga";
    private static final String MODULE_ENTRY = "assets/lspatch/modules/com.ngaext.apk";

    public static final class EnvInfo {
        public boolean installed;
        public String versionName = "";
        public long versionCode;
        public boolean isSplitApk;
        public boolean hasLspatch;
        public boolean hasModuleEntry;
        public boolean signatureMatchesDefault;
        public String bundledModuleVersion = "";

        public boolean canHotUpdate() {
            return installed && !isSplitApk && hasModuleEntry && signatureMatchesDefault;
        }
    }

    public interface Callback {
        void onLog(String line);
        void onDone(File apk);
        void onError(String message);
    }

    private PatchManager() {}

    public static EnvInfo inspectEnvironment(Context ctx) {
        EnvInfo info = new EnvInfo();
        try {
            File bundled = extractModule(ctx);
            PackageInfo mpi = ctx.getPackageManager().getPackageArchiveInfo(bundled.getAbsolutePath(), 0);
            if (mpi != null && mpi.versionName != null) info.bundledModuleVersion = mpi.versionName;
        } catch (Throwable ignored) {
        }
        try {
            int flags = Build.VERSION.SDK_INT >= 28
                    ? PackageManager.GET_SIGNING_CERTIFICATES
                    : PackageManager.GET_SIGNATURES;
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(TARGET, flags);
            info.installed = true;
            info.versionName = pi.versionName == null ? "" : pi.versionName;
            info.versionCode = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            info.isSplitApk = pi.applicationInfo != null
                    && pi.applicationInfo.splitSourceDirs != null
                    && pi.applicationInfo.splitSourceDirs.length > 0;
            if (pi.applicationInfo != null && pi.applicationInfo.sourceDir != null) {
                File apk = new File(pi.applicationInfo.sourceDir);
                info.hasLspatch = isAlreadyPatched(apk);
                info.hasModuleEntry = hasModuleEntry(apk);
                info.signatureMatchesDefault = checkMatchesDefaultCert(ctx, pi);
            }
        } catch (PackageManager.NameNotFoundException ignored) {
        } catch (Throwable t) {
            Log.w(TAG, "inspectEnvironment error", t);
        }
        return info;
    }

    private static boolean checkMatchesDefaultCert(Context ctx, PackageInfo pi) {
        try {
            String expected = defaultCertSha256(ctx);
            if (expected == null) return false;
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= 28 && pi.signingInfo != null) {
                sigs = pi.signingInfo.getApkContentsSigners();
            } else {
                sigs = pi.signatures;
            }
            if (sigs == null) return false;
            for (Signature sig : sigs) {
                if (expected.equals(sha256Hex(sig.toByteArray()))) return true;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private static String defaultCertSha256(Context ctx) {
        try {
            java.security.Security.setProperty("keystore.type", "BKS");
            KeyStore ks = KeyStore.getInstance("BKS");
            File ksFile = extractDefaultKeystore(ctx);
            try (FileInputStream in = new FileInputStream(ksFile)) {
                ks.load(in, "123456".toCharArray());
            }
            Certificate cert = ks.getCertificate("key0");
            return cert == null ? null : sha256Hex(cert.getEncoded());
        } catch (Throwable t) {
            return null;
        }
    }

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : d) sb.append(String.format("%02x", b & 0xFF));
        return sb.toString();
    }

    public static File targetApk(Context ctx) throws Exception {
        PackageInfo pi = ctx.getPackageManager().getPackageInfo(TARGET, 0);
        return new File(pi.applicationInfo.sourceDir);
    }

    /** 把内置的模块 APK 释放到缓存目录 */
    public static File extractModule(Context ctx) throws Exception {
        File out = new File(ctx.getCacheDir(), "module.apk");
        try (InputStream in = ctx.getAssets().open("module.apk");
             FileOutputStream fos = new FileOutputStream(out)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
        }
        return out;
    }

    static boolean isAlreadyPatched(File apk) {
        try (ZipFile z = new ZipFile(apk)) {
            java.util.Enumeration<? extends ZipEntry> en = z.entries();
            while (en.hasMoreElements()) {
                String name = en.nextElement().getName();
                if (name.contains("liblspatch.so") || name.startsWith("assets/lspatch/")) return true;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    static File extractDefaultKeystore(Context ctx) throws Exception {
        File out = new File(ctx.getCacheDir(), "lspatch-keystore.bks");
        try (InputStream in = ctx.getAssets().open("default.bks");
             FileOutputStream fos = new FileOutputStream(out)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
        }
        return out;
    }

    static boolean hasModuleEntry(File apk) {
        try (ZipFile z = new ZipFile(apk)) {
            return z.getEntry(MODULE_ENTRY) != null;
        } catch (Throwable t) {
            return false;
        }
    }

    /** 只替换已安装改版里的模块 APK，再用同一密钥重签；3 秒完成且保留登录态 */
    static File updatePatchedModule(Context ctx, File installed, File newModule, File outDir) throws Exception {
        return repackageAndSign(ctx, installed, newModule, false, outDir,
                "module-update.apk", "module-update-unsigned.apk");
    }

    /** 移除已安装改版里的插件模块并同签名重签，NGA 本体和登录数据保持不变 */
    static File removeEmbeddedModule(Context ctx, File installed, File outDir) throws Exception {
        return repackageAndSign(ctx, installed, null, true, outDir,
                "plugin-removed.apk", "plugin-removed-unsigned.apk");
    }

    private static File repackageAndSign(Context ctx, File installed, File newModule,
                                         boolean removeModule, File outDir,
                                         String outName, String unsignedName) throws Exception {
        File out = new File(outDir, outName);
        java.security.Security.setProperty("keystore.type", "BKS");
        KeyStore keyStore = KeyStore.getInstance("BKS");
        File ksFile = extractDefaultKeystore(ctx);
        try (FileInputStream ksIn = new FileInputStream(ksFile)) {
            keyStore.load(ksIn, "123456".toCharArray());
        }
        KeyStore.PrivateKeyEntry entry = (KeyStore.PrivateKeyEntry) keyStore.getEntry(
                "key0", new KeyStore.PasswordProtection("123456".toCharArray()));
        Certificate[] chain = entry.getCertificateChain();
        X509Certificate[] certs = new X509Certificate[chain.length];
        for (int i = 0; i < chain.length; i++) certs[i] = (X509Certificate) chain[i];

        File unsigned = new File(outDir, unsignedName);
        CountingOutputStream counter = new CountingOutputStream(
                new java.io.BufferedOutputStream(new FileOutputStream(unsigned), 1 << 16));
        try (ZipFile zin = new ZipFile(installed);
             java.util.zip.ZipOutputStream zout = new java.util.zip.ZipOutputStream(counter)) {
            java.util.Enumeration<? extends ZipEntry> en = zin.entries();
            byte[] buf = new byte[1 << 16];
            boolean originCopied = false;
            while (en.hasMoreElements()) {
                ZipEntry e = en.nextElement();
                String name = e.getName();
                if (name.equals("assets/lspatch/origin.apk")) originCopied = true;
                if (name.equals("assets/lspatch/loader.dex")) continue;
                if ((newModule != null || removeModule) && name.equals(MODULE_ENTRY)) continue;
                if (removeModule && name.equals("assets/lspatch/modules/")) continue;
                if (name.startsWith("META-INF/") && (
                        name.equals("META-INF/MANIFEST.MF")
                                || name.endsWith(".SF") || name.endsWith(".RSA") || name.endsWith(".DSA"))) {
                    continue;
                }
                ZipEntry ne = new ZipEntry(name);
                if (e.getMethod() == ZipEntry.STORED) {
                    ne.setMethod(ZipEntry.STORED);
                    ne.setSize(e.getSize());
                    ne.setCrc(e.getCrc());
                }
                alignEntry(counter.count, name, ne);
                zout.putNextEntry(ne);
                if (!e.isDirectory()) {
                    try (InputStream in = zin.getInputStream(e)) {
                        int n;
                        while ((n = in.read(buf)) > 0) zout.write(buf, 0, n);
                    }
                }
                zout.closeEntry();
            }
            if (!originCopied) {
                ZipEntry oe = zin.getEntry("assets/lspatch/origin.apk");
                if (oe != null) {
                    ZipEntry one = new ZipEntry(oe.getName());
                    if (oe.getMethod() == ZipEntry.STORED) {
                        one.setMethod(ZipEntry.STORED);
                        one.setSize(oe.getSize());
                        one.setCrc(oe.getCrc());
                    }
                    alignEntry(counter.count, oe.getName(), one);
                    zout.putNextEntry(one);
                    try (InputStream in = zin.getInputStream(oe)) {
                        int n;
                        while ((n = in.read(buf)) > 0) zout.write(buf, 0, n);
                    }
                    zout.closeEntry();
                }
            }
            if (newModule != null) {
                ZipEntry moduleEntry = new ZipEntry(MODULE_ENTRY);
                alignEntry(counter.count, MODULE_ENTRY, moduleEntry);
                zout.putNextEntry(moduleEntry);
                try (InputStream moduleIn = new FileInputStream(newModule)) {
                    int n;
                    while ((n = moduleIn.read(buf)) > 0) zout.write(buf, 0, n);
                }
                zout.closeEntry();
            }
            // 用安装器内置的修复版 loader.dex 替换（避免多进程首次启动并发解压模块竞态）
            ZipEntry loaderEntry = new ZipEntry("assets/lspatch/loader.dex");
            alignEntry(counter.count, "assets/lspatch/loader.dex", loaderEntry);
            zout.putNextEntry(loaderEntry);
            try (InputStream loaderIn = ctx.getAssets().open("lspatch/loader.dex")) {
                int n;
                while ((n = loaderIn.read(buf)) > 0) zout.write(buf, 0, n);
            }
            zout.closeEntry();
        }

        ApkSigner.SignerConfig signerConfig = new ApkSigner.SignerConfig.Builder(
                "key0", entry.getPrivateKey(), java.util.Collections.singletonList(certs[0])).build();
        new ApkSigner.Builder(java.util.Collections.singletonList(signerConfig))
                .setInputApk(unsigned)
                .setOutputApk(out)
                .setV1SigningEnabled(true)
                .setV2SigningEnabled(true)
                .setMinSdkVersion(28)
                .build()
                .sign();
        //noinspection ResultOfMethodCallIgnored
        unsigned.delete();
        return out;
    }

    static File extractEmbeddedOrigin(Context ctx, File patchedApk) throws Exception {
        File out = new File(ctx.getCacheDir(), "origin.apk");
        try (ZipFile z = new ZipFile(patchedApk)) {
            ZipEntry e = z.getEntry("assets/lspatch/origin.apk");
            if (e == null) {
                throw new IllegalStateException("当前改版中没有内置原版 APK，请卸载 NGA 后安装官方版再打补丁");
            }
            try (InputStream in = z.getInputStream(e);
                 FileOutputStream fos = new FileOutputStream(out)) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
            }
        }
        if (out.length() < 10 * 1024 * 1024) {
            throw new IllegalStateException("内置原版 APK 异常");
        }
        return out;
    }

    /** 直接从源 APK 读取并重打包为规范 zip（省掉一次 80MB 冗余磁盘复制） */
    static File normalize(Context ctx, File src) throws Exception {
        File out = new File(ctx.getCacheDir(), "base_norm.apk");
        try (ZipFile zin = new ZipFile(src);
             java.util.zip.ZipOutputStream zout = new java.util.zip.ZipOutputStream(
                     new java.io.BufferedOutputStream(new FileOutputStream(out), 1 << 16))) {
            byte[] buf = new byte[1 << 16];
            java.util.Enumeration<? extends ZipEntry> en = zin.entries();
            while (en.hasMoreElements()) {
                ZipEntry e = en.nextElement();
                ZipEntry ne = new ZipEntry(e.getName());
                if (e.getMethod() == ZipEntry.STORED) {
                    ne.setMethod(ZipEntry.STORED);
                    ne.setSize(e.getSize());
                    ne.setCrc(e.getCrc());
                }
                zout.putNextEntry(ne);
                if (!e.isDirectory()) {
                    try (InputStream in = zin.getInputStream(e)) {
                        int n;
                        while ((n = in.read(buf)) > 0) zout.write(buf, 0, n);
                    }
                }
                zout.closeEntry();
            }
        }
        return out;
    }

    static void verifyOutput(Context ctx, File original, File patched, Callback cb) throws Exception {
        PackageInfo a = ctx.getPackageManager().getPackageArchiveInfo(original.getAbsolutePath(), 0);
        PackageInfo b = ctx.getPackageManager().getPackageArchiveInfo(patched.getAbsolutePath(), 0);
        String an = a == null || a.versionName == null ? "" : a.versionName;
        String bn = b == null || b.versionName == null ? "" : b.versionName;
        if (a == null || b == null
                || !a.packageName.equals(b.packageName)
                || a.versionCode != b.versionCode
                || !an.equals(bn)) {
            throw new IllegalStateException("补丁包的包名/版本与原 NGA 不一致，已停止安装");
        }

        java.util.HashSet<String> before = new java.util.HashSet<>();
        java.util.HashSet<String> after = new java.util.HashSet<>();
        try (ZipFile z = new ZipFile(original)) {
            java.util.Enumeration<? extends ZipEntry> en = z.entries();
            while (en.hasMoreElements()) before.add(en.nextElement().getName());
        }
        try (ZipFile z = new ZipFile(patched)) {
            java.util.Enumeration<? extends ZipEntry> en = z.entries();
            while (en.hasMoreElements()) after.add(en.nextElement().getName());
        }
        int missing = 0, added = 0;
        for (String n : before) {
            if (n.startsWith("META-INF/") || n.equals("AndroidManifest.xml")
                    || n.startsWith("classes") || n.startsWith("assets/lspatch/")) continue;
            if (!after.contains(n)) missing++;
        }
        for (String n : after) {
            if (n.startsWith("META-INF/") || n.equals("AndroidManifest.xml")
                    || n.startsWith("classes") || n.startsWith("assets/lspatch/")) continue;
            if (!before.contains(n)) added++;
        }
        cb.onLog("结构校验：原包条目 " + before.size() + "，补丁包条目 " + after.size()
                + "，缺失 " + missing + "，新增 " + added);
        if (missing > 0 || added > 0) {
            cb.onLog("结构校验提示：存在非插件资源差异，请留意");
        }
    }

    /** 按 ZIP 规范使用小端序写入 Extra 字段长度；.so 对齐 16KB（兼容 16KB 与 4KB 页设备） */
    private static void alignEntry(long offset, String name, ZipEntry entry) {
        int align = name.endsWith(".so") ? 16384 : name.equals("resources.arsc") ? 4 : 1;
        if (align <= 1) return;
        int nameLen = name.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        int pad = (int) ((align - ((offset + 30 + nameLen) % align)) % align);
        if (pad > 0 && pad < 4) pad += align;
        if (pad <= 0) return;
        byte[] extra = new byte[pad];
        int dataLen = pad - 4;
        extra[0] = (byte) 0xD9;
        extra[1] = 0x35;
        extra[2] = (byte) (dataLen & 0xFF);
        extra[3] = (byte) ((dataLen >>> 8) & 0xFF);
        entry.setExtra(extra);
    }

    private static final class CountingOutputStream extends java.io.FilterOutputStream {
        long count;
        CountingOutputStream(java.io.OutputStream out) { super(out); }
        @Override public void write(int b) throws java.io.IOException { out.write(b); count++; }
        @Override public void write(byte[] b, int off, int len) throws java.io.IOException {
            out.write(b, off, len);
            count += len;
        }
    }

    public static File copyPickedApk(Context ctx, Uri uri) throws Exception {
        File out = new File(ctx.getCacheDir(), "picked_nga.apk");
        try (InputStream in = ctx.getContentResolver().openInputStream(uri);
             FileOutputStream fos = new FileOutputStream(out)) {
            if (in == null) throw new IllegalStateException("无法读取所选文件");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
        }
        PackageInfo pi = ctx.getPackageManager().getPackageArchiveInfo(out.getAbsolutePath(), 0);
        if (pi == null || !TARGET.equals(pi.packageName)) {
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            throw new IllegalArgumentException("所选文件不是官方 NGA 安装包（gov.pianzong.androidnga）");
        }
        return out;
    }

    /** 一键卸载插件：剥离模块后同签名更新，只保留 NGA 本体和登录数据 */
    public static void removePlugin(Context ctx, Callback cb) {
        new Thread(() -> {
            try {
                System.setProperty("java.io.tmpdir", ctx.getCacheDir().getAbsolutePath());
                EnvInfo env = inspectEnvironment(ctx);
                if (!env.installed) {
                    cb.onError("设备上未安装 NGA");
                    return;
                }
                if (env.isSplitApk) {
                    cb.onError("当前 NGA 是 Split APK，无法直接移除插件");
                    return;
                }
                if (!env.hasLspatch) {
                    cb.onError("当前 NGA 是官方原版，没有安装插件");
                    return;
                }
                if (!env.hasModuleEntry) {
                    cb.onError("当前 NGA 已经没有插件模块，无需重复卸载");
                    return;
                }
                if (!env.signatureMatchesDefault) {
                    cb.onError("当前 NGA 不是本安装器的补丁签名，无法保留登录直接更新");
                    return;
                }
                File installed = targetApk(ctx);
                if (!installed.canRead()) {
                    cb.onError("无法读取 NGA 的安装包（系统限制）");
                    return;
                }
                File outDir = new File(ctx.getCacheDir(), "patch");
                if (!outDir.exists() && !outDir.mkdirs()) {
                    cb.onError("无法创建输出目录");
                    return;
                }
                File[] oldOutputs = outDir.listFiles();
                if (oldOutputs != null) {
                    for (File f : oldOutputs) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
                cb.onLog("正在从已安装 NGA 中移除插件模块（保留登录）…");
                File result = removeEmbeddedModule(ctx, installed, outDir);
                if (hasModuleEntry(result)) {
                    throw new IllegalStateException("插件模块移除校验失败");
                }
                verifyOutput(ctx, installed, result, cb);
                cb.onLog("插件已移除，签名保持一致: " + result.getName()
                        + " (" + (result.length() / 1024 / 1024) + " MB)");
                cb.onDone(result);
            } catch (Throwable t) {
                Log.e(TAG, "remove plugin failed", t);
                cb.onError(String.valueOf(t.getMessage() == null ? t : t.getMessage()));
            }
        }, "remove-plugin").start();
    }

    public static void build(Context ctx, Callback cb) {
        build(ctx, null, null, cb);
    }

    public static void build(Context ctx, File customModule, Uri localApkUri, Callback cb) {
        new Thread(() -> {
            File copiedUriApk = null;
            try {
                System.setProperty("java.io.tmpdir", ctx.getCacheDir().getAbsolutePath());
                File module = (customModule != null && customModule.isFile())
                        ? customModule : extractModule(ctx);
                File outDir = new File(ctx.getCacheDir(), "patch");
                if (!outDir.exists() && !outDir.mkdirs()) {
                    cb.onError("无法创建输出目录");
                    return;
                }
                File[] oldOutputs = outDir.listFiles();
                if (oldOutputs != null) {
                    for (File f : oldOutputs) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }

                File installed = null;
                if (localApkUri != null) {
                    cb.onLog("正在读取所选本地 NGA 安装包…");
                    copiedUriApk = copyPickedApk(ctx, localApkUri);
                    installed = copiedUriApk;
                } else {
                    EnvInfo env = inspectEnvironment(ctx);
                    if (!env.installed) {
                        cb.onError("设备上未安装 NGA，请先装官方版或使用「选择本地官方 APK 打补丁」");
                        return;
                    }
                    if (env.isSplitApk) {
                        cb.onError("检测到多包 Split APK（如部分应用商店精简分发版），请下载完整单包官方 APK 后用「选择本地官方 APK 打补丁」");
                        return;
                    }
                    installed = targetApk(ctx);
                    if (!installed.canRead()) {
                        cb.onError("无法读取 NGA 的安装包（系统限制），可使用「选择本地官方 APK 打补丁」");
                        return;
                    }
                    if (env.canHotUpdate()) {
                        try {
                            cb.onLog("检测到同密钥改版，3 秒热更新模块（保留登录）…");
                            File updated = updatePatchedModule(ctx, installed, module, outDir);
                            verifyOutput(ctx, installed, updated, cb);
                            cb.onLog("生成成功: " + updated.getName() + " ("
                                    + (updated.length() / 1024 / 1024) + " MB)");
                            cb.onDone(updated);
                            return;
                        } catch (Throwable t) {
                            Log.w(TAG, "module hot update failed, fallback to full patch", t);
                            cb.onLog("模块热替换失败，改用原版重打补丁…");
                        }
                    }
                }

                File src = installed;
                if (isAlreadyPatched(installed)) {
                    cb.onLog("检测到已安装改版，提取内置原版 APK 重打补丁…");
                    src = extractEmbeddedOrigin(ctx, installed);
                }
                cb.onLog("源 APK: " + src.getAbsolutePath() + " (" + (src.length() / 1024 / 1024) + " MB)");

                File normalized = normalize(ctx, src);
                cb.onLog("已重打包为规范 zip: " + (normalized.length() / 1024 / 1024) + " MB");
                cb.onLog("开始打补丁（约 25-60 秒）...");

                Logger logger = new Logger() {
                    @Override public void d(String s) { Log.d(TAG, s); }
                    @Override public void i(String s) { Log.i(TAG, s); if (s != null && s.trim().length() > 0) cb.onLog(s); }
                    @Override public void e(String s) { Log.e(TAG, String.valueOf(s)); if (s != null && s.trim().length() > 0) cb.onLog("! " + s); }
                };
                logger.verbose = true;

                List<String> args = new ArrayList<>();
                args.add("--output");
                args.add(outDir.getAbsolutePath());
                args.add("-m");
                args.add(module.getAbsolutePath());
                args.add("-l");
                args.add("2");
                args.add("-k");
                args.add(extractDefaultKeystore(ctx).getAbsolutePath());
                args.add("123456");
                args.add("key0");
                args.add("123456");
                args.add("--force");
                args.add(normalized.getAbsolutePath());

                java.security.Security.setProperty("keystore.type", "BKS");
                new LSPatch(logger, args.toArray(new String[0])).doCommandLine();

                File[] outs = outDir.listFiles((d, name) -> name.endsWith(".apk"));
                if (outs == null || outs.length == 0) {
                    cb.onError("补丁包生成失败（没有输出文件）");
                    return;
                }
                File result = outs[0];
                try {
                    cb.onLog("修正 APK 对齐并重签…");
                    File aligned = updatePatchedModule(ctx, result, null, outDir);
                    //noinspection ResultOfMethodCallIgnored
                    result.delete();
                    result = aligned;
                } catch (Throwable t) {
                    Log.w(TAG, "align full patch failed", t);
                    cb.onLog("对齐修正失败，继续使用 LSPatch 原始输出");
                }
                verifyOutput(ctx, installed, result, cb);
                //noinspection ResultOfMethodCallIgnored
                normalized.delete();
                if (!src.equals(installed)) {
                    //noinspection ResultOfMethodCallIgnored
                    src.delete();
                }
                if (copiedUriApk != null) {
                    //noinspection ResultOfMethodCallIgnored
                    copiedUriApk.delete();
                }
                cb.onLog("生成成功: " + result.getName() + " (" + (result.length() / 1024 / 1024) + " MB)");
                cb.onDone(result);
            } catch (Throwable t) {
                Log.e(TAG, "patch failed", t);
                if (copiedUriApk != null) {
                    //noinspection ResultOfMethodCallIgnored
                    copiedUriApk.delete();
                }
                cb.onError(String.valueOf(t.getMessage() == null ? t : t.getMessage()));
            }
        }, "patch-worker").start();
    }
}
