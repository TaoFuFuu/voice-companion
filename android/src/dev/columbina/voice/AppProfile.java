package dev.columbina.voice;

import android.content.Context;
import android.content.SharedPreferences;

/** 本机个人资料 + 配对信息存储（App 通用化，不再写死某个伙伴）。 */
final class AppProfile {
    static final String PREFS = "columbina_voice";
    static final String KEY_LINK = "pairing_link";
    static final String KEY_COMPANION = "profile_companion";
    static final String KEY_USER = "profile_user";
    static final String KEY_AVATAR = "profile_avatar";
    static final String DEFAULT_COMPANION = "我的伙伴";
    static final String DEFAULT_USER = "我";
    static final String DEFAULT_AVATAR = "伴";

    private AppProfile() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 老版本升级：已有配对记录的设备保留哥伦比娅/桃FuFuu；全新安装使用通用默认值。 */
    static synchronized void ensureDefaults(Context context) {
        SharedPreferences sp = prefs(context);
        if (sp.contains(KEY_COMPANION)) return;
        boolean legacyUpgrade = sp.contains(KEY_LINK) && sp.getString(KEY_LINK, "").trim().length() > 0;
        String companion = legacyUpgrade ? "哥伦比娅" : DEFAULT_COMPANION;
        String user = legacyUpgrade ? "桃FuFuu" : DEFAULT_USER;
        String avatar = legacyUpgrade ? "娅" : DEFAULT_AVATAR;
        sp.edit()
                .putString(KEY_COMPANION, companion)
                .putString(KEY_USER, user)
                .putString(KEY_AVATAR, avatar)
                .apply();
    }

    static String companion(Context c) {
        ensureDefaults(c);
        String s = prefs(c).getString(KEY_COMPANION, DEFAULT_COMPANION);
        return s == null || s.trim().isEmpty() ? DEFAULT_COMPANION : s.trim();
    }

    static String user(Context c) {
        ensureDefaults(c);
        String s = prefs(c).getString(KEY_USER, DEFAULT_USER);
        return s == null || s.trim().isEmpty() ? DEFAULT_USER : s.trim();
    }

    static String avatar(Context c) {
        ensureDefaults(c);
        String s = prefs(c).getString(KEY_AVATAR, DEFAULT_AVATAR);
        if (s == null || s.trim().isEmpty()) return DEFAULT_AVATAR;
        s = s.trim();
        int cp = s.codePointAt(0);
        return new String(Character.toChars(cp));
    }

    static void save(Context c, String companion, String user, String avatar) {
        prefs(c).edit()
                .putString(KEY_COMPANION, companion == null ? DEFAULT_COMPANION : companion.trim())
                .putString(KEY_USER, user == null ? DEFAULT_USER : user.trim())
                .putString(KEY_AVATAR, avatar == null ? DEFAULT_AVATAR : avatar.trim())
                .apply();
    }
}
