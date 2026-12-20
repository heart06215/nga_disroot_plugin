package com.ngaext.installer;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

import java.io.File;

public class MainActivity extends Activity {

    private static final int REQ_PICK_APK = 101;
    private static final String PREF_SHARE_MODE = "share_mode_enabled";

    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView envCard, status, log;
    private Button btnBuild, btnPickApk, btnOpenNga;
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
                append("补丁包已就绪：" + apk.getName());
                if (!auto) {
                    status.setText("补丁包已生成，正在准备安装…");
                    installPatched();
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
                status.setText("处理失败：" + message);
                append("错误：" + message);
            });
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(36, 42, 36, 28);
        root.setBackgroundColor(0xFFFBF7F0);

        TextView title = new TextView(this);
        title.setText("NGA 转译安装器");
        title.setTextSize(26);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(0xFF2F271C);

        envCard = new TextView(this);
        envCard.setTextSize(15);
        envCard.setLineSpacing(6f, 1.15f);
        envCard.setTextColor(0xFF5C4B33);
        envCard.setBackgroundColor(0xFFF3E9D2);
        envCard.setPadding(28, 22, 28, 22);
        LinearLayout.LayoutParams envLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        envLp.setMargins(0, 18, 0, 18);

        status = new TextView(this);
        status.setText("就绪：点下方按钮即可自动完成");
        status.setTextSize(18);
        status.setTypeface(Typeface.DEFAULT_BOLD);
        status.setTextColor(0xFF8A6A22);
        status.setPadding(0, 4, 0, 14);

        // 放大版进度条，处理过程更醒目
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setScaleY(3.2f);
        progress.setVisibility(View.GONE);
        LinearLayout.LayoutParams progLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        progLp.setMargins(0, 12, 0, 26);

        btnBuild = new Button(this);
        btnBuild.setText("一键安装 NGA 插件");
        stylePrimaryButton(btnBuild);
        btnBuild.setOnClickListener(v -> onPrimaryAction());

        btnOpenNga = new Button(this);
        btnOpenNga.setText("打开 NGA");
        styleSecondaryButton(btnOpenNga);
        btnOpenNga.setVisibility(View.GONE);
        btnOpenNga.setOnClickListener(v -> openNga());

        btnPickApk = new Button(this);
        btnPickApk.setText("选择本地官方 APK");
        styleSecondaryButton(btnPickApk);
        btnPickApk.setOnClickListener(v -> pickLocalApk());

        // 可选开关：免改包分享转译模式（默认关闭）
        LinearLayout shareRow = new LinearLayout(this);
        shareRow.setOrientation(LinearLayout.HORIZONTAL);
        shareRow.setGravity(Gravity.CENTER_VERTICAL);
        shareRow.setPadding(8, 20, 8, 12);
        TextView shareLabel = new TextView(this);
        shareLabel.setText("免改包分享转译模式（可选）");
        shareLabel.setTextSize(14);
        shareLabel.setTextColor(0xFF6E5D42);
        Switch shareSwitch = new Switch(this);
        boolean shareOn = getPreferences(MODE_PRIVATE).getBoolean(PREF_SHARE_MODE, false);
        shareSwitch.setChecked(shareOn);
        shareSwitch.setOnCheckedChangeListener((buttonView, isChecked) -> toggleShareMode(isChecked));
        shareRow.addView(shareLabel, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        shareRow.addView(shareSwitch);

        Button diag = new Button(this);
        diag.setText("复制诊断日志");
        diag.setTextSize(13);
        diag.setAllCaps(false);
        diag.setTextColor(0xFF8A6A22);
        diag.setBackgroundColor(0x00000000);
        diag.setPadding(8, 10, 8, 10);
        diag.setOnClickListener(v -> copyDiagnostics());

        ScrollView scroll = new ScrollView(this);
        log = new TextView(this);
        log.setTextSize(13);
        log.setTextColor(0xFF5C4B33);
        log.setPadding(0, 10, 0, 0);
        scroll.addView(log);

        root.addView(title);
        root.addView(envCard, envLp);
        root.addView(status);
        root.addView(progress, progLp);
        LinearLayout.LayoutParams primaryLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        primaryLp.setMargins(0, 0, 0, dp(12));
        LinearLayout.LayoutParams secondaryLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        secondaryLp.setMargins(0, 0, 0, dp(10));
        root.addView(btnBuild, primaryLp);
        root.addView(btnOpenNga, secondaryLp);
        root.addView(btnPickApk, secondaryLp);
        root.addView(shareRow);
        root.addView(diag);
        root.addView(scroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        PatchService.setCallback(patchCallback);
        cleanupOldPatchCache();
        restoreSavedPatch(savedInstanceState);
        refreshEnv();
        handleIncomingApkIntent(getIntent());
    }

    private void toggleShareMode(boolean enable) {
        getPreferences(MODE_PRIVATE).edit().putBoolean(PREF_SHARE_MODE, enable).apply();
        try {
            ComponentName cn = new ComponentName(this, ShareDecryptActivity.class);
            getPackageManager().setComponentEnabledSetting(
                    cn,
                    enable ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                            : PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP);
            status.setText(enable
                    ? "已开启：可在 NGA 选中链接点「分享 → NGA 免改包转译」"
                    : "已关闭免改包分享转译入口");
        } catch (Throwable t) {
            append("切换分享模式失败：" + t.getMessage());
        }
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
            if (f.exists()) patched = f;
        }
    }

    private void refreshEnv() {
        currentEnv = PatchManager.inspectEnvironment(this);
        StringBuilder sb = new StringBuilder();
        sb.append("内置模块版本：v").append(currentEnv.bundledModuleVersion.isEmpty() ? "?" : currentEnv.bundledModuleVersion).append("\n");
        if (!currentEnv.installed) {
            sb.append("本机 NGA：未安装（请先装官方 NGA，或选择本地官方 APK）");
            btnBuild.setText("一键安装 NGA 插件");
            btnOpenNga.setVisibility(View.GONE);
        } else {
            sb.append("本机 NGA：v").append(currentEnv.versionName)
                    .append("（").append(currentEnv.versionCode).append("）\n");
            btnOpenNga.setVisibility(View.VISIBLE);
            if (currentEnv.isSplitApk) {
                sb.append("状态：多包 Split APK（请用「选择本地官方 APK」）");
                btnBuild.setText("一键安装 NGA 插件");
            } else if (currentEnv.canHotUpdate()) {
                sb.append("状态：已安装同密钥改版（原地热更新，不掉登录）");
                btnBuild.setText("一键更新插件（保留登录）");
            } else if (currentEnv.hasLspatch) {
                sb.append("状态：已安装改版但签名不同（需重新安装）");
                btnBuild.setText("一键重新安装 NGA 插件");
            } else {
                sb.append("状态：官方原版（首次安装会重装一次 NGA）");
                btnBuild.setText("一键安装 NGA 插件");
            }
        }
        envCard.setText(sb.toString());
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

    private void onPrimaryAction() {
        if (currentEnv != null && currentEnv.canHotUpdate()) {
            // 合并“在线更新”与“一键热更新”：先检查线上新版，无新版或离线时自动用内置模块原地更新
            setBusy(true);
            progress.setVisibility(View.VISIBLE);
            status.setText("正在检查更新并准备原地更新…");
            append("--- 检查在线更新 ---");
            String curVer = currentEnv.bundledModuleVersion;
            ModuleUpdater.checkAndDownload(this, curVer, new ModuleUpdater.Callback() {
                @Override public void onLog(String line) { append(line); }
                @Override public void onReady(ModuleUpdater.ReleaseInfo info) {
                    ui.post(() -> {
                        if (info.upToDate || info.downloadedModule == null) {
                            append("线上无更新版本，使用内置模块原地热更新…");
                            startPatch(true, null, null);
                            return;
                        }
                        append("已获取线上新版本 " + info.tag + "，正在合并到 NGA…");
                        startPatch(true, info.downloadedModule, null);
                    });
                }
                @Override public void onError(String message) {
                    ui.post(() -> {
                        append("在线检查跳过（" + message + "），改用内置模块热更新…");
                        startPatch(true, null, null);
                    });
                }
            });
            return;
        }
        startPatch(true, null, null);
    }

    private void startPatch(boolean oneClick, File customModule, Uri localApkUri) {
        oneClickPending = oneClick;
        setBusy(true);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        progress.setVisibility(View.VISIBLE);
        status.setText("正在处理中，请勿退出…");
        append("--- 开始 ---");
        PatchService.setCallback(patchCallback);
        PatchService.start(this, customModule, localApkUri);
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private void stylePrimaryButton(Button b) {
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(0xFFFFFFFF);
        b.setMinHeight(dp(64));
        b.setPadding(dp(20), dp(18), dp(20), dp(18));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFF8A6A22);
        bg.setCornerRadius(dp(12));
        b.setBackground(bg);
    }

    private void styleSecondaryButton(Button b) {
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        b.setAllCaps(false);
        b.setTextColor(0xFF4A3D29);
        b.setMinHeight(dp(50));
        b.setPadding(dp(16), dp(12), dp(16), dp(12));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFFF3E9D2);
        bg.setStroke(dp(1), 0xFFD9C7A3);
        bg.setCornerRadius(dp(10));
        b.setBackground(bg);
    }

    private void setBusy(boolean busy) {
        btnBuild.setEnabled(!busy);
        btnBuild.setAlpha(busy ? 0.6f : 1.0f);
        btnPickApk.setEnabled(!busy);
        btnOpenNga.setEnabled(!busy);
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
            status.setText("未检测到卸载完成，请重试一键安装");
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

    private void installPatched() {
        if (patched == null || !patched.exists()) {
            append("补丁包不存在，请重新生成");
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
                    // 仅当直接拉起安装失败且确实缺少未知来源权限时，才引导打开系统设置
                    String msgLow = String.valueOf(message).toLowerCase(java.util.Locale.ROOT);
                    if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()
                            && (msgLow.contains("permission") || msgLow.contains("security") || msgLow.contains("unknown"))) {
                        try {
                            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName())));
                        } catch (Throwable t) {
                            append("请手动到系统设置里允许安装未知应用");
                        }
                    }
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
