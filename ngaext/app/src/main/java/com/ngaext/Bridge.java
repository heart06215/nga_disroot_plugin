package com.ngaext;

import android.content.Context;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import de.robv.android.xposed.XposedHelpers;

/** JS 与原生之间的桥：JS 发起解析，原生解密后回调 JS（非阻塞并发去重 + WeakReference）。 */
public class Bridge {

    private static final String TAG = "ngaext";
    private static final int CACHE_MAX = 128;
    private static final int TEXT_CAP = 300000;

    private static final Map<String, String> MEM_CACHE = Collections.synchronizedMap(
            new LinkedHashMap<String, String>(32, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                    return size() > CACHE_MAX;
                }
            });

    private static final java.util.concurrent.ThreadPoolExecutor POOL =
            new java.util.concurrent.ThreadPoolExecutor(
                    3, 3, 30L, java.util.concurrent.TimeUnit.SECONDS,
                    new java.util.concurrent.LinkedBlockingQueue<Runnable>(128),
                    new java.util.concurrent.ThreadFactory() {
                        @Override
                        public Thread newThread(Runnable r) {
                            Thread t = new Thread(r, "ngaext-resolve");
                            t.setDaemon(true);
                            try {
                                android.os.Process.setThreadPriority(
                                        android.os.Process.THREAD_PRIORITY_BACKGROUND);
                            } catch (Throwable ignored) {
                            }
                            return t;
                        }
                    },
                    new java.util.concurrent.ThreadPoolExecutor.AbortPolicy());

    private static final class PendingCallback {
        final Bridge bridge;
        final String cbId;

        PendingCallback(Bridge bridge, String cbId) {
            this.bridge = bridge;
            this.cbId = cbId;
        }
    }

    /** 相同 URL + 密码候选的并发请求合并（非阻塞：只占 1 个工作线程，其余挂载到回调列表） */
    private static final ConcurrentHashMap<String, List<PendingCallback>> INFLIGHT =
            new ConcurrentHashMap<>();

    private final WeakReference<WebView> webViewRef;

    Bridge(WebView webView) {
        this.webViewRef = new WeakReference<>(webView);
    }

    private static Context appContext() {
        try {
            return (Context) XposedHelpers.callStaticMethod(
                    XposedHelpers.findClass("android.app.AndroidAppHelper", Bridge.class.getClassLoader()),
                    "currentApplication");
        } catch (Throwable t) {
            return null;
        }
    }

    @JavascriptInterface
    public void request(final String cbId, final String url, final String passwordsJson) {
        request(cbId, url, passwordsJson, "[]");
    }

    @JavascriptInterface
    public void request(final String cbId, final String url, final String passwordsJson, final String extraHostsJson) {
        final String[] pws = parseArray(passwordsJson, new String[]{""});
        final String[] extraHosts = parseArray(extraHostsJson, new String[0]);
        final String key = url + "\n" + java.util.Arrays.toString(pws) + "\n" + java.util.Arrays.toString(extraHosts);

        String memHit = MEM_CACHE.get(url);
        if (memHit != null) {
            dispatch(cbId, memHit);
            return;
        }

        final PendingCallback selfCb = new PendingCallback(this, cbId);
        List<PendingCallback> waiters = INFLIGHT.get(key);
        if (waiters != null) {
            synchronized (waiters) {
                if (INFLIGHT.get(key) == waiters) {
                    waiters.add(selfCb);
                    return;
                }
            }
        }

        final List<PendingCallback> newWaiters = new ArrayList<>();
        newWaiters.add(selfCb);
        List<PendingCallback> existing = INFLIGHT.putIfAbsent(key, newWaiters);
        if (existing != null) {
            synchronized (existing) {
                if (INFLIGHT.get(key) == existing) {
                    existing.add(selfCb);
                    return;
                }
            }
        }

        try {
            POOL.execute(new Runnable() {
                @Override
                public void run() {
                    long start = System.currentTimeMillis();
                    String payload = null;
                    String source = "network";
                    try {
                        payload = MEM_CACHE.get(url);
                        if (payload != null) {
                            source = "memory";
                        } else {
                            Context ctx = appContext();
                            payload = DiskCache.get(ctx, url);
                            if (payload != null) {
                                source = "disk";
                                MEM_CACHE.put(url, payload);
                            } else {
                                payload = resolveAndBuild(url, pws, extraHosts, ctx);
                            }
                        }
                    } catch (Throwable t) {
                        payload = errorPayload(t);
                    } finally {
                        List<PendingCallback> list = INFLIGHT.remove(key);
                        if (list != null) {
                            List<PendingCallback> snapshot;
                            synchronized (list) {
                                snapshot = new ArrayList<>(list);
                            }
                            Log.i(TAG, "resolve " + source + " x" + snapshot.size()
                                    + " " + (System.currentTimeMillis() - start) + "ms");
                            for (PendingCallback pc : snapshot) {
                                pc.bridge.dispatch(pc.cbId, payload);
                            }
                        }
                    }
                }
            });
        } catch (Throwable rejected) {
            List<PendingCallback> list = INFLIGHT.remove(key);
            Log.w(TAG, "queue full, skip " + url, rejected);
            String err = "{\"ok\":false,\"error\":\"解析队列已满，请稍后重试\"}";
            if (list != null) {
                synchronized (list) {
                    for (PendingCallback pc : list) pc.bridge.dispatch(pc.cbId, err);
                }
            } else {
                dispatch(cbId, err);
            }
        }
    }

    private static String errorPayload(Throwable t) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            String msg = t.getMessage();
            o.put("error", msg == null ? t.getClass().getSimpleName() : msg);
            return o.toString();
        } catch (Throwable ignored) {
            return "{\"ok\":false,\"error\":\"unknown\"}";
        }
    }

    static void clearMemory() {
        MEM_CACHE.clear();
    }

    /** 设置面板里的“清理解密缓存” */
    @JavascriptInterface
    public void clearCache() {
        clearMemory();
        DiskCache.clear(appContext());
    }

    /** 设置面板显示缓存占用 */
    @JavascriptInterface
    public String cacheStats() {
        try {
            long[] d = DiskCache.stats(appContext());
            JSONObject o = new JSONObject();
            o.put("files", d[0]);
            o.put("bytes", d[1]);
            o.put("mem", MEM_CACHE.size());
            return o.toString();
        } catch (Throwable t) {
            return "{\"files\":0,\"bytes\":0,\"mem\":0}";
        }
    }

    private static String[] parseArray(String raw, String[] fallback) {
        if (raw == null || raw.length() == 0) return fallback;
        String s = raw.trim();
        if (s.startsWith("[")) {
            try {
                JSONArray arr = new JSONArray(s);
                String[] out = new String[arr.length()];
                for (int i = 0; i < arr.length(); i++) out[i] = arr.optString(i, "");
                return out;
            } catch (Throwable ignored) {
            }
        }
        return new String[]{s};
    }

    private String resolveAndBuild(String url, String[] passwords, String[] extraHosts, Context ctx) {
        try {
            PbCrypto.DecryptResult res = PbClient.resolveMulti(url, passwords, extraHosts);
            String text = res.text == null ? "" : res.text;
            if (text.length() > TEXT_CAP) text = text.substring(0, TEXT_CAP) + "\n\n…（内容过长，已截断）";
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("text", text);
            o.put("chars", text.length());
            o.put("domain", PbClient.domainOf(url));
            o.put("format", res.format);
            if (PbClient.isHenrNoteUrl(url)) {
                o.put("kind", "henr");
                if (res.matchedPassword.isEmpty()) o.put("plain", true);
            } else if (PbClient.plainPasteRawUrl(url) != null) {
                o.put("plain", true);
            }
            if (!res.attachment.isEmpty()) {
                o.put("attachment", res.attachment);
                o.put("attachmentName", res.attachmentName);
            }
            if (!res.matchedPassword.isEmpty()) {
                o.put("matchedPassword", res.matchedPassword);
            }
            String payload = o.toString();
            MEM_CACHE.put(url, payload);
            DiskCache.put(ctx, url, payload);
            return payload;
        } catch (Throwable t) {
            return errorPayload(t);
        }
    }

    private void dispatch(final String cbId, final String payload) {
        final WebView wv = webViewRef.get();
        if (wv == null) return;
        final String js = "window.__ngaext&&window.__ngaext.onResult("
                + JSONObject.quote(cbId) + "," + JSONObject.quote(payload) + ");";
        wv.post(new Runnable() {
            @Override
            public void run() {
                WebView target = webViewRef.get();
                if (target == null) return;
                try {
                    target.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                }
            }
        });
    }
}
