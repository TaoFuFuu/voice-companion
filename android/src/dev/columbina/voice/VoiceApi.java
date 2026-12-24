package dev.columbina.voice;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.net.URI;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.Response;

/** 新页面共用的配对/HTTP 小工具。 */
final class VoiceApi {
    private static final Pattern SSLIP = Pattern.compile("^(\\d{1,3})-(\\d{1,3})-(\\d{1,3})-(\\d{1,3})\\.sslip\\.io$");

    /**
     * 部分手机系统 DNS 对 sslip.io 解析异常会让 App 请求连接错误目标而 Connection reset；
     * 形如 120-24-60-22.sslip.io 的域名直接使用域名里编码的 IP，URL 仍保留原域名，
     * TLS SNI 与证书校验仍按原域名进行，不降低 HTTPS 安全性。
     */
    static okhttp3.Dns pinnedDns() {
        return new okhttp3.Dns() {
            @Override public List<InetAddress> lookup(String hostname) throws UnknownHostException {
                if (hostname != null) {
                    Matcher m = SSLIP.matcher(hostname.toLowerCase(Locale.US));
                    if (m.matches()) {
                        try {
                            byte[] ip = new byte[4];
                            for (int i = 0; i < 4; i++) {
                                int v = Integer.parseInt(m.group(i + 1));
                                if (v < 0 || v > 255) throw new NumberFormatException("bad ip");
                                ip[i] = (byte) v;
                            }
                            return Collections.singletonList(InetAddress.getByAddress(hostname, ip));
                        } catch (Exception ignored) {}
                    }
                }
                return okhttp3.Dns.SYSTEM.lookup(hostname);
            }
        };
    }

    private VoiceApi() {}

    static String savedLink(Context c) {
        SharedPreferences sp = AppProfile.prefs(c);
        return sp.getString(AppProfile.KEY_LINK, "");
    }

    static String[] baseAndToken(Context c) {
        return baseAndTokenFromLink(savedLink(c));
    }

    static String[] baseAndTokenFromLink(String raw) {
        String[] parsed = MainActivity.parsePairing(raw);
        if (parsed == null) return null;
        try {
            URI u = new URI(parsed[0]);
            String scheme = "wss".equalsIgnoreCase(u.getScheme()) ? "https" : "http";
            String authority = u.getRawAuthority();
            if (authority == null || authority.isEmpty()) return null;
            return new String[]{scheme + "://" + authority, parsed[1]};
        } catch (Exception e) {
            return null;
        }
    }

    static void saveLink(Context c, String raw) {
        if (raw == null) return;
        AppProfile.prefs(c).edit().putString(AppProfile.KEY_LINK, raw.trim()).apply();
    }

    static String messageOf(Throwable e) {
        String m = e == null ? "" : String.valueOf(e.getMessage());
        return m.isEmpty() ? (e == null ? "未知错误" : e.getClass().getSimpleName()) : m;
    }

    static String apiErrorText(String body, int code) {
        try {
            JSONObject j = new JSONObject(body == null ? "" : body);
            String e = j.optString("error", "");
            if (!e.isEmpty()) return e;
            String msg = j.optString("message", "");
            if (!msg.isEmpty()) return msg;
        } catch (Exception ignored) {}
        return "HTTP " + code;
    }

    static String readBody(Response response) {
        try { return response.body() == null ? "" : response.body().string(); } catch (Exception e) { return ""; }
    }
}
