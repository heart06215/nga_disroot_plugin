package com.ngaext.installer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import java.io.File;
import java.lang.ref.WeakReference;

/** 前台服务：在后台执行 LSPatch 补丁 / 热更新，防止切回桌面或弹窗时被系统杀进程。 */
public class PatchService extends Service {

    private static final String CHANNEL_ID = "ngaext_patch";
    private static final int NOTIF_ID = 1001;

    static final String EXTRA_MODULE_PATH = "module_path";
    static final String EXTRA_LOCAL_URI = "local_uri";
    static final String EXTRA_REMOVE_PLUGIN = "remove_plugin";

    private static volatile WeakReference<PatchManager.Callback> activeCallback = new WeakReference<>(null);
    private static volatile boolean running = false;

    public static void setCallback(PatchManager.Callback cb) {
        activeCallback = new WeakReference<>(cb);
    }

    public static boolean isRunning() {
        return running;
    }

    public static void start(Context ctx, File customModule, Uri localApkUri) {
        Intent it = new Intent(ctx, PatchService.class);
        if (customModule != null) it.putExtra(EXTRA_MODULE_PATH, customModule.getAbsolutePath());
        if (localApkUri != null) it.putExtra(EXTRA_LOCAL_URI, localApkUri.toString());
        if (Build.VERSION.SDK_INT >= 26) {
            ctx.startForegroundService(it);
        } else {
            ctx.startService(it);
        }
    }

    public static void startRemovePlugin(Context ctx) {
        Intent it = new Intent(ctx, PatchService.class);
        it.putExtra(EXTRA_REMOVE_PLUGIN, true);
        if (Build.VERSION.SDK_INT >= 26) {
            ctx.startForegroundService(it);
        } else {
            ctx.startService(it);
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannel();
        boolean removePlugin = intent != null && intent.getBooleanExtra(EXTRA_REMOVE_PLUGIN, false);
        Notification n = buildNotif(removePlugin ? "正在准备卸载插件…" : "正在准备生成补丁包…");
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID, n);
        }
        if (running) return START_NOT_STICKY;
        running = true;

        File customModule = null;
        Uri localUri = null;
        if (intent != null) {
            String mp = intent.getStringExtra(EXTRA_MODULE_PATH);
            if (mp != null && !mp.isEmpty()) customModule = new File(mp);
            String lu = intent.getStringExtra(EXTRA_LOCAL_URI);
            if (lu != null && !lu.isEmpty()) localUri = Uri.parse(lu);
        }

        PatchManager.Callback serviceCb = new PatchManager.Callback() {
            @Override
            public void onLog(String line) {
                updateNotif(line);
                PatchManager.Callback cb = activeCallback.get();
                if (cb != null) cb.onLog(line);
            }

            @Override
            public void onDone(File apk) {
                running = false;
                PatchManager.Callback cb = activeCallback.get();
                if (cb != null) cb.onDone(apk);
                stopSelf();
            }

            @Override
            public void onError(String message) {
                running = false;
                PatchManager.Callback cb = activeCallback.get();
                if (cb != null) cb.onError(message);
                stopSelf();
            }
        };
        if (removePlugin) {
            PatchManager.removePlugin(getApplicationContext(), serviceCb);
        } else {
            PatchManager.build(getApplicationContext(), customModule, localUri, serviceCb);
        }
        return START_NOT_STICKY;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "NGA 插件补丁进度", NotificationManager.IMPORTANCE_LOW);
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotif(String text) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return b.setContentTitle("NGA 转译安装器")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setOngoing(true)
                .build();
    }

    private void updateNotif(String text) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotif(text));
        } catch (Throwable ignored) {
        }
    }
}
