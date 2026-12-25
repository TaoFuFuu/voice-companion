package dev.columbina.voice;

import android.annotation.SuppressLint;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 通过系统 WebView（Chromium 网络栈，和手机浏览器一致的 TLS 指纹）发 HTTP 请求。
 * 部分网络会对 Android 默认 Conscrypt TLS 握手注入 RST；Chromium 栈可以通过。
 * 调用方必须在后台线程；本类内部把 WebView 操作切回主线程并等待 JS fetch 结果。
 */
final class WebBridge {
    private static final String DEFINE_JS =
            "(function(){\n" +
            "window.__vcChunks = {};\n" +
            "window.__vc = {\n" +
            "  append: function(id, chunk) { if (!window.__vcChunks[id]) window.__vcChunks[id] = []; window.__vcChunks[id].push(chunk); },\n" +
            "  call: function(id, method, path, token, body, chunked) {\n" +
            "    var opts = { method: method, headers: { 'Accept': 'application/json' } };\n" +
            "    if (token) opts.headers['Authorization'] = 'Bearer ' + token;\n" +
            "    if (chunked) body = (window.__vcChunks[id] || []).join('');\n" +
            "    if (body !== null && body !== undefined) { opts.headers['Content-Type'] = 'application/json; charset=utf-8'; opts.body = body; }\n" +
            "    fetch(path, opts).then(function(r) {\n" +
            "      return r.text().then(function(t) { VCNative.onResponse(id, r.status + '\\n' + t); });\n" +
            "    }).catch(function(e) { VCNative.onError(id, String((e && e.message) || e)); });\n" +
            "  }\n" +
            "};\n" +
            "})();";

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Object LOCK = new Object();
    private static Context appContext;
    private static WebView webView;
    private static boolean ready = false;
    private static String pageRoot = "";
    private static final AtomicLong REQ_IDS = new AtomicLong(1);
    private static final Map<String, Pending> PENDING = new ConcurrentHashMap<String, Pending>();

    private static final class Pending {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile VoiceHttp.Resp resp;
        volatile String error;
    }

    private WebBridge() {}

    static void init(Context context) {
        if (context != null) appContext = context.getApplicationContext();
    }

    static final class JsBridge {
        @JavascriptInterface
        public void onResponse(String id, String data) {
            Pending p = PENDING.remove(id);
            if (p == null) return;
            try {
                int nl = data == null ? -1 : data.indexOf('\n');
                int code = nl < 0 ? 0 : Integer.parseInt(data.substring(0, nl));
                String body = nl < 0 ? (data == null ? "" : data) : data.substring(nl + 1);
                p.resp = new VoiceHttp.Resp(code, body);
            } catch (Throwable e) {
                p.error = "响应解析失败：" + e.getMessage();
            }
            p.latch.countDown();
        }

        @JavascriptInterface
        public void onError(String id, String message) {
            Pending p = PENDING.remove(id);
            if (p == null) return;
            p.error = "Connection reset".equals(message) ? "Connection reset" : (message == null || message.isEmpty() ? "网络请求失败" : message);
            p.latch.countDown();
        }
    }

