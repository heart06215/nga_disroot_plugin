package com.ngaext.installer;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;

public class MainActivity extends Activity {

    private static final int REQ_PICK_APK = 101;
    private static final int REQ_NOTIF_PERM = 102;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView envCard, status, log;
    private Button btnBuild, btnHotUpdate, btnPickApk, btnOpenNga, btnUninstall, btnInstall;
    private ProgressBar progress;
    private File patched;
    private boolean oneClickPending;
    private File pendingInstall;
    private BroadcastReceiver uninstallReceiver;
    private int uninstallPolls;
    private PatchManager.EnvInfo currentEnv;

    private final PatchManager.Callback patchCallback = new PatchManager.Callback() {
        @Override public void onLog(String line) { append(line); }
        @Override public void onDone(File apk) {
            patched = apk;
            getPreferences(MODE_PRIVATE).edit().putString("patched", apk.getAbsolutePath()).apply();
            final boolean auto = oneClickPending;
            oneClickPending = false;
            ui.post(() -> {
                getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                progress.setVisibility(View.GONE);
                setBusy(false);
                btnInstall.setEnabled(true);
                append("补丁包已就绪：" + apk.getName());
                if (!auto) {
                    status.setText("补丁包已生成，可点「安装补丁包」");
                    return;
                }
                refreshEnv();
                if (currentEnv != null && currentEnv.canHotUpdate()) {
                    status.setText("正在原地更新插件（保留登录）…");
                    installPatched();
                } else if (currentEnv != null && currentEnv.installed && !currentEnv.signatureMatchesDefault) {
                    status.setText("首次安装/签名不同：正在请求卸载官方 NGA…");
                    uninstallThenInstall(apk);
                } else {
                    status.setText("正在打开系统安装确认…");
                    installPatched();
                }
            });
        }
        @Override public void onError(String message) {
            oneClickPending = false;
            ui.post(() -> {
                getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                progress.setVisibility(View.GONE);
                setBusy(false);
                status.setText("生成失败：" + message);
                append("错误：" + message);
            });
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(36, 42, 36, 32);
        root.setBackgroundColor(0xFFFBF7F0);

        TextView title = new TextView(this);
        title.setText("NGA 转译一键安装器");
        title.setTextSize(25);
        title.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        title.setTextColor(0xFF2F271C);

        envCard = new TextView(this);
        envCard.setTextSize(15);
        envCard.setLineSpacing(6f, 1.15f);
        envCard.setTextColor(0xFF5C4B33);
        envCard.setBackgroundColor(0xFFF3E9D2);
        envCard.setPadding(28, 22, 28, 22);
        LinearLayout.LayoutParams envLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        envLp.setMargins(0, 16, 0, 16);

        status = new TextView(this);
        status.setText("就绪：点下方按钮即可自动完成");
        status.setTextSize(16);
        status.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        status.setTextColor(0xFF8A6A22);
        status.setPadding(0, 4, 0, 16);

        btnBuild = new Button(this);
        btnBuild.setText("一键安装 NGA 插件");
        styleMainButton(btnBuild);
        btnBuild.setOnClickListener(v -> startPatch(true, null, null));

        btnHotUpdate = new Button(this);
        btnHotUpdate.setText("检查在线更新（60KB 模块热更）");
        styleMainButton(btnHotUpdate);
        btnHotUpdate.setOnClickListener(v -> checkRemoteUpdate());

        btnPickApk = new Button(this);
        btnPickApk.setText("选择本地官方 APK 打补丁");
        styleMainButton(btnPickApk);
        btnPickApk.setOnClickListener(v -> pickLocalApk());

        btnOpenNga = new Button(this);
        btnOpenNga.setText("打开 NGA");
        styleMainButton(btnOpenNga);
        btnOpenNga.setVisibility(View.GONE);
        btnOpenNga.setOnClickListener(v -> openNga());

        LinearLayout fallbackRow = new LinearLayout(this);
        fallbackRow.setOrientation(LinearLayout.HORIZONTAL);
        btnInstall = new Button(this);
        btnInstall.setText("安装已生成补丁");
        styleSubButton(btnInstall);
        btnInstall.setEnabled(false);
        btnInstall.setOnClickListener(v -> installPatched());
        btnUninstall = new Button(this);
        btnUninstall.setText("卸载 NGA");
        styleSubButton(btnUninstall);
        btnUninstall.setOnClickListener(v -> uninstallTarget());
        Button diag = new Button(this);
        diag.setText("复制诊断日志");
        styleSubButton(diag);
        diag.setOnClickListener(v -> copyDiagnostics());
        LinearLayout.LayoutParams third = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        fallbackRow.addView(btnInstall, third);
        fallbackRow.addView(btnUninstall, third);
        fallbackRow.addView(diag, third);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setVisibility(View.GONE);

        ScrollView scroll = new ScrollView(this);
        log = new TextView(this);
        log.setTextSize(13);
        log.setTextColor(0xFF5C4B33);
        log.setPadding(0, 16, 0, 0);
        scroll.addView(log);

        root.addView(title);
        root.addView(envCard, envLp);
        root.addView(status);
        root.addView(btnBuild);
        root.addView(btnHotUpdate);
        root.addView(btnPickApk);
        root.addView(btnOpenNga);
        root.addView(fallbackRow);
        root.addView(progress);
        root.addView(scroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        PatchService.setCallback(patchCallback);
        cleanupOldPatchCache();
        restoreSavedPatch(savedInstanceState);
        refreshEnv();
        handleIncomingApkIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIncomingApkIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshEnv();
    }

    @Override
    protected void onDestroy() {
        PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
        uninstallReceiver = null;
        super.onDestroy();
    }

    private void restoreSavedPatch(Bundle savedInstanceState) {
        String savedPath = savedInstanceState != null ? savedInstanceState.getString("patched") : null;
        if (savedPath == null) savedPath = getPreferences(MODE_PRIVATE).getString("patched", null);
        if (savedPath != null) {
            File f = new File(savedPath);
            if (f.exists()) {
                patched = f;
                btnInstall.setEnabled(true);
            }
        }
    }

    private void refreshEnv() {
        currentEnv = PatchManager.inspectEnvironment(this);
        StringBuilder sb = new StringBuilder();
        sb.append("内置模块版本：v").append(currentEnv.bundledModuleVersion.isEmpty() ? "?" : currentEnv.bundledModuleVersion).append("\n");
        if (!currentEnv.installed) {
            sb.append("本机 NGA：未安装（请先安装官方 NGA，或直接选择本地官方 APK）");
            btnBuild.setText("一键安装 NGA 插件");
            btnOpenNga.setVisibility(View.GONE);
            btnUninstall.setEnabled(false);
        } else {
            sb.append("本机 NGA：v").append(currentEnv.versionName)
                    .append("（").append(currentEnv.versionCode).append("）\n");
            btnOpenNga.setVisibility(View.VISIBLE);
            btnUninstall.setEnabled(true);
            if (currentEnv.isSplitApk) {
                sb.append("状态：多包 Split APK（不支持直接读取，请选用「选择本地官方 APK 打补丁」）");
                btnBuild.setText("一键安装 NGA 插件");
            } else if (currentEnv.canHotUpdate()) {
                sb.append("状态：已安装同密钥改版（支持 3 秒原地热更新，不掉登录）");
                btnBuild.setText("一键热更新插件（3 秒 · 保留登录）");
            } else if (currentEnv.hasLspatch) {
                sb.append("状态：已安装改版但签名不同（需先卸载再安装）");
                btnBuild.setText("一键重新安装 NGA 插件");
            } else {
                sb.append("状态：官方原版（首次安装会先卸载再装改版，登录会清一次）");
                btnBuild.setText("一键安装 NGA 插件");
            }
        }
        envCard.setText(sb.toString());
    }

    private void requestNotifIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERM);
        }
    }

    private void handleIncomingApkIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        }
        if (uri != null) {
            append("收到外部 APK，开始现场打补丁…");
            startPatch(true, null, uri);
        }
    }

    private void pickLocalApk() {
        Intent it = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        it.addCategory(Intent.CATEGORY_OPENABLE);
        it.setType("*/*");
        it.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/vnd.android.package-archive", "application/octet-stream"});
        startActivityForResult(it, REQ_PICK_APK);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PICK_APK && resultCode == RESULT_OK && data != null && data.getData() != null) {
            startPatch(true, null, data.getData());
        }
    }

    private void checkRemoteUpdate() {
        setBusy(true);
        progress.setVisibility(View.VISIBLE);
        status.setText("正在检查新版本…");
        append("--- 检查在线更新 ---");
        String curVer = currentEnv != null ? currentEnv.bundledModuleVersion : "";
        ModuleUpdater.checkAndDownload(this, curVer, new ModuleUpdater.Callback() {
            @Override public void onLog(String line) { append(line); }
            @Override public void onReady(ModuleUpdater.ReleaseInfo info) {
                ui.post(() -> {
                    if (info.upToDate) {
                        progress.setVisibility(View.GONE);
                        setBusy(false);
                        status.setText("当前已是最新版本 " + info.tag);
                        return;
                    }
                    status.setText("已获取 " + info.tag + "，正在合并到 NGA…");
                    startPatch(true, info.downloadedModule, null);
                });
            }
            @Override public void onError(String message) {
                ui.post(() -> {
                    progress.setVisibility(View.GONE);
                    setBusy(false);
                    status.setText("在线更新失败：" + message);
                    append("更新失败：" + message);
                });
            }
        });
    }

    private void startPatch(boolean oneClick, File customModule, Uri localApkUri) {
        requestNotifIfNeeded();
        oneClickPending = oneClick;
        setBusy(true);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        progress.setVisibility(View.VISIBLE);
        status.setText("正在处理（后台保活中，切出桌面也不会中断）…");
        append("--- 开始 ---");
        PatchService.setCallback(patchCallback);
        PatchService.start(this, customModule, localApkUri);
    }

    private static void styleMainButton(Button b) {
        b.setTextSize(17);
        b.setAllCaps(false);
        b.setPadding(20, 24, 20, 24);
    }

    private static void styleSubButton(Button b) {
        b.setTextSize(14);
        b.setAllCaps(false);
        b.setPadding(8, 20, 8, 20);
    }

    private void setBusy(boolean busy) {
        btnBuild.setEnabled(!busy);
        btnHotUpdate.setEnabled(!busy);
        btnPickApk.setEnabled(!busy);
    }

    private void uninstallThenInstall(File apk) {
        pendingInstall = apk;
        uninstallPolls = 0;
        PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
        uninstallReceiver = PackageInstallerHelper.watchUninstall(this, PatchManager.TARGET, () -> ui.post(() -> {
            if (pendingInstall != null) {
                File f = pendingInstall;
                pendingInstall = null;
                patched = f;
                status.setText("已卸载，正在打开安装确认…");
                installPatched();
            }
        }));
        try {
            startActivity(new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + PatchManager.TARGET)));
            ui.postDelayed(this::pollAfterUninstall, 800);
        } catch (Throwable t) {
            append("无法打开卸载界面：" + t.getMessage());
            pendingInstall = null;
        }
    }

    private void pollAfterUninstall() {
        if (pendingInstall == null) return;
        if (!isTargetInstalled()) {
            File apk = pendingInstall;
            pendingInstall = null;
            PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
            uninstallReceiver = null;
            patched = apk;
            status.setText("已卸载，正在打开安装确认…");
            installPatched();
            return;
        }
        if (++uninstallPolls > 120) {
            pendingInstall = null;
            PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
            uninstallReceiver = null;
            status.setText("未检测到卸载完成，可点「安装已生成补丁」继续");
            return;
        }
        ui.postDelayed(this::pollAfterUninstall, 500);
    }

    private boolean isTargetInstalled() {
        try {
            getPackageManager().getPackageInfo(PatchManager.TARGET, 0);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    private void uninstallTarget() {
        try {
            startActivity(new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + PatchManager.TARGET)));
            status.setText("卸载确认已打开，完成后点「安装已生成补丁」");
        } catch (Throwable t) {
            append("无法打开卸载界面：" + t.getMessage());
        }
    }

    private void installPatched() {
        if (patched == null || !patched.exists()) {
            append("补丁包不存在，请重新生成");
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            append("请先允许本应用安装未知来源应用");
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())));
            } catch (Throwable t) {
                append("请手动到系统设置里允许安装未知应用");
            }
            return;
        }
        status.setText("正在提交安装请求…");
        PackageInstallerHelper.installApk(this, patched, new PackageInstallerHelper.InstallCallback() {
            @Override
            public void onSuccess() {
                ui.post(() -> {
                    refreshEnv();
                    status.setText("安装完成！点下方「打开 NGA」即可使用");
                    append("安装成功。");
                });
            }

            @Override
            public void onError(String message) {
                ui.post(() -> {
                    status.setText(message);
                    append("安装提示：" + message);
                });
            }
        });
    }

    private void openNga() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(PatchManager.TARGET);
        if (launch != null) {
            startActivity(launch);
        } else {
            append("未找到 NGA 启动入口");
        }
    }

    private void cleanupOldPatchCache() {
        try {
            long lastUpdate = getPackageManager().getPackageInfo(PatchManager.TARGET, 0).lastUpdateTime;
            if (lastUpdate <= 0) return;
            File cache = getCacheDir();
            File[] roots = cache.listFiles();
            if (roots != null) {
                for (File f : roots) {
                    String n = f.getName();
                    if ((n.equals("base.apk") || n.equals("origin.apk")
                            || n.equals("base_norm.apk") || n.equals("lspatch-keystore.bks"))
                            && f.isFile() && f.lastModified() < lastUpdate) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
            File patchDir = new File(cache, "patch");
            File[] patches = patchDir.listFiles();
            if (patches != null) {
                for (File f : patches) {
                    if (f.isFile() && f.lastModified() < lastUpdate) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (patched != null) outState.putString("patched", patched.getAbsolutePath());
    }

    private void append(String line) {
        ui.post(() -> log.append(line + "\n"));
    }

    private void copyDiagnostics() {
        try {
            String info = "NGAExt " + getPackageName() + " v" + getPackageManager()
                    .getPackageInfo(getPackageName(), 0).versionName
                    + "\nSDK " + Build.VERSION.SDK_INT
                    + " " + Build.MANUFACTURER + " " + Build.MODEL
                    + "\n--- log ---\n" + log.getText();
            android.content.ClipboardManager cm =
                    (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            cm.setPrimaryClip(android.content.ClipData.newPlainText("ngaext", info));
            status.setText("诊断信息已复制到剪贴板");
        } catch (Throwable t) {
            append("复制失败：" + t.getMessage());
        }
    }
}
