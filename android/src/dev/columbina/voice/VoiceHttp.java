package dev.columbina.voice;

import java.io.IOException;
import android.content.Context;

/**
 * 声伴的 HTTP 通道：使用 Android 平台自带的 HttpURLConnection（与系统浏览器同一套网络栈/TLS/代理/DNS），
 * 避免 OkHttp 3.14 在部分手机系统/网络上的 TLS/连接兼容问题。语音通话的 WebSocket 仍由 OkHttp 负责。
 */
final class VoiceHttp {
    static final String APP_VERSION = "1.0.1";
    static final String USER_AGENT = "VoiceCompanion-Android/" + APP_VERSION;

    static final class Resp {
        final int code;
        final String body;
        Resp(int code, String body) { this.code = code; this.body = body; }
    }

    private VoiceHttp() {}

    static void init(Context ctx) {
        WebBridge.init(ctx);
    }

    static Resp request(String method, String url, String token, String jsonBody, int connectMs, int readMs) throws IOException {
        // 使用系统 WebView（Chromium 网络栈）发请求：它的 TLS 指纹能通过手机所在网络，Conscrypt 会被中间设备 RST
        return WebBridge.request(method, url, token, jsonBody, connectMs, readMs);
    }

    /** GET 自动重试（只在连接/读取异常时重试；HTTP 错误码照常返回）。 */
    static Resp getWithRetry(String url, String token, int connectMs, int readMs, int retries) throws IOException {
        IOException last = null;
        for (int i = 0; i <= retries; i++) {
            try {
                return request("GET", url, token, null, connectMs, readMs);
            } catch (IOException e) {
                last = e;
                if (i < retries) {
                    try { Thread.sleep(450L * (i + 1)); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); throw e; }
                }
            }
        }
        throw last != null ? last : new IOException("network error");
    }
}
