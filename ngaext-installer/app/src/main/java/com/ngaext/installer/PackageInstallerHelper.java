package com.ngaext.installer;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.core.content.FileProvider;

import java.io.File;

/** 用 FileProvider + 系统安装器拉起安装确认，避开 MIUI 对 PackageInstaller Session 的拦截。 */
final class PackageInstallerHelper {

    interface InstallCallback {
        void onSuccess();
        void onError(String message);
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static BroadcastReceiver activeInstallReceiver;
    private static Runnable activeInstallTimeout;

    private PackageInstallerHelper() {}

    static void installApk(Context ctx, File apk, InstallCallback cb) {
        final Context app = ctx.getApplicationContext();
        if (activeInstallReceiver != null) {
            unregisterQuietly(app, activeInstallReceiver);
            activeInstallReceiver = null;
        }
        if (activeInstallTimeout != null) {
            MAIN.removeCallbacks(activeInstallTimeout);
            activeInstallTimeout = null;
        }

        final BroadcastReceiver[] holder = new BroadcastReceiver[1];
        holder[0] = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                Uri data = intent.getData();
                if (data == null || !PatchManager.TARGET.equals(data.getSchemeSpecificPart())) return;
                unregisterQuietly(app, holder[0]);
                if (activeInstallReceiver == holder[0]) activeInstallReceiver = null;
                if (activeInstallTimeout != null) {
                    MAIN.removeCallbacks(activeInstallTimeout);
                    activeInstallTimeout = null;
                }
                cb.onSuccess();
            }
        };
        activeInstallReceiver = holder[0];

        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_PACKAGE_ADDED);
        filter.addAction(Intent.ACTION_PACKAGE_REPLACED);
        filter.addDataScheme("package");
        if (Build.VERSION.SDK_INT >= 33) {
            app.registerReceiver(holder[0], filter, Context.RECEIVER_EXPORTED);
        } else {
            app.registerReceiver(holder[0], filter);
        }

        activeInstallTimeout = () -> {
            if (activeInstallReceiver == holder[0]) {
                unregisterQuietly(app, holder[0]);
                activeInstallReceiver = null;
            }
            activeInstallTimeout = null;
            cb.onError("未检测到安装完成；补丁包仍已保留，可直接再次点击安装");
        };
        MAIN.postDelayed(activeInstallTimeout, 10 * 60 * 1000);

        try {
            Uri uri = FileProvider.getUriForFile(app, app.getPackageName() + ".fileprovider", apk);
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(uri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            app.startActivity(install);
        } catch (Throwable t) {
            if (activeInstallReceiver == holder[0]) {
                unregisterQuietly(app, holder[0]);
                activeInstallReceiver = null;
            }
            if (activeInstallTimeout != null) {
                MAIN.removeCallbacks(activeInstallTimeout);
                activeInstallTimeout = null;
            }
            String msg = t.getMessage() == null ? t.toString() : t.getMessage();
            cb.onError("无法拉起系统安装确认：" + msg);
        }
    }

    static BroadcastReceiver watchUninstall(Context ctx, String targetPkg, Runnable onRemoved) {
        final Context app = ctx.getApplicationContext();
        BroadcastReceiver r = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                Uri data = intent.getData();
                if (data != null && targetPkg.equals(data.getSchemeSpecificPart())
                        && !intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) {
                    unregisterQuietly(app, this);
                    onRemoved.run();
                }
            }
        };
        IntentFilter filter = new IntentFilter(Intent.ACTION_PACKAGE_REMOVED);
        filter.addDataScheme("package");
        if (Build.VERSION.SDK_INT >= 33) {
            app.registerReceiver(r, filter, Context.RECEIVER_EXPORTED);
        } else {
            app.registerReceiver(r, filter);
        }
        return r;
    }

    static void unregisterQuietly(Context ctx, BroadcastReceiver r) {
        if (ctx == null || r == null) return;
        try {
            ctx.getApplicationContext().unregisterReceiver(r);
        } catch (Throwable ignored) {
        }
    }
}
