package dev.columbina.voice;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.ProxyInfo;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/** 网络诊断：查看当前网络、DNS、TCP、TLS、HTTPS 哪一步失败。 */
final class NetDiag {
    private NetDiag() {}

    static String run(Context ctx, String baseUrl, String token) {
        StringBuilder sb = new StringBuilder();
        sb.append("版本：v").append(VoiceHttp.APP_VERSION).append('\n');
        sb.append("目标：").append(baseUrl == null ? "未配对" : baseUrl).append('\n');
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm == null ? null : cm.getActiveNetwork();
            NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
            sb.append("活动网络：").append(n == null ? "无" : "有");
            if (caps != null) {
                sb.append("（");
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) sb.append("WIFI ");
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) sb.append("CELLULAR ");
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) sb.append("VPN ");
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) sb.append("ETHERNET ");
                sb.append("INTERNET=").append(caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET));
                sb.append(" VALIDATED=").append(caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)).append("）");
            }
            sb.append('\n');
            LinkProperties lp = n == null ? null : cm.getLinkProperties(n);
            if (lp != null) {
                sb.append("DNS：").append(lp.getDnsServers()).append('\n');
                ProxyInfo pi = lp.getHttpProxy();
                sb.append("系统代理：").append(pi == null ? "无" : pi.toString()).append('\n');
            }
        } catch (Throwable e) {
            sb.append("网络状态读取失败：").append(e.getClass().getSimpleName()).append(' ').append(String.valueOf(e.getMessage())).append('\n');
        }
        if (baseUrl == null || baseUrl.isEmpty()) return sb.toString().trim();
        String host = null;
        try { host = new URI(baseUrl).getHost(); } catch (Exception ignored) {}
        if (host == null || host.isEmpty()) { sb.append("地址解析失败\n"); return sb.toString().trim(); }
        sb.append("Host：").append(host).append('\n');

        InetAddress[] addrs = null;
        try {
            long t0 = System.currentTimeMillis();
            addrs = InetAddress.getAllByName(host);
            sb.append("DNS解析：OK ").append(ms(t0)).append("ms ");
            for (int i = 0; i < addrs.length; i++) { if (i > 0) sb.append(", "); sb.append(addrs[i].getHostAddress()); }
            sb.append('\n');
        } catch (Throwable e) {
            sb.append("DNS解析：失败 ").append(e.getClass().getSimpleName()).append(' ').append(String.valueOf(e.getMessage())).append('\n');
        }
        if (addrs != null) {
            for (InetAddress a : addrs) {
                Socket s = new Socket();
                try {
                    long t0 = System.currentTimeMillis();
                    s.connect(new InetSocketAddress(a, 443), 5000);
                    sb.append("TCP ").append(a.getHostAddress()).append(":443：OK ").append(ms(t0)).append("ms\n");
                } catch (Throwable e) {
                    sb.append("TCP ").append(a.getHostAddress()).append(":443：失败 ").append(e.getClass().getSimpleName()).append(' ').append(String.valueOf(e.getMessage())).append('\n');
                } finally { try { s.close(); } catch (Exception ignored) {} }
            }
        }
        SSLSocket ssl = null;
        try {
            long t0 = System.currentTimeMillis();
            ssl = (SSLSocket) SSLSocketFactory.getDefault().createSocket();
            ssl.connect(new InetSocketAddress(host, 443), 5000);
            ssl.setSoTimeout(6000);
            SSLParameters p = ssl.getSSLParameters();
            p.setServerNames(Collections.<javax.net.ssl.SNIServerName>singletonList(new SNIHostName(host)));
            ssl.setSSLParameters(p);
            ssl.startHandshake();
            sb.append("TLS：OK ").append(ms(t0)).append("ms ").append(ssl.getSession().getProtocol()).append(' ').append(ssl.getSession().getCipherSuite()).append('\n');
        } catch (Throwable e) {
            sb.append("TLS：失败 ").append(e.getClass().getSimpleName()).append(' ').append(String.valueOf(e.getMessage())).append('\n');
        } finally { try { if (ssl != null) ssl.close(); } catch (Exception ignored) {} }
        // 对照测试：只启用现代 AEAD 套件（接近 Chrome），看是否仍被重置
        SSLSocket ssl2 = null;
        try {
            long t0 = System.currentTimeMillis();
            ssl2 = (SSLSocket) SSLSocketFactory.getDefault().createSocket();
            ssl2.connect(new InetSocketAddress(host, 443), 5000);
            ssl2.setSoTimeout(6000);
            SSLParameters p2 = ssl2.getSSLParameters();
            p2.setServerNames(Collections.<javax.net.ssl.SNIServerName>singletonList(new SNIHostName(host)));
            ssl2.setSSLParameters(p2);
            Set<String> supported = new HashSet<String>(Arrays.asList(ssl2.getSupportedCipherSuites()));
            List<String> modern = new ArrayList<String>();
            for (String name : new String[]{
                    "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
                    "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256", "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384",
                    "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256", "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384",
                    "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256", "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256"}) {
                if (supported.contains(name)) modern.add(name);
            }
            if (!modern.isEmpty()) ssl2.setEnabledCipherSuites(modern.toArray(new String[0]));
            List<String> protos = new ArrayList<String>();
            for (String pr : ssl2.getSupportedProtocols()) if ("TLSv1.3".equals(pr) || "TLSv1.2".equals(pr)) protos.add(pr);
            if (!protos.isEmpty()) ssl2.setEnabledProtocols(protos.toArray(new String[0]));
            ssl2.startHandshake();
            sb.append("TLS(仅现代套件)：OK ").append(ms(t0)).append("ms ").append(ssl2.getSession().getProtocol()).append(' ').append(ssl2.getSession().getCipherSuite()).append('\n');
        } catch (Throwable e) {
            sb.append("TLS(仅现代套件)：失败 ").append(e.getClass().getSimpleName()).append(' ').append(String.valueOf(e.getMessage())).append('\n');
        } finally { try { if (ssl2 != null) ssl2.close(); } catch (Exception ignored) {} }
        try {
            long t0 = System.currentTimeMillis();
            VoiceHttp.Resp r = VoiceHttp.request("GET", baseUrl + "/api/health", token, null, 5000, 6000);
            sb.append("HTTPS /api/health：HTTP ").append(r.code).append(' ').append(ms(t0)).append("ms ");
            String body = r.body == null ? "" : r.body.replace('\n', ' ');
            sb.append(body.length() > 100 ? body.substring(0, 100) : body).append('\n');
        } catch (Throwable e) {
            sb.append("HTTPS /api/health：失败 ").append(e.getClass().getSimpleName()).append(' ').append(String.valueOf(e.getMessage())).append('\n');
        }
        return sb.toString().trim();
    }

    private static long ms(long t0) { return Math.max(0, System.currentTimeMillis() - t0); }
}
