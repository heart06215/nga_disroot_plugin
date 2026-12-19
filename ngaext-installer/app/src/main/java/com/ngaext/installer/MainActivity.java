package com.ngaext.installer;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;

public class MainActivity extends Activity {

    private static final int REQ_PICK_APK = 101;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView envCard, status, log;
    private Button btnBuild, btnHotUpdate, btnPickApk, btnRemovePlugin, btnOpenNga, btnUninstall, btnInstall;
    private ProgressBar progress;
    private ScrollView pageView;
    private File patched;
    private boolean oneClickPending;
    private boolean removePending;
    private File pendingInstall;
    private BroadcastReceiver uninstallReceiver;
    private int uninstallPolls;
    private PatchManager.EnvInfo currentEnv;
    private boolean waitingForInstallPermission;
    private Runnable pendingPermission;
    private boolean activityResumed;

    private final PatchManager.Callback patchCallback = new PatchManager.Callback() {
        @Override public void onLog(String line) { append(line); }
        @Override public void onDone(File apk) {
            patched = apk;
            getPreferences(MODE_PRIVATE).edit().putString("patched", apk.getAbsolutePath()).apply();
            final boolean auto = oneClickPending;
            final boolean removed = removePending;
            oneClickPending = false;
            removePending = false;
            ui.post(() -> {
                getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                progress.setVisibility(View.GONE);
                setBusy(false);
                btnInstall.setEnabled(true);
                append(removed ? ("去插件包已就绪：" + apk.getName()) : ("补丁包已就绪：" + apk.getName()));
                if (removed) {
                    status.setText("插件已移除，正在打开系统安装确认（保留 NGA 和登录）…");
                    installPatched();
                    return;
                }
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
            final boolean removed = removePending;
            removePending = false;
            ui.post(() -> {
                getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                progress.setVisibility(View.GONE);
                setBusy(false);
                status.setText((removed ? "卸载插件失败：" : "生成失败：") + message);
                append("错误：" + message);
            });
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 整个页面只有一个外层滚动容器，底部按钮不会再被日志区或导航栏挡住
        pageView = new ScrollView(this);
        pageView.setFillViewport(true);
        pageView.setClipToPadding(false);
        pageView.setBackgroundColor(0xFFFBF7F0);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(18), dp(18), dp(18), dp(32) + navBarHeight());
        root.setBackgroundColor(0xFFFBF7F0);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(android.view.Gravity.CENTER_VERTICAL);

        ImageView icon = new ImageView(this);
        icon.setImageDrawable(getApplicationInfo().loadIcon(getPackageManager()));
        LinearLayout.LayoutParams iconLp = new LinearLayout.LayoutParams(dp(54), dp(54));
        iconLp.setMargins(0, 0, dp(12), 0);
        header.addView(icon, iconLp);

        TextView title = new TextView(this);
        title.setText("NGA 转译 · 一键安装器");
        title.setTextSize(23);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(0xFF2F271C);
        header.addView(title, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        LinearLayout notice = buildInstallNotice();
        LinearLayout.LayoutParams noticeLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        noticeLp.setMargins(0, dp(12), 0, dp(12));

        envCard = new TextView(this);
        envCard.setTextSize(14);
        envCard.setLineSpacing(dp(3), 1.12f);
        envCard.setTextColor(0xFF5C4B33);
        envCard.setBackground(rounded(0xFFF3E9D2, 0xFFE3D0A2, dp(10)));
        envCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams envLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        envLp.setMargins(0, 0, 0, dp(10));

        status = new TextView(this);
        status.setText("准备就绪：点击下方大按钮，按提示完成首次卸载和安装");
        status.setTextSize(15);
        status.setTypeface(Typeface.DEFAULT_BOLD);
        status.setTextColor(0xFF8A6A22);
        status.setPadding(0, dp(2), 0, dp(8));

        btnBuild = new Button(this);
        btnBuild.setText("一键安装 NGA 插件");
        stylePrimaryButton(btnBuild);
        btnBuild.setOnClickListener(v -> startPatch(true, null, null));
        LinearLayout.LayoutParams buildLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(78));
        buildLp.setMargins(0, dp(2), 0, dp(10));

        btnHotUpdate = new Button(this);
        btnHotUpdate.setText("检查在线更新（60KB 模块热更）");
        styleSecondaryButton(btnHotUpdate);
        btnHotUpdate.setOnClickListener(v -> checkRemoteUpdate());
        LinearLayout.LayoutParams hotLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(46));
        hotLp.setMargins(0, 0, 0, dp(6));

        btnPickApk = new Button(this);
        btnPickApk.setText("选择本地官方 APK 打补丁");
        styleSecondaryButton(btnPickApk);
        btnPickApk.setOnClickListener(v -> pickLocalApk());
        LinearLayout.LayoutParams pickLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(46));
        pickLp.setMargins(0, 0, 0, dp(6));

        btnRemovePlugin = new Button(this);
        btnRemovePlugin.setText("一键卸载插件（保留 NGA 和登录）");
        styleDangerButton(btnRemovePlugin);
        btnRemovePlugin.setOnClickListener(v -> startRemovePlugin());
        LinearLayout.LayoutParams removeLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(46));
        removeLp.setMargins(0, 0, 0, dp(6));