    static VoiceHttp.Resp request(String method, String url, String token, String jsonBody, int connectMs, int readMs) throws IOException {
        if (Looper.myLooper() == Looper.getMainLooper()) throw new IOException("WebBridge 不能在主线程调用");
        if (appContext == null) throw new IOException("WebBridge 未初始化");
        URI uri;
        String root;
        String path;
        try {
            uri = new URI(url);
            String scheme = uri.getScheme();
            String authority = uri.getRawAuthority();
            if (scheme == null || authority == null) throw new Exception("bad url");
            root = scheme + "://" + authority + "/";
            path = uri.getRawPath();
            if (path == null || path.isEmpty()) path = "/";
            if (uri.getRawQuery() != null) path += "?" + uri.getRawQuery();
        } catch (Exception e) {
            throw new IOException("配对地址无效");
        }
        final String id = "r" + REQ_IDS.getAndIncrement();
        final Pending pend = new Pending();
        PENDING.put(id, pend);
        final String fRoot = root, fPath = path, fMethod = method, fToken = token == null ? "" : token;
        final String fBody = jsonBody;
        final boolean chunked = fBody != null && fBody.length() > 200000;
        final int timeoutMs = readMs <= 0 ? 180000 : Math.max(15000, connectMs + readMs + 5000);
        MAIN.post(new Runnable() {
            @Override public void run() {
                try {
                    ensurePage(fRoot);
                    dispatchWhenReady(fRoot, id, fMethod, fPath, fToken, fBody, chunked);
                } catch (Throwable e) {
                    fail(id, e.getClass().getSimpleName() + " " + String.valueOf(e.getMessage()));
                }
            }
        });
        try {
            if (!pend.latch.await(timeoutMs, TimeUnit.MILLISECONDS)) {
                PENDING.remove(id);
                throw new IOException("timeout");
            }
        } catch (InterruptedException e) {
            PENDING.remove(id);
            Thread.currentThread().interrupt();
            throw new IOException("interrupted");
        }
        if (pend.error != null) throw new IOException(pend.error);
        if (pend.resp == null) throw new IOException("empty response");
        return pend.resp;
    }

    private static void fail(String id, String msg) {
        Pending p = PENDING.remove(id);
        if (p != null) { p.error = msg; p.latch.countDown(); }
    }

    private static void dispatchWhenReady(final String root, final String id, final String method, final String path,
                                          final String token, final String body, final boolean chunked) {
        MAIN.post(new Runnable() {
            @Override public void run() {
                if (!PENDING.containsKey(id)) return;
                try {
                    if (webView == null || !root.equals(pageRoot) || !ready) {
                        ensurePage(root);
                        MAIN.postDelayed(this, 40);
                        return;
                    }
                    if (chunked) {
                        int step = 262144;
                        for (int i = 0; i < body.length(); i += step) {
                            String chunk = body.substring(i, Math.min(body.length(), i + step));
                            webView.evaluateJavascript("window.__vc.append(" + JSONObject.quote(id) + "," + JSONObject.quote(chunk) + ");", null);
                        }
                        webView.evaluateJavascript("window.__vc.call(" + JSONObject.quote(id) + "," + JSONObject.quote(method) + "," + JSONObject.quote(path) + "," + JSONObject.quote(token) + ",null,true);", null);
                    } else {
                        String bodyJs = body == null ? "null" : JSONObject.quote(body);
                        webView.evaluateJavascript("window.__vc.call(" + JSONObject.quote(id) + "," + JSONObject.quote(method) + "," + JSONObject.quote(path) + "," + JSONObject.quote(token) + "," + bodyJs + ",false);", null);
                    }
                } catch (Throwable e) {
                    fail(id, e.getClass().getSimpleName() + " " + String.valueOf(e.getMessage()));
                }
            }
        });
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private static void ensurePage(String root) {
        if (webView != null && root.equals(pageRoot)) return;
        pageRoot = root;
        ready = false;
        if (webView == null) {
            webView = new WebView(appContext);
            webView.getSettings().setJavaScriptEnabled(true);
            webView.getSettings().setDomStorageEnabled(false);
            webView.getSettings().setAllowFileAccess(false);
            webView.getSettings().setAllowContentAccess(false);
            webView.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
            webView.setBackgroundColor(0x00000000);
            webView.setVisibility(android.view.View.GONE);
            webView.addJavascriptInterface(new JsBridge(), "VCNative");
            webView.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView view, String url) {
                    if (view == webView) {
                        view.evaluateJavascript(DEFINE_JS, null);
                        ready = true;
                    }
                }
            });
        }
        // 打开站内公开健康页，取得 https://host 的真实页面源；之后在同一页面里 fetch 同源 API
        webView.loadUrl(root + "api/health");
    }

    static void destroy() {
        synchronized (LOCK) {
            if (webView != null) {
                try { webView.stopLoading(); webView.destroy(); } catch (Exception ignored) {}
                webView = null;
                ready = false;
            }
        }
    }
}
