package dev.columbina.voice;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 声伴的 HTTP 通道：使用 Android 平台自带的 HttpURLConnection（与系统浏览器同一套网络栈/TLS/代理/DNS），
 * 避免 OkHttp 3.14 在部分手机系统/网络上的 TLS/连接兼容问题。语音通话的 WebSocket 仍由 OkHttp 负责。
 */
final class VoiceHttp {
    static final String APP_VERSION = "0.7.0";
    static final String USER_AGENT = "VoiceCompanion-Android/" + APP_VERSION;

    static final class Resp {
        final int code;
        final String body;
        Resp(int code, String body) { this.code = code; this.body = body; }
    }

    private VoiceHttp() {}

    static Resp request(String method, String url, String token, String jsonBody, int connectMs, int readMs) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            String scheme = u.getProtocol();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) throw new IOException("unsupported scheme");
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(Math.max(1000, connectMs));
            conn.setReadTimeout(readMs <= 0 ? 0 : Math.max(1000, readMs));
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", USER_AGENT);
            if (token != null && !token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
            if (jsonBody != null) {
                byte[] data = jsonBody.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(data.length);
                OutputStream os = conn.getOutputStream();
                try { os.write(data); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
            }
            int code = conn.getResponseCode();
            InputStream is = null;
            try {
                is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String body = is == null ? "" : readLimited(is, 4 * 1024 * 1024);
                return new Resp(code, body);
            } finally {
                if (is != null) { try { is.close(); } catch (Exception ignored) {} }
            }
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    private static String readLimited(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            if (out.size() + n > limit) {
                out.write(buf, 0, limit - out.size());
                break;
            }
            out.write(buf, 0, n);
        }
        return out.toString("UTF-8");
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