        btnOpenNga = new Button(this);
        btnOpenNga.setText("打开 NGA");
        styleSecondaryButton(btnOpenNga);
        btnOpenNga.setVisibility(View.GONE);
        btnOpenNga.setOnClickListener(v -> openNga());
        LinearLayout.LayoutParams openLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(46));
        openLp.setMargins(0, 0, 0, dp(6));

        LinearLayout fallbackRow = new LinearLayout(this);
        fallbackRow.setOrientation(LinearLayout.HORIZONTAL);
        btnInstall = new Button(this);
        btnInstall.setText("安装补丁");
        styleSubButton(btnInstall);
        btnInstall.setEnabled(false);
        btnInstall.setOnClickListener(v -> installPatched());
        btnUninstall = new Button(this);
        btnUninstall.setText("卸载 NGA");
        styleSubButton(btnUninstall);
        btnUninstall.setOnClickListener(v -> uninstallTarget());
        Button diag = new Button(this);
        diag.setText("复制日志");
        styleSubButton(diag);
        diag.setOnClickListener(v -> copyDiagnostics());
        LinearLayout.LayoutParams third = new LinearLayout.LayoutParams(
                0, dp(42), 1f);
        fallbackRow.addView(btnInstall, third);
        fallbackRow.addView(btnUninstall, third);
        fallbackRow.addView(diag, third);
        LinearLayout.LayoutParams fallbackLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        fallbackLp.setMargins(0, 0, 0, dp(6));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setVisibility(View.GONE);

        log = new TextView(this);
        log.setTextSize(12);
        log.setLineSpacing(dp(2), 1.08f);
        log.setTextColor(0xFF5C4B33);
        log.setBackground(rounded(0xFFF4EFE3, 0xFFE6D8B9, dp(8)));
        log.setPadding(dp(10), dp(8), dp(10), dp(8));
        log.setMinHeight(dp(84));
        LinearLayout.LayoutParams logLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        logLp.setMargins(0, dp(2), 0, 0);

        root.addView(header);
        root.addView(notice, noticeLp);
        root.addView(envCard, envLp);
        root.addView(status);
        root.addView(btnBuild, buildLp);
        root.addView(btnHotUpdate, hotLp);
        root.addView(btnPickApk, pickLp);
        root.addView(btnRemovePlugin, removeLp);
        root.addView(btnOpenNga, openLp);
        root.addView(fallbackRow, fallbackLp);
        root.addView(progress);
        root.addView(log, logLp);
        pageView.addView(root, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));
        setContentView(pageView);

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
        activityResumed = true;
        refreshEnv();
        if (waitingForInstallPermission) {
            if (canInstallPackages()) {
                waitingForInstallPermission = false;
                Runnable next = pendingPermission;
                pendingPermission = null;
                if (next != null) next.run();
            } else {
                status.setText("请允许安装未知应用后返回，安装流程会自动继续");
            }
        }
        if (pendingInstall != null && !isTargetInstalled()) {
            ui.postDelayed(this::continueInstallAfterUninstall, 300);
        }
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        super.onPause();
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
            if (hasUsableCachedPatch()) {
                sb.append("本机 NGA：未安装（补丁包已保留，可直接安装）");
                btnBuild.setText("安装已生成的补丁版 NGA");
                if (!PatchService.isRunning()) {
                    status.setText("检测到已生成的补丁包：点大按钮直接打开系统安装确认");
                }
            } else {
                sb.append("本机 NGA：未安装（请先安装官方 NGA，或直接选择本地官方 APK）");
                btnBuild.setText("一键安装 NGA 插件");
            }
            btnOpenNga.setVisibility(View.GONE);
            btnUninstall.setEnabled(false);
            btnRemovePlugin.setEnabled(false);
            btnRemovePlugin.setAlpha(0.5f);
        } else {
            sb.append("本机 NGA：v").append(currentEnv.versionName)
                    .append("（").append(currentEnv.versionCode).append("）\n");
            btnOpenNga.setVisibility(View.VISIBLE);
            btnUninstall.setEnabled(true);
            boolean canRemovePlugin = currentEnv.hasModuleEntry && currentEnv.signatureMatchesDefault;
            btnRemovePlugin.setEnabled(canRemovePlugin);
            btnRemovePlugin.setAlpha(canRemovePlugin ? 1f : 0.5f);
            if (currentEnv.isSplitApk) {
                sb.append("状态：多包 Split APK（不支持直接读取，请选用「选择本地官方 APK 打补丁」）");
                btnBuild.setText("一键安装 NGA 插件");
            } else if (currentEnv.canHotUpdate()) {
                sb.append("状态：已安装同密钥改版（支持 3 秒原地热更新，不掉登录）");
                btnBuild.setText("一键热更新插件（3 秒 · 保留登录）");
            } else if (currentEnv.hasLspatch && !currentEnv.hasModuleEntry && currentEnv.signatureMatchesDefault) {
                sb.append("状态：已安装去插件版 NGA（保留登录）；可点「一键安装」重新注入插件");
                btnBuild.setText("一键安装 NGA 插件");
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

    private void startRemovePlugin() {
        refreshEnv();
        if (currentEnv == null || !currentEnv.installed) {
            status.setText("设备上未安装 NGA");
            return;
        }
        if (!currentEnv.hasLspatch || !currentEnv.hasModuleEntry) {
            status.setText("当前 NGA 没有检测到插件，无需卸载");
            return;
        }
        if (!currentEnv.signatureMatchesDefault) {
            status.setText("当前 NGA 不是本安装器的补丁签名，无法保留登录直接移除插件");
            return;
        }
        ensureInstallPermission(() -> {
            removePending = true;
            oneClickPending = false;
            setBusy(true);
            getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            progress.setVisibility(View.VISIBLE);
            status.setText("正在移除插件（保留 NGA 本体和登录）…");
            append("--- 一键卸载插件 ---");
            PatchService.setCallback(patchCallback);
            PatchService.startRemovePlugin(this);
        });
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

    private boolean hasUsableCachedPatch() {
        if (patched == null || !patched.isFile() || patched.length() < 1024 * 1024) return false;
        try {
            android.content.pm.PackageInfo pi = getPackageManager()
                    .getPackageArchiveInfo(patched.getAbsolutePath(), 0);
            return pi != null && PatchManager.TARGET.equals(pi.packageName);
        } catch (Throwable t) {
            return false;
        }
    }

    private void startPatch(boolean oneClick, File customModule, Uri localApkUri) {
        if (oneClick && customModule == null && localApkUri == null
                && !isTargetInstalled() && hasUsableCachedPatch()) {
            append("本机未安装 NGA，但已有生成的补丁包，直接打开系统安装确认…");
            ensureInstallPermission(this::installPatched);
            return;
        }
        // 点“一键安装”时先申请安装未知应用权限，授权返回后自动继续
        ensureInstallPermission(() -> startPatchInternal(oneClick, customModule, localApkUri));
    }

    private void startPatchInternal(boolean oneClick, File customModule, Uri localApkUri) {
        oneClickPending = oneClick;
        setBusy(true);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        progress.setVisibility(View.VISIBLE);
        status.setText("正在处理（后台保活中，切出桌面也不会中断）…");
        append("--- 开始 ---");
        PatchService.setCallback(patchCallback);
        PatchService.start(this, customModule, localApkUri);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private int navBarHeight() {
        int id = getResources().getIdentifier("navigation_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : dp(24);
    }

    private GradientDrawable rounded(int fill, int stroke, int radius) {
        return rounded(fill, stroke, radius, 1);
    }

    private GradientDrawable rounded(int fill, int stroke, int radius, int strokeWidth) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(fill);
        bg.setCornerRadius(radius);
        if (stroke != 0) bg.setStroke(dp(strokeWidth), stroke);
        return bg;
    }

    private LinearLayout buildInstallNotice() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(rounded(0xFFFFF3D6, 0xFFD2A43C, dp(14), 2));
        card.setPadding(dp(14), dp(12), dp(14), dp(12));

        TextView head = new TextView(this);
        head.setText("首次安装：必须先卸载官方 NGA，再重新安装");
        head.setTextSize(18);
        head.setTypeface(Typeface.DEFAULT_BOLD);
        head.setTextColor(0xFF6B3E16);
        head.setPadding(0, 0, 0, dp(5));

        TextView body = new TextView(this);
        body.setText("官方版和补丁版签名不同，不能直接覆盖安装。\n"
                + "① 点下方大按钮，先允许“安装未知应用”权限\n"
                + "② 系统卸载确认中卸载官方 NGA（会清一次登录）\n"
                + "③ 安装器自动打开安装确认，完成后打开 NGA 即可\n"
                + "以后已装同密钥改版可直接热更新，不用再卸载。\n"
                + "想恢复原版可点「一键卸载插件」，同样保留 NGA 和登录。");
        body.setTextSize(13);
        body.setTextColor(0xFF5C4B33);
        body.setLineSpacing(dp(3), 1.10f);
        body.setPadding(0, 0, 0, 0);

        card.addView(head);
        card.addView(body);
        return card;
    }

    private void stylePrimaryButton(Button b) {
        b.setTextSize(18);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(0xFFFFFFFF);
        b.setPadding(dp(12), dp(12), dp(12), dp(12));
        GradientDrawable bg = rounded(0xFF9A7424, 0xFF7A5A1B, dp(14), 1);
        b.setBackground(bg);
        b.setElevation(dp(3));
    }

    private void styleSecondaryButton(Button b) {
        b.setTextSize(14);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(0xFF7A5A1B);
        b.setPadding(dp(8), dp(8), dp(8), dp(8));
        b.setMinHeight(dp(46));
        b.setBackground(rounded(0xFFFFFDF8, 0xFFD8BE84, dp(10)));
    }

    private void styleDangerButton(Button b) {
        b.setTextSize(14);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(0xFF9A3B2E);
        b.setPadding(dp(8), dp(8), dp(8), dp(8));
        b.setMinHeight(dp(46));
        b.setBackground(rounded(0xFFFFF8F4, 0xFFE0B5AA, dp(10)));
    }

    private void styleSubButton(Button b) {
        b.setTextSize(12);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(0xFF7A5A1B);
        b.setPadding(dp(4), dp(6), dp(4), dp(6));
        b.setMinHeight(dp(42));
        b.setBackground(rounded(0xFFFFFDF8, 0xFFD8BE84, dp(8)));
    }

    private boolean canInstallPackages() {
        return Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
    }

    private void ensureInstallPermission(Runnable next) {
        if (canInstallPackages()) {
            next.run();
            return;
        }
        pendingPermission = next;
        if (waitingForInstallPermission) return;
        waitingForInstallPermission = true;
        new AlertDialog.Builder(this)
                .setTitle("先允许安装应用")
                .setMessage("安装补丁版 NGA 需要“安装未知应用”权限。\n"
                        + "点“去开启”后，在系统页面打开“允许来自此来源的应用”，返回后会自动继续。")
                .setPositiveButton("去开启", (d, w) -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getPackageName())));
                    } catch (Throwable t) {
                        waitingForInstallPermission = false;
                        pendingPermission = null;
                        status.setText("无法打开权限页，请手动到系统设置允许安装未知应用");
                        append("权限页打开失败：" + t.getMessage());
                    }
                })
                .setNegativeButton("取消", (d, w) -> {
                    waitingForInstallPermission = false;
                    pendingPermission = null;
                    status.setText("已取消；允许安装应用后再点大按钮");
                })
                .setOnCancelListener(d -> {
                    waitingForInstallPermission = false;
                    pendingPermission = null;
                })
                .show();
    }

    private void setBusy(boolean busy) {
        btnBuild.setEnabled(!busy);
        btnBuild.setAlpha(busy ? 0.55f : 1f);
        btnHotUpdate.setEnabled(!busy);
        btnPickApk.setEnabled(!busy);
        btnRemovePlugin.setEnabled(!busy && currentEnv != null
                && currentEnv.installed && currentEnv.hasModuleEntry && currentEnv.signatureMatchesDefault);
        btnRemovePlugin.setAlpha(btnRemovePlugin.isEnabled() ? 1f : 0.5f);
    }

    private void uninstallThenInstall(File apk) {
        pendingInstall = apk;
        uninstallPolls = 0;
        PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
        uninstallReceiver = PackageInstallerHelper.watchUninstall(this, PatchManager.TARGET, () -> ui.post(() -> {
            if (pendingInstall != null) {
                status.setText("官方 NGA 已卸载，正在准备打开安装确认…");
                ui.postDelayed(this::continueInstallAfterUninstall, 500);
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
            if (activityResumed) {
                ui.postDelayed(this::continueInstallAfterUninstall, 300);
            }
            return;
        }
        if (++uninstallPolls > 120) {
            pendingInstall = null;
            PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
            uninstallReceiver = null;
            status.setText("未检测到卸载完成，可点「安装补丁」继续");
            return;
        }
        ui.postDelayed(this::pollAfterUninstall, 500);
    }

    private void continueInstallAfterUninstall() {
        if (pendingInstall == null || !activityResumed || isTargetInstalled()) return;
        File apk = pendingInstall;
        pendingInstall = null;
        PackageInstallerHelper.unregisterQuietly(this, uninstallReceiver);
        uninstallReceiver = null;
        patched = apk;
        getPreferences(MODE_PRIVATE).edit().putString("patched", apk.getAbsolutePath()).apply();
        btnInstall.setEnabled(true);
        refreshEnv();
        status.setText("已卸载，正在打开系统安装确认…");
        append("官方 NGA 已卸载，直接打开已生成补丁包的安装确认…");
        installPatched();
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
        if (!canInstallPackages()) {
            ensureInstallPermission(this::installPatched);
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
