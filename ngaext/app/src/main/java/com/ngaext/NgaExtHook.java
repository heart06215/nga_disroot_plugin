package com.ngaext;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.webkit.WebView;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.Locale;
import java.util.Map;
import java.util.WeakHashMap;

import de.robv.android.xposed.IXposedHookLoadPackage;
import de.robv.android.xposed.XC_MethodHook;
import de.robv.android.xposed.XposedBridge;
import de.robv.android.xposed.XposedHelpers;
import de.robv.android.xposed.callbacks.XC_LoadPackage;

public class NgaExtHook implements IXposedHookLoadPackage {

    private static final String TAG = "[ngaext] ";
    private static final String TARGET = "gov.pianzong.androidnga";
    private static final String BRIDGE_NAME = "NgaExtBridge";

    private static final Map<WebView, Boolean> INJECTED =
            Collections.synchronizedMap(new WeakHashMap<WebView, Boolean>());

    @Override
    public void handleLoadPackage(XC_LoadPackage.LoadPackageParam lpparam) {
        if (!TARGET.equals(lpparam.packageName)) return;
        XposedBridge.log(TAG + "loaded in " + lpparam.packageName);
        warmup();
        UpdateGuard.install(lpparam.classLoader, lpparam.appInfo);

        hookLoad("loadDataWithBaseURL", String.class, String.class, String.class, String.class, String.class);
        hookLoad("loadUrl", String.class);
        hookLoad("loadUrl", String.class, java.util.Map.class);
        hookLoad("postUrl", String.class, byte[].class);
        hookLoad("loadData", String.class, String.class, String.class);

        try {
            XposedHelpers.findAndHookMethod("android.webkit.WebViewClient", lpparam.classLoader,
                    "onPageStarted", WebView.class, String.class, android.graphics.Bitmap.class,
                    new XC_MethodHook() {
                        @Override
                        protected void beforeHookedMethod(MethodHookParam param) {
                            WebView wv = (WebView) param.args[0];
                            String url = (String) param.args[1];
                            if (isNgaThreadWebView(wv, url)) {
                                ensureInterface(wv);
                            }
                        }
                    });
        } catch (Throwable t) {
            XposedBridge.log(TAG + "hook onPageStarted failed: " + t);
        }

        try {
            XposedHelpers.findAndHookMethod("android.webkit.WebViewClient", lpparam.classLoader,
                    "onPageFinished", WebView.class, String.class, new XC_MethodHook() {
                        @Override
                        protected void afterHookedMethod(MethodHookParam param) {
                            WebView wv = (WebView) param.args[0];
                            String url = (String) param.args[1];
                            if (isNgaThreadWebView(wv, url)) {
                                inject(wv);
                            }
                        }
                    });
        } catch (Throwable t) {
            XposedBridge.log(TAG + "hook onPageFinished failed: " + t);
        }
    }

    private void hookLoad(String method, Class<?>... params) {
        try {
            XposedHelpers.findAndHookMethod(WebView.class, method, merge(params, new XC_MethodHook() {
                @Override
                protected void beforeHookedMethod(MethodHookParam param) {
                    WebView wv = (WebView) param.thisObject;
                    String url = firstStringArg(param.args);
                    if (isNgaThreadWebView(wv, url)) {
                        ensureInterface(wv);
                    }
                }

                @Override
                protected void afterHookedMethod(MethodHookParam param) {
                    WebView wv = (WebView) param.thisObject;
                    String url = firstStringArg(param.args);
                    if (isNgaThreadWebView(wv, url)) {
                        inject(wv);
                    }
                }
            }));
        } catch (Throwable t) {
            XposedBridge.log(TAG + "hook " + method + " failed: " + t);
        }
    }

    private static String firstStringArg(Object[] args) {
        if (args == null || args.length == 0) return null;
        return args[0] instanceof String ? (String) args[0] : null;
    }

