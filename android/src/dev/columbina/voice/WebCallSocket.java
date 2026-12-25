package dev.columbina.voice;

import android.annotation.SuppressLint;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.net.URI;

/**
 * 通话 WebSocket 通道：在隐藏的系统 WebView（Chromium 网络栈）里用 JS WebSocket 建连，
 * 绕过对 Android Conscrypt TLS 握手注入 RST 的网络设备。文本 JSON 直接互通，
 * 麦克风 PCM 二进制帧转 Base64 后交给 JS 发 ArrayBuffer。
 */
final class WebCallSocket {
    interface Listener {
        void onOpen();
        void onText(String text);
        void onClosed(String reason);
        void onError(String reason);
    }

    private static final String DEFINE_JS =
            "(function(){\n" +
            "window.__vcWs = null;\n" +
            "window.__vcWsConnect = function(url) {\n" +
            "  try {\n" +
            "    if (window.__vcWs) { var old = window.__vcWs; window.__vcWs = null; try { old.onclose = null; old.onerror = null; old.onmessage = null; old.close(); } catch(e) {} }\n" +
            "    var ws = new WebSocket(url); ws.binaryType = 'arraybuffer'; window.__vcWs = ws;\n" +
            "    ws.onopen = function() { if (window.__vcWs === ws) VCNative.onOpen(); };\n" +
            "    ws.onmessage = function(ev) {\n" +
            "      if (window.__vcWs !== ws) return;\n" +
            "      if (typeof ev.data === 'string') { VCNative.onText(ev.data); return; }\n" +
            "      try {\n" +
            "        var bytes = new Uint8Array(ev.data); var s = '';\n" +
            "        for (var i = 0; i < bytes.length; i += 4096) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));\n" +
            "        VCNative.onBinary(btoa(s));\n" +
            "      } catch(e) {}\n" +
            "    };\n" +
            "    ws.onclose = function(ev) { if (window.__vcWs === ws) { window.__vcWs = null; VCNative.onClosed(ev.code || 0, ev.reason || ''); } };\n" +
            "    ws.onerror = function() { if (window.__vcWs === ws) VCNative.onError('WebSocket error'); };\n" +
            "  } catch(e) { VCNative.onError(String((e && e.message) || e)); }\n" +
            "};\n" +
            "window.__vcWsSendText = function(s) { if (window.__vcWs && window.__vcWs.readyState === 1) window.__vcWs.send(s); };\n" +
            "window.__vcWsSendB64 = function(b64) {\n" +
            "  if (!window.__vcWs || window.__vcWs.readyState !== 1) return;\n" +
            "  var bin = atob(b64); var bytes = new Uint8Array(bin.length);\n" +
            "  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);\n" +
            "  window.__vcWs.send(bytes.buffer);\n" +
            "};\n" +
            "window.__vcWsClose = function() { if (window.__vcWs) { try { window.__vcWs.close(); } catch(e) {} } };\n" +
            "})();";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Context appContext;
    private WebView webView;
    private String pageRoot = "";
    private boolean pageReady = false;
    private int generation = 0;
    private Listener listener;
    private boolean destroyed = false;

    WebCallSocket(Context context) {
        this.appContext = context.getApplicationContext();
    }

    private final class Native {
        @JavascriptInterface
        public void onOpen() {
            main.post(new Runnable() { @Override public void run() {
                if (destroyed) return;
                Listener l = listener;
                if (l != null) l.onOpen();
            }});
        }

        @JavascriptInterface
        public void onText(final String text) {
            main.post(new Runnable() { @Override public void run() {
                if (destroyed) return;
                Listener l = listener;
                if (l != null) l.onText(text == null ? "" : text);
            }});
        }

        @JavascriptInterface
        public void onClosed(final int code, final String reason) {
            main.post(new Runnable() { @Override public void run() {
                if (destroyed) return;
                Listener l = listener;
                if (l != null) l.onClosed(reason == null ? "" : reason);
            }});
        }

        @JavascriptInterface
        public void onError(final String reason) {
            main.post(new Runnable() { @Override public void run() {
                if (destroyed) return;
                Listener l = listener;
                if (l != null) l.onError(reason == null ? "" : reason);
            }});
        }

        @JavascriptInterface
        public void onBinary(String b64) { /* 服务端只发 JSON 文本 */ }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    void connect(final String wsUrl, Listener l) {
        if (destroyed) return;
        final int gen = ++generation;
        listener = l;
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post(new Runnable() { @Override public void run() { connect(wsUrl, listener); } }); return; }
        String root;
        try {
            URI u = new URI(wsUrl);
            String scheme = "wss".equalsIgnoreCase(u.getScheme()) ? "https" : "http";
            String authority = u.getRawAuthority();
            if (authority == null) throw new Exception("bad ws url");
            root = scheme + "://" + authority + "/";
        } catch (Exception e) {
            if (l != null) l.onError("连接地址无效");
            return;
        }
        final String fRoot = root;
        final String fWsUrl = wsUrl;
        if (webView != null && fRoot.equals(pageRoot) && pageReady) {
            webView.evaluateJavascript("window.__vcWsConnect(" + JSONObject.quote(fWsUrl) + ");", null);
            return;
        }
        pageRoot = fRoot;
        pageReady = false;
        if (webView == null) {
            webView = new WebView(appContext);
            webView.getSettings().setJavaScriptEnabled(true);
            webView.getSettings().setDomStorageEnabled(false);
            webView.getSettings().setAllowFileAccess(false);
            webView.getSettings().setAllowContentAccess(false);
            webView.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
            webView.setVisibility(android.view.View.GONE);
            webView.addJavascriptInterface(new Native(), "VCNative");
            webView.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(final WebView view, String url) {
                    if (view != webView) return;
                    pageReady = true;
                    view.evaluateJavascript(DEFINE_JS, null);
                    view.evaluateJavascript("window.__vcWsConnect(" + JSONObject.quote(fWsUrl) + ");", null);
                }
            });
        } else {
            webView.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(final WebView view, String url) {
                    if (view != webView) return;
                    pageReady = true;
                    view.evaluateJavascript(DEFINE_JS, null);
                    view.evaluateJavascript("window.__vcWsConnect(" + JSONObject.quote(fWsUrl) + ");", null);
                }
            });
        }
        webView.loadUrl(fRoot + "api/health");
    }

    void sendText(final String text) {
        main.post(new Runnable() { @Override public void run() {
            if (destroyed || webView == null || !pageReady) return;
            try { webView.evaluateJavascript("window.__vcWsSendText(" + JSONObject.quote(text) + ");", null); } catch (Exception ignored) {}
        }});
    }

    void sendBinary(byte[] data, int len) {
        if (data == null || len <= 0) return;
        final String b64 = Base64.encodeToString(data, 0, len, Base64.NO_WRAP);
        main.post(new Runnable() { @Override public void run() {
            if (destroyed || webView == null || !pageReady) return;
            try { webView.evaluateJavascript("window.__vcWsSendB64(" + JSONObject.quote(b64) + ");", null); } catch (Exception ignored) {}
        }});
    }

    void close() {
        main.post(new Runnable() { @Override public void run() {
            if (webView == null) return;
            try { webView.evaluateJavascript("window.__vcWsClose();", null); } catch (Exception ignored) {}
        }});
    }

    void destroy() {
        main.post(new Runnable() { @Override public void run() {
            destroyed = true;
            generation++;
            listener = null;
            if (webView != null) {
                try { webView.stopLoading(); webView.destroy(); } catch (Exception ignored) {}
                webView = null;
                pageReady = false;
                pageRoot = "";
            }
        }});
    }
}
