package com.ngaext;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.webkit.WebView;

import org.json.JSONObject;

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
    private static final Map<WebView, PageState> PAGE_STATES =
            Collections.synchronizedMap(new WeakHashMap<WebView, PageState>());

    private static final class PageState {
        int generation;
        boolean injected;
        boolean destroyed;
        Runnable pending;
    }

    @Override
    public void handleLoadPackage(XC_LoadPackage.LoadPackageParam lpparam) {
        if (!TARGET.equals(lpparam.packageName)) return;
        XposedBridge.log(TAG + "loaded in " + lpparam.packageName);
        UpdateGuard.install(lpparam.classLoader, lpparam.appInfo);

        hookLoad("loadDataWithBaseURL", String.class, String.class, String.class, String.class, String.class);
        hookLoad("loadUrl", String.class);
        hookLoad("loadUrl", String.class, java.util.Map.class);
        hookLoad("postUrl", String.class, byte[].class);
        hookLoad("loadData", String.class, String.class, String.class);

        try {
            XposedHelpers.findAndHookMethod(WebView.class, "destroy", new XC_MethodHook() {
                @Override
                protected void beforeHookedMethod(MethodHookParam param) {
                    WebView wv = (WebView) param.thisObject;
                    if (wv == null) return;
                    PageState st = PAGE_STATES.get(wv);
                    if (st != null) {
                        synchronized (st) {
                            st.destroyed = true;
                            if (st.pending != null) {
                                try { wv.removeCallbacks(st.pending); } catch (Throwable ignored) {}
                                st.pending = null;
                            }
                        }
                    }
                    INJECTED.remove(wv);
                }
            });
        } catch (Throwable t) {
            XposedBridge.log(TAG + "hook destroy failed: " + t);
        }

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
                                resetPage(wv);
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
                                injectOnFinished(wv);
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
                        // 不再立即重复 eval 整份 JS；只挂一个延迟兜底，onPageFinished 会取消并做唯一一次注入
                        scheduleFallback(wv, 1800);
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

    private static PageState stateOf(WebView wv) {
        synchronized (PAGE_STATES) {
            PageState st = PAGE_STATES.get(wv);
            if (st == null) {
                st = new PageState();
                PAGE_STATES.put(wv, st);
            }
            return st;
        }
    }

    private static boolean isDestroyedSafe(WebView wv) {
        if (wv == null) return true;
        PageState st = PAGE_STATES.get(wv);
        if (st == null) return false;
        synchronized (st) {
            return st.destroyed;
        }
    }

    private static void resetPage(final WebView wv) {
        if (wv == null || isDestroyedSafe(wv)) return;
        final PageState st = stateOf(wv);
        final int gen;
        synchronized (st) {
            if (st.pending != null) {
                try { wv.removeCallbacks(st.pending); } catch (Throwable ignored) {}
                st.pending = null;
            }
            st.generation++;
            st.injected = false;
            gen = st.generation;
        }
        scheduleFallback(wv, gen, 1800);
    }

    private static void scheduleFallback(final WebView wv, long delay) {
        if (wv == null || isDestroyedSafe(wv)) return;
        final PageState st = stateOf(wv);
        final int gen;
        synchronized (st) {
            gen = st.generation;
        }
        scheduleFallback(wv, gen, delay);
    }

    private static void scheduleFallback(final WebView wv, final int gen, long delay) {
        if (wv == null || isDestroyedSafe(wv)) return;
        final PageState st = stateOf(wv);
        synchronized (st) {
            if (st.injected || st.generation != gen) return;
            if (st.pending != null) {
                try { wv.removeCallbacks(st.pending); } catch (Throwable ignored) {}
            }
            st.pending = new Runnable() {
                @Override
                public void run() {
                    synchronized (st) {
                        st.pending = null;
                        if (st.generation != gen || st.injected) return;
                    }
                    claimAndInject(wv, st, gen);
                }
            };
            try {
                wv.postDelayed(st.pending, delay);
            } catch (Throwable ignored) {
                st.pending = null;
            }
        }
    }

    private static void injectOnFinished(final WebView wv) {
        if (wv == null || isDestroyedSafe(wv)) return;
        ensureInterface(wv);
        final PageState st = stateOf(wv);
        final int gen;
        synchronized (st) {
            if (st.injected) return;
            if (st.pending != null) {
                try { wv.removeCallbacks(st.pending); } catch (Throwable ignored) {}
                st.pending = null;
            }
            gen = st.generation;
        }
        claimAndInject(wv, st, gen);
    }

    private static void claimAndInject(final WebView wv, final PageState st, final int gen) {
        if (wv == null || isDestroyedSafe(wv)) return;
        ensureInterface(wv);
        synchronized (st) {
            if (st.generation != gen || st.injected) return;
            st.injected = true;
            st.pending = null;
        }
        final String prelude = versionPrelude();
        wv.post(new Runnable() {
            @Override
            public void run() {
                if (isDestroyedSafe(wv)) return;
                try {
                    wv.evaluateJavascript(prelude + JsSource.SOURCE, null);
                } catch (Throwable t) {
                    XposedBridge.log(TAG + "inject failed: " + t);
                }
            }
        });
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