    /** 收敛注入范围：不对第三方外链或广告页注入 JS 与原生桥接 */
    private static boolean isNgaThreadWebView(WebView wv, String candidateUrl) {
        if (wv == null) return false;
        String url = candidateUrl;
        if (url == null || url.isEmpty()) {
            try { url = wv.getUrl(); } catch (Throwable ignored) {}
        }
        if (url != null && !url.isEmpty()) {
            String low = url.toLowerCase(Locale.ROOT);
            if (low.startsWith("http://") || low.startsWith("https://")) {
                try {
                    String host = new URL(low).getHost();
                    if (host == null) return false;
                    boolean ngaHost = host.equals("nga.cn") || host.endsWith(".nga.cn")
                            || host.equals("178.com") || host.endsWith(".178.com")
                            || host.equals("ngabbs.com") || host.endsWith(".ngabbs.com")
                            || host.equals("ngacn.cc") || host.endsWith(".ngacn.cc");
                    if (!ngaHost) return false;
                } catch (Throwable t) {
                    return false;
                }
            }
        }
        Activity act = unwrapActivity(wv.getContext());
        if (act != null) {
            String name = act.getClass().getName().toLowerCase(Locale.ROOT);
            if (name.contains("ad") || name.contains("splash") || name.contains("oauth") || name.contains("login")) {
                return false;
            }
        }
        return true;
    }

    private static Activity unwrapActivity(Context ctx) {
        while (ctx instanceof ContextWrapper) {
            if (ctx instanceof Activity) return (Activity) ctx;
            ctx = ((ContextWrapper) ctx).getBaseContext();
        }
        return null;
    }

    private static void ensureInterface(WebView webView) {
        if (webView == null) return;
        synchronized (INJECTED) {
            if (INJECTED.containsKey(webView)) return;
            try {
                webView.addJavascriptInterface(new Bridge(webView), BRIDGE_NAME);
                INJECTED.put(webView, Boolean.TRUE);
            } catch (Throwable t) {
                XposedBridge.log(TAG + "add bridge failed: " + t);
            }
        }
    }

    private static Object[] merge(Class<?>[] params, XC_MethodHook hook) {
        Object[] out = new Object[params.length + 1];
        System.arraycopy(params, 0, out, 0, params.length);
        out[params.length] = hook;
        return out;
    }

    private static volatile boolean warmed = false;

    private void warmup() {
        if (warmed) return;
        warmed = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                String[] sites = {"https://bin.disroot.org/", "https://paste.to/"};
                for (String site : sites) {
                    HttpURLConnection c = null;
                    try {
                        c = (HttpURLConnection) new URL(site).openConnection();
                        c.setRequestMethod("HEAD");
                        c.setConnectTimeout(8000);
                        c.setReadTimeout(8000);
                        c.setRequestProperty("Connection", "keep-alive");
                        c.getResponseCode();
                        try {
                            InputStream in = c.getInputStream();
                            if (in != null) in.close();
                        } catch (Throwable ignored) {
                        }
                    } catch (Throwable t) {
                        XposedBridge.log(TAG + "warmup failed (" + site + "): " + t);
                    } finally {
                        if (c != null) c.disconnect();
                    }
                }
                XposedBridge.log(TAG + "warmup ok");
            }
        }, "ngaext-warmup").start();
    }

    private void inject(final WebView webView) {
        if (webView == null) return;
        ensureInterface(webView);
        final String prelude = versionPrelude();
        webView.post(new Runnable() {
            @Override
            public void run() {
                try {
                    ensureInterface(webView);
                    webView.evaluateJavascript(prelude + JsSource.SOURCE, null);
                } catch (Throwable t) {
                    XposedBridge.log(TAG + "inject failed: " + t);
                }
            }
        });
        webView.postDelayed(new Runnable() {
            @Override
            public void run() {
                try {
                    if (isNgaThreadWebView(webView, null)) {
                        webView.evaluateJavascript(prelude + JsSource.SOURCE, null);
                    }
                } catch (Throwable ignored) {
                }
            }
        }, 1500);
    }

    private static String versionPrelude() {
        int targetCode = 90969;
        String targetName = "9.9.69";
        int code = 0;
        String name = "";
        try {
            Object app = XposedHelpers.callStaticMethod(
                    XposedHelpers.findClass("android.app.AndroidAppHelper", NgaExtHook.class.getClassLoader()),
                    "currentApplication");
            if (app != null) {
                android.content.pm.PackageInfo pi = ((Context) app).getPackageManager()
                        .getPackageInfo(TARGET, 0);
                code = pi.versionCode;
                name = pi.versionName == null ? "" : pi.versionName;
            }
        } catch (Throwable ignored) {
        }
        boolean ok = (code == targetCode) || (code == 0) || (code >= 90900 && code <= 90999);
        return "window.NGAEXT_VER={code:" + code + ",name:" + JSONObject.quote(name)
                + ",targetCode:" + targetCode + ",targetName:" + JSONObject.quote(targetName)
                + ",ok:" + ok + "};";
    }
}
