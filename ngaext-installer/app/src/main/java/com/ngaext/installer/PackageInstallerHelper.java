package com.ngaext.installer;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/** 封装 PackageInstaller Session 安装与卸载广播监听，无缝衔接卸载后自动弹窗安装。 */
final class PackageInstallerHelper {

    private static final String ACTION_INSTALL_RESULT = "com.ngaext.installer.ACTION_INSTALL_RESULT";

    interface InstallCallback {
        void onSuccess();
        void onError(String message);
    }

    private PackageInstallerHelper() {}

    static void installApk(Context ctx, File apk, InstallCallback cb) {
        final Context app = ctx.getApplicationContext();
        final String action = ACTION_INSTALL_RESULT + "." + System.currentTimeMillis();
        final BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try {
                            app.startActivity(confirm);
                        } catch (Throwable t) {
                            unregisterQuietly(app, this);
                            cb.onError("无法拉起系统安装确认：" + t.getMessage());
                        }
                    }
                    return;
                }
                unregisterQuietly(app, this);
                if (status == PackageInstaller.STATUS_SUCCESS) {
                    cb.onSuccess();
                } else {
                    String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                    if (status == PackageInstaller.STATUS_FAILURE_CONFLICT) {
                        cb.onError("签名冲突，请先点「卸载 NGA」后再安装");
                    } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                        cb.onError("已取消安装，可随时重试");
                    } else {
                        cb.onError(msg != null && !msg.isEmpty() ? msg : ("安装失败（status=" + status + "）"));
                    }
                }
            }
        };

        IntentFilter filter = new IntentFilter(action);
        if (Build.VERSION.SDK_INT >= 33) {
            app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            app.registerReceiver(receiver, filter);
        }

        new Thread(() -> {
            PackageInstaller.Session session = null;
            try {
                PackageInstaller pi = app.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                        PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(PatchManager.TARGET);
                params.setSize(apk.length());
                applyApkIdentity(app, params, apk);
                int sessionId = pi.createSession(params);
                session = pi.openSession(sessionId);

                try (InputStream in = new FileInputStream(apk);
                     OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                    byte[] buf = new byte[1 << 16];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    session.fsync(out);
                }

                Intent callbackIntent = new Intent(action);
                callbackIntent.setPackage(app.getPackageName());
                int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                        | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                PendingIntent pending = PendingIntent.getBroadcast(app, sessionId, callbackIntent, piFlags);
                session.commit(pending.getIntentSender());
            } catch (Throwable t) {
                if (session != null) {
                    try { session.abandon(); } catch (Throwable ignored) {}
                }
                unregisterQuietly(app, receiver);
                cb.onError(String.valueOf(t.getMessage() == null ? t : t.getMessage()));
            }
        }, "pkg-install-session").start();
    }


    /** 把补丁包自己的图标和名称交给系统安装确认页，避免 MIUI 弹窗显示空白图标 */
    private static void applyApkIdentity(Context app, PackageInstaller.SessionParams params, File apk) {
        try {
            PackageManager pm = app.getPackageManager();
            PackageInfo pi = pm.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
            if (pi == null || pi.applicationInfo == null) return;
            pi.applicationInfo.sourceDir = apk.getAbsolutePath();
            pi.applicationInfo.publicSourceDir = apk.getAbsolutePath();
            CharSequence label = pi.applicationInfo.loadLabel(pm);
            if (label != null && label.length() > 0) params.setAppLabel(label);
            Drawable icon = pi.applicationInfo.loadIcon(pm);
            if (icon == null) return;
            int size = Math.max(96, Math.round(72 * app.getResources().getDisplayMetrics().density));
            Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bmp);
            icon.setBounds(0, 0, size, size);
            icon.draw(canvas);
            params.setAppIcon(bmp);
        } catch (Throwable ignored) {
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
