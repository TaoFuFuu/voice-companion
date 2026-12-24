package dev.columbina.voice;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/** 语音策略的本机副本：没配对/服务离线也能修改并保存，配对或服务恢复后自动同步到服务端。 */
final class LocalSettings {
    private static final String PREFS = "voice_companion_settings";
    private static final String KEY_JSON = "settings_json";
    private static final String KEY_PENDING = "pending_sync";

    static final boolean DEF_M_ENABLED = false;
    static final double DEF_M_WAIT = 15;
    static final int DEF_M_MAXWAIT = 60;
    static final int DEF_M_COUNT = 10;
    static final boolean DEF_P_ENABLED = false;
    static final int DEF_P_MAX = 200;
    static final int DEF_P_INJECT = 20;

    private LocalSettings() {}

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static synchronized JSONObject defaults() {
        JSONObject out = new JSONObject();
        try {
            JSONObject mw = new JSONObject();
            mw.put("enabled", DEF_M_ENABLED);
            mw.put("waitSec", DEF_M_WAIT);
            mw.put("maxWaitSec", DEF_M_MAXWAIT);
            mw.put("maxCount", DEF_M_COUNT);
            JSONObject bp = new JSONObject();
            bp.put("enabled", DEF_P_ENABLED);
            bp.put("maxItems", DEF_P_MAX);
            bp.put("injectLimit", DEF_P_INJECT);
            out.put("mergeWindow", mw);
            out.put("backgroundPool", bp);
        } catch (Exception ignored) {}
        return out;
    }

    private static double clamp(double v, double min, double max) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return min;
        return Math.max(min, Math.min(max, v));
    }

    static JSONObject normalize(JSONObject in) {
        JSONObject src = in == null ? new JSONObject() : in;
        JSONObject mw = src.optJSONObject("mergeWindow");
        if (mw == null) mw = new JSONObject();
        JSONObject bp = src.optJSONObject("backgroundPool");
        if (bp == null) bp = new JSONObject();
        JSONObject out = new JSONObject();
        try {
            JSONObject m = new JSONObject();
            m.put("enabled", mw.optBoolean("enabled", DEF_M_ENABLED));
            double wait = mw.optDouble("waitSec", DEF_M_WAIT);
            if (Double.isNaN(wait)) wait = DEF_M_WAIT;
            wait = Math.round(clamp(wait, 0, 60) * 100.0) / 100.0;
            m.put("waitSec", wait);
            int maxWait = (int) Math.round(clamp(mw.optDouble("maxWaitSec", DEF_M_MAXWAIT), 1, 600));
            m.put("maxWaitSec", maxWait);
            int count = (int) Math.round(clamp(mw.optDouble("maxCount", DEF_M_COUNT), 1, 100));
            m.put("maxCount", count);
            JSONObject p = new JSONObject();
            p.put("enabled", bp.optBoolean("enabled", DEF_P_ENABLED));
            int maxItems = (int) Math.round(clamp(bp.optDouble("maxItems", DEF_P_MAX), 1, 1000));
            p.put("maxItems", maxItems);
            int inject = (int) Math.round(clamp(bp.optDouble("injectLimit", DEF_P_INJECT), 1, 500));
            p.put("injectLimit", inject);
            out.put("mergeWindow", m);
            out.put("backgroundPool", p);
        } catch (Exception ignored) {}
        return out;
    }

    static JSONObject load(Context c) {
        try {
            String raw = sp(c).getString(KEY_JSON, "");
            if (raw != null && !raw.trim().isEmpty()) return normalize(new JSONObject(raw));
        } catch (Exception ignored) {}
        return defaults();
    }

    static void save(Context c, JSONObject stored, boolean pending) {
        JSONObject n = normalize(stored);
        sp(c).edit()
                .putString(KEY_JSON, n.toString())
                .putBoolean(KEY_PENDING, pending)
                .apply();
    }

    static boolean isPending(Context c) {
        return sp(c).getBoolean(KEY_PENDING, false);
    }

    static void setPending(Context c, boolean pending) {
        sp(c).edit().putBoolean(KEY_PENDING, pending).apply();
    }
}
