package dev.columbina.voice;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.Locale;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** 「我的 → 设置」独立页面：音色克隆入口 + 语音策略；顶部/系统返回。 */
public class SettingsActivity extends Activity {
    private static final int C_BG = 0xFFF7F5F0;
    private static final int C_INK = 0xFF132A3A;
    private static final int C_MUTED = 0xFF8A94A3;
    private static final int C_LINE = 0xFFEAE5DB;
    private static final int C_FIELD = 0xFFF3F0E9;
    private static final int C_PILL = 0xFFF2E6CC;

    private Switch swMerge;
    private Switch swPool;
    private EditText mergeWaitInput;
    private EditText mergeMaxWaitInput;
    private EditText mergeCountInput;
    private EditText poolMaxInput;
    private EditText poolInjectInput;
    private Button saveBtn;
    private TextView msgView;
    private TextView effectiveView;
    private TextView updateStatusView;
    private Button updateCheckBtn;
    private String latestApkUrl = "";
    private boolean loadingUi = false;
    private boolean loaded = false;
    private boolean saving = false;
    private OkHttpClient httpClient;

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private GradientDrawable rounded(int color, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    private GradientDrawable strokeBg(int color, int radiusDp, int strokeColor, int strokeDp) {
        GradientDrawable g = rounded(color, radiusDp);
        g.setStroke(dp(strokeDp), strokeColor);
        return g;
    }

    private RippleDrawable rippleBg(int color, int radiusDp, int rippleColor) {
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), rounded(color, radiusDp), null);
    }

    private TextView textView(String text, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(null, Typeface.BOLD);
        return t;
    }

    private Button pillButton(String text, int bg, int fg, int rippleColor, int sp) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        b.setTypeface(null, Typeface.BOLD);
        b.setTextColor(fg);
        b.setBackground(rippleBg(bg, 16, rippleColor));
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(14), dp(10), dp(14), dp(10));
        b.setStateListAnimator(null);
        return b;
    }

    private LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(18), dp(18), dp(18), dp(18));
        c.setBackground(strokeBg(Color.WHITE, 18, C_LINE, 1));
        return c;
    }

    private void styleSwitch(Switch sw) {
        sw.setShowText(false);
        sw.setMinimumHeight(dp(36));
        sw.setPadding(dp(4), dp(2), dp(4), dp(2));
        sw.setThumbTintList(new ColorStateList(
                new int[][]{new int[]{-android.R.attr.state_enabled}, new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{0xFFE3E0DA, 0xFFFFFFFF, 0xFFFFFFFF}));
        sw.setTrackTintList(new ColorStateList(
                new int[][]{new int[]{-android.R.attr.state_enabled}, new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{0xFFE8E5DE, C_INK, 0xFFC9CED4}));
    }

    private EditText numberInput(String initial, boolean decimal) {
        EditText e = new EditText(this);
        e.setText(initial);
        e.setSingleLine(true);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        e.setInputType(decimal ? (InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL) : InputType.TYPE_CLASS_NUMBER);
        e.setGravity(Gravity.CENTER);
        e.setPadding(dp(8), 0, dp(8), 0);
        e.setBackground(strokeBg(C_FIELD, 12, C_LINE, 1));
        e.setTextColor(C_INK);
        return e;
    }

    private void addSettingRow(LinearLayout parent, String label, EditText input, int topMarginDp) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.addView(textView(label, 14, C_INK, false), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        row.addView(input, new LinearLayout.LayoutParams(dp(104), dp(42)));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(topMarginDp), 0, 0);
        parent.addView(row, lp);
    }

    private void addCardTo(LinearLayout parent, View child, int topMarginDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(topMarginDp), 0, 0);
        parent.addView(child, lp);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        VoiceHttp.init(getApplicationContext());
        try {
            getWindow().setStatusBarColor(C_BG);
            getWindow().setNavigationBarColor(Color.WHITE);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | (android.os.Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0));
        } catch (Exception ignored) {}
        httpClient = new OkHttpClient.Builder()
                .connectTimeout(4, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .writeTimeout(8, TimeUnit.SECONDS)
                .build();

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(12), dp(14), dp(20), dp(8));
        TextView back = textView("‹", 34, C_INK, false);
        back.setGravity(Gravity.CENTER);
        back.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { goBack(); }
        });
        top.addView(back, new LinearLayout.LayoutParams(dp(44), dp(44)));
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        tlp.leftMargin = dp(4);
        top.addView(textView("设置", 22, C_INK, true), tlp);
        Button refreshBtn = pillButton("刷新", 0xFFF0ECE3, C_INK, 0x22132A3A, 12);
        refreshBtn.setTypeface(null, Typeface.NORMAL);
        refreshBtn.setPadding(dp(12), dp(7), dp(12), dp(7));
        refreshBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { loadSettings(); }
        });
        top.addView(refreshBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(top);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(8), dp(20), dp(24));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout voiceCard = new LinearLayout(this);
        voiceCard.setOrientation(LinearLayout.HORIZONTAL);
        voiceCard.setGravity(Gravity.CENTER_VERTICAL);
        voiceCard.setPadding(dp(18), dp(14), dp(18), dp(14));
        voiceCard.setBackground(rippleBg(Color.WHITE, 18, 0x14132A3A));
        voiceCard.setClickable(true);
        voiceCard.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                startActivity(new Intent(SettingsActivity.this, VoiceCloneActivity.class));
                overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
            }
        });
        LinearLayout voiceText = new LinearLayout(this);
        voiceText.setOrientation(LinearLayout.VERTICAL);
        voiceText.addView(textView("克隆音色", 15, C_INK, true));
        TextView voiceSub = textView("上传参考音频，生成自己的声音", 12, C_MUTED, false);
        voiceSub.setPadding(0, dp(3), 0, 0);
        voiceText.addView(voiceSub);
        voiceCard.addView(voiceText, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        voiceCard.addView(textView("›", 22, C_MUTED, false));
        addCardTo(content, voiceCard, 0);

        addCardTo(content, textView("语音策略", 17, C_INK, true), 22);

        LinearLayout mergeCard = card();
        LinearLayout mergeHead = new LinearLayout(this);
        mergeHead.setOrientation(LinearLayout.HORIZONTAL);
        mergeHead.setGravity(Gravity.CENTER_VERTICAL);
        mergeHead.addView(textView("连续语音合并", 16, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        swMerge = new Switch(this);
        styleSwitch(swMerge);
        swMerge.setOnCheckedChangeListener(new CompoundButton.OnCheckedChangeListener() {
            @Override public void onCheckedChanged(CompoundButton buttonView, boolean isChecked) {
                if (!loadingUi) updateInputsEnabled();
            }
        });
        mergeHead.addView(swMerge);
        mergeCard.addView(mergeHead);
        mergeWaitInput = numberInput("15", true);
        addSettingRow(mergeCard, "等待时间（秒）", mergeWaitInput, 8);
        mergeMaxWaitInput = numberInput("60", false);
        addSettingRow(mergeCard, "最长等待（秒）", mergeMaxWaitInput, 2);
        mergeCountInput = numberInput("10", false);
        addSettingRow(mergeCard, "最多条数", mergeCountInput, 2);
        addCardTo(content, mergeCard, 10);

        LinearLayout poolCard = card();
        LinearLayout poolHead = new LinearLayout(this);
        poolHead.setOrientation(LinearLayout.HORIZONTAL);
        poolHead.setGravity(Gravity.CENTER_VERTICAL);
        poolHead.addView(textView("回复中消息补送", 16, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        swPool = new Switch(this);
        styleSwitch(swPool);
        swPool.setOnCheckedChangeListener(new CompoundButton.OnCheckedChangeListener() {
            @Override public void onCheckedChanged(CompoundButton buttonView, boolean isChecked) {
                if (!loadingUi) updateInputsEnabled();
            }
        });
        poolHead.addView(swPool);
        poolCard.addView(poolHead);
        poolMaxInput = numberInput("200", false);
        addSettingRow(poolCard, "池上限（条）", poolMaxInput, 8);
        poolInjectInput = numberInput("20", false);
        addSettingRow(poolCard, "每轮补送（段）", poolInjectInput, 2);
        addCardTo(content, poolCard, 10);

        effectiveView = textView("", 12, C_MUTED, false);
        effectiveView.setPadding(dp(4), dp(12), dp(4), 0);
        addCardTo(content, effectiveView, 0);

        saveBtn = pillButton("保存设置", C_INK, Color.WHITE, 0x33FFFFFF, 15);
        saveBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { saveSettings(); }
        });
        LinearLayout.LayoutParams saveLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(52));
        saveLp.setMargins(0, dp(14), 0, 0);
        content.addView(saveBtn, saveLp);

        msgView = textView("", 12, C_MUTED, false);
        msgView.setPadding(dp(4), dp(8), dp(4), 0);
        addCardTo(content, msgView, 0);

        addCardTo(content, textView("关于与更新", 17, C_INK, true), 22);
        LinearLayout updateCard = card();
        updateCard.addView(textView("声伴 v" + VoiceHttp.APP_VERSION, 14, C_INK, true));
        updateStatusView = textView("正在检查更新…", 12, C_MUTED, false);
        updateStatusView.setPadding(0, dp(6), 0, dp(10));
        updateStatusView.setLineSpacing(dp(2), 1f);
        updateCard.addView(updateStatusView);
        updateCheckBtn = pillButton("检查更新", 0xFFF0ECE3, C_INK, 0x22132A3A, 13);
        updateCheckBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (latestApkUrl != null && !latestApkUrl.isEmpty()) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(latestApkUrl)));
                    } catch (Exception e) {
                        msgView.setText("打不开下载链接：" + VoiceApi.messageOf(e));
                    }
                } else {
                    checkForUpdates(false);
                }
            }
        });
        updateCard.addView(updateCheckBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        addCardTo(content, updateCard, 10);

        setContentView(root);
        applyStored(LocalSettings.load(this));
        updateInputsEnabled();
        loadSettings();
        checkForUpdates(true);
    }

    private static int compareVersion(String a, String b) {
        try {
            String[] pa = String.valueOf(a == null ? "" : a).replaceFirst("^v", "").split("\\.");
            String[] pb = String.valueOf(b == null ? "" : b).replaceFirst("^v", "").split("\\.");
            int n = Math.max(pa.length, pb.length);
            for (int i = 0; i < n; i++) {
                int x = i < pa.length ? Integer.parseInt(pa[i].replaceAll("[^0-9].*$", "")) : 0;
                int y = i < pb.length ? Integer.parseInt(pb[i].replaceAll("[^0-9].*$", "")) : 0;
                if (x != y) return x > y ? 1 : -1;
            }
            return 0;
        } catch (Exception e) { return 0; }
    }

    private void checkForUpdates(final boolean auto) {
        if (updateStatusView == null || updateCheckBtn == null) return;
        latestApkUrl = "";
        updateCheckBtn.setText("检查更新");
        if (auto) updateStatusView.setText("正在自动检查更新…");
        else updateStatusView.setText("正在检查更新…");
        updateCheckBtn.setEnabled(false);
        updateCheckBtn.setAlpha(0.55f);
        final String[] at = VoiceApi.baseAndToken(this);
        if (at == null) {
            updateStatusView.setText("未配对，无法检查更新");
            updateCheckBtn.setEnabled(true); updateCheckBtn.setAlpha(1f);
            return;
        }
        final String base = at[0], token = at[1];
        new Thread(new Runnable() {
            @Override public void run() {
                VoiceHttp.Resp resp = null; Exception err = null;
                try { resp = VoiceHttp.request("GET", base + "/api/app/version", token, null, 6000, 10000); }
                catch (Exception e) { err = e; }
                final VoiceHttp.Resp fr = resp; final Exception fe = err;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        updateCheckBtn.setEnabled(true); updateCheckBtn.setAlpha(1f);
                        if (fe != null) {
                            updateStatusView.setText((auto ? "自动检查更新失败：" : "检查更新失败：") + VoiceApi.messageOf(fe));
                            return;
                        }
                        if (fr.code != 200) {
                            updateStatusView.setText("检查更新失败：" + VoiceApi.apiErrorText(fr.body, fr.code));
                            return;
                        }
                        try {
                            JSONObject j = new JSONObject(fr.body);
                            if (!j.optBoolean("ok", false)) {
                                updateStatusView.setText("检查更新失败：" + j.optString("error", "暂时无法检查更新"));
                                return;
                            }
                            String latest = j.optString("latestVersion", "");
                            if (latest.isEmpty()) { updateStatusView.setText("当前已是最新版本 v" + VoiceHttp.APP_VERSION); return; }
                            if (compareVersion(latest, VoiceHttp.APP_VERSION) > 0) {
                                latestApkUrl = j.optString("apkUrl", "");
                                if (latestApkUrl.isEmpty()) latestApkUrl = j.optString("releaseUrl", "");
                                updateStatusView.setText("发现新版本 v" + latest + "（当前 v" + VoiceHttp.APP_VERSION + "），点下方按钮下载安装。");
                                updateCheckBtn.setText("下载 v" + latest);
                            } else {
                                updateStatusView.setText("当前已是最新版本 v" + VoiceHttp.APP_VERSION);
                                updateCheckBtn.setText("检查更新");
                            }
                        } catch (Exception e) {
                            updateStatusView.setText("检查更新失败：" + VoiceApi.messageOf(e));
                        }
                    }
                });
            }
        }, "voice-update-check").start();
    }

    private void updateInputsEnabled() {
        boolean mergeOn = swMerge != null && swMerge.isChecked();
        boolean poolOn = swPool != null && swPool.isChecked();
        if (swMerge != null) { swMerge.setEnabled(true); swMerge.setAlpha(1f); }
        if (swPool != null) { swPool.setEnabled(true); swPool.setAlpha(1f); }
        EditText[] mf = new EditText[]{mergeWaitInput, mergeMaxWaitInput, mergeCountInput};
        for (EditText e : mf) if (e != null) { e.setEnabled(mergeOn); e.setAlpha(mergeOn ? 1f : 0.5f); }
        EditText[] pf = new EditText[]{poolMaxInput, poolInjectInput};
        for (EditText e : pf) if (e != null) { e.setEnabled(poolOn); e.setAlpha(poolOn ? 1f : 0.5f); }
        if (saveBtn != null) { saveBtn.setEnabled(!saving); saveBtn.setAlpha(saving ? 0.55f : 1f); }
    }

    private static String numText(JSONObject o, String key, String fallback) {
        if (o == null || !o.has(key)) return fallback;
        double d = o.optDouble(key, Double.NaN);
        if (Double.isNaN(d)) return fallback;
        if (Math.abs(d - Math.rint(d)) < 1e-9) return String.valueOf((long) Math.rint(d));
        return String.format(Locale.US, "%.2f", d).replaceAll("0+$", "").replaceAll("\\.$", "");
    }

    private static String trimNum(double v) {
        if (Math.abs(v - Math.rint(v)) < 1e-9) return String.valueOf((long) Math.rint(v));
        return String.format(Locale.US, "%.2f", v).replaceAll("0+$", "").replaceAll("\\.$", "");
    }

    private void applyStored(JSONObject s) {
        if (s == null) s = new JSONObject();
        JSONObject mw = s.optJSONObject("mergeWindow");
        JSONObject bp = s.optJSONObject("backgroundPool");
        loadingUi = true;
        try {
            swMerge.setChecked(mw != null && mw.optBoolean("enabled", false));
            swPool.setChecked(bp != null && bp.optBoolean("enabled", false));
            mergeWaitInput.setText(numText(mw, "waitSec", "15"));
            mergeMaxWaitInput.setText(numText(mw, "maxWaitSec", "60"));
            mergeCountInput.setText(numText(mw, "maxCount", "10"));
            poolMaxInput.setText(numText(bp, "maxItems", "200"));
            poolInjectInput.setText(numText(bp, "injectLimit", "20"));
        } finally {
            loadingUi = false;
        }
        updateInputsEnabled();
        updateEffectiveLocal(s);
    }

    private void applyPayload(JSONObject j) {
        JSONObject s = j.optJSONObject("settings");
        if (s == null) s = new JSONObject();
        applyStored(s);
        JSONObject eff = j.optJSONObject("effective");
        if (eff != null) updateEffective(eff);
    }

    private void updateEffectiveLocal(JSONObject s) {
        JSONObject mw = s == null ? null : s.optJSONObject("mergeWindow");
        JSONObject bp = s == null ? null : s.optJSONObject("backgroundPool");
        try {
            boolean mOn = mw != null && mw.optBoolean("enabled", false);
            double wait = mw != null ? mw.optDouble("waitSec", 15) : 15;
            double maxWait = mw != null ? mw.optDouble("maxWaitSec", 60) : 60;
            int count = mw != null ? mw.optInt("maxCount", 10) : 10;
            boolean pOn = bp != null && bp.optBoolean("enabled", false);
            int inject = bp != null ? bp.optInt("injectLimit", 20) : 20;
            JSONObject eff = new JSONObject();
            JSONObject m = new JSONObject();
            m.put("source", mOn ? "custom" : "default");
            m.put("waitMs", mOn ? Math.round(wait * 1000) : 2000);
            m.put("maxWaitMs", mOn ? Math.round(maxWait * 1000) : 8000);
            m.put("maxCount", mOn ? count : 6);
            JSONObject p = new JSONObject();
            p.put("enabled", pOn);
            p.put("source", pOn ? "custom" : "default");
            p.put("maxItems", pOn ? (bp != null ? bp.optInt("maxItems", 200) : 200) : 40);
            p.put("injectLimit", pOn ? inject : 20);
            eff.put("merge", m);
            eff.put("pool", p);
            updateEffective(eff);
        } catch (Exception ignored) {}
    }

    private void updateEffective(JSONObject eff) {
        if (effectiveView == null) return;
        if (eff == null) { effectiveView.setText(""); return; }
        JSONObject m = eff.optJSONObject("merge");
        JSONObject p = eff.optJSONObject("pool");
        StringBuilder sb = new StringBuilder();
        if (m != null) {
            boolean custom = "custom".equals(m.optString("source", ""));
            double wait = m.optDouble("waitMs", 2000) / 1000.0;
            double maxWait = m.optDouble("maxWaitMs", 8000) / 1000.0;
            sb.append("当前：").append(custom ? "自定义合并 " : "默认合并 ")
                    .append(trimNum(wait)).append("s / ").append(trimNum(maxWait))
                    .append("s / ").append(m.optInt("maxCount", 6)).append("条");
        }
        if (p != null) {
            boolean on = p.optBoolean("enabled", false);
            sb.append(" · ");
            if (on) sb.append("背景池开启（每轮最多 ").append(p.optInt("injectLimit", 20)).append(" 段）");
            else sb.append("背景池关闭（新语音打断回复）");
        }
        effectiveView.setText(sb.toString());
    }

    private void loadSettings() {
        final String[] at = VoiceApi.baseAndToken(this);
        if (at == null) {
            loaded = true;
            msgView.setText("");
            updateInputsEnabled();
            return;
        }
        if (LocalSettings.isPending(this)) {
            syncLocalToServer(at, false);
            return;
        }
        msgView.setText("");
        final String base = at[0];
        final String token = at[1];
        new Thread(new Runnable() {
            @Override public void run() {
                VoiceHttp.Resp resp = null;
                Exception err = null;
                try { resp = VoiceHttp.request("GET", base + "/api/settings", token, null, 6000, 12000); }
                catch (Exception e) { err = e; }
                final VoiceHttp.Resp fr = resp;
                final Exception fe = err;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        if (fe != null) {
                            msgView.setText("未连接服务，使用本机设置：" + VoiceApi.messageOf(fe));
                            updateInputsEnabled();
                            return;
                        }
                        if (fr.code != 200) {
                            msgView.setText("使用本机设置：" + VoiceApi.apiErrorText(fr.body, fr.code));
                            updateInputsEnabled();
                            return;
                        }
                        try {
                            JSONObject j = new JSONObject(fr.body);
                            JSONObject stored = j.optJSONObject("settings");
                            if (stored != null) LocalSettings.save(SettingsActivity.this, stored, false);
                            applyPayload(j);
                            loaded = true;
                            updateInputsEnabled();
                        } catch (Exception e) {
                            msgView.setText("读取失败，使用本机设置：" + VoiceApi.messageOf(e));
                            updateInputsEnabled();
                        }
                    }
                });
            }
        }, "voice-settings-load").start();
    }

    private void syncLocalToServer(final String[] at, final boolean quiet) {
        final String payload = LocalSettings.load(this).toString();
        final String base = at[0];
        final String token = at[1];
        saving = true;
        updateInputsEnabled();
        if (!quiet) msgView.setText("");
        new Thread(new Runnable() {
            @Override public void run() {
                VoiceHttp.Resp resp = null;
                Exception err = null;
                try { resp = VoiceHttp.request("POST", base + "/api/settings", token, payload, 6000, 12000); }
                catch (Exception e) { err = e; }
                final VoiceHttp.Resp fr = resp;
                final Exception fe = err;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        saving = false;
                        if (fe != null) {
                            updateInputsEnabled();
                            msgView.setText("本机设置已保存，同步失败：" + VoiceApi.messageOf(fe));
                            return;
                        }
                        if (fr.code == 200) {
                            try {
                                JSONObject j = new JSONObject(fr.body);
                                JSONObject stored = j.optJSONObject("settings");
                                if (stored != null) LocalSettings.save(SettingsActivity.this, stored, false);
                                applyPayload(j);
                                loaded = true;
                                updateInputsEnabled();
                                msgView.setText(quiet ? "" : "已同步到服务");
                                return;
                            } catch (Exception ignored) {}
                        }
                        updateInputsEnabled();
                        msgView.setText("本机设置已保存，同步失败：" + VoiceApi.apiErrorText(fr.body, fr.code));
                    }
                });
            }
        }, "voice-settings-sync").start();
    }

    private double parseNum(EditText input, String label, boolean integer) {
        String raw = input.getText() == null ? "" : input.getText().toString().trim();
        if (raw.isEmpty()) throw new IllegalArgumentException("请填写「" + label + "」");
        double v;
        try { v = Double.parseDouble(raw); } catch (Exception e) { throw new IllegalArgumentException("「" + label + "」必须是数字"); }
        if (Double.isNaN(v) || Double.isInfinite(v)) throw new IllegalArgumentException("「" + label + "」必须是有效数字");
        if (integer && Math.abs(v - Math.rint(v)) > 1e-9) throw new IllegalArgumentException("「" + label + "」必须是整数");
        return v;
    }

    private void saveSettings() {
        JSONObject body = new JSONObject();
        try {
            double wait = parseNum(mergeWaitInput, "等待时间", false);
            if (wait < 0 || wait > 60) throw new IllegalArgumentException("等待时间需在 0–60 秒");
            double maxWait = parseNum(mergeMaxWaitInput, "最长等待", true);
            if (maxWait < 1 || maxWait > 600) throw new IllegalArgumentException("最长等待需在 1–600 秒");
            double count = parseNum(mergeCountInput, "最多条数", true);
            if (count < 1 || count > 100) throw new IllegalArgumentException("最多条数需在 1–100");
            double maxItems = parseNum(poolMaxInput, "池上限", true);
            if (maxItems < 1 || maxItems > 1000) throw new IllegalArgumentException("池上限需在 1–1000 条");
            double inject = parseNum(poolInjectInput, "每轮补送", true);
            if (inject < 1 || inject > 500) throw new IllegalArgumentException("每轮补送需在 1–500 段");
            JSONObject mw = new JSONObject();
            mw.put("enabled", swMerge.isChecked());
            mw.put("waitSec", Math.round(wait * 100) / 100.0);
            mw.put("maxWaitSec", maxWait);
            mw.put("maxCount", count);
            JSONObject bp = new JSONObject();
            bp.put("enabled", swPool.isChecked());
            bp.put("maxItems", maxItems);
            bp.put("injectLimit", inject);
            body.put("mergeWindow", mw);
            body.put("backgroundPool", bp);
        } catch (Exception e) {
            msgView.setText("保存失败：" + VoiceApi.messageOf(e));
            return;
        }
        // 先保存本机：没配对/服务离线时设置也不会丢，配对或服务恢复后自动同步
        LocalSettings.save(this, body, true);
        applyStored(body);
        final String[] at = VoiceApi.baseAndToken(this);
        if (at == null) {
            updateInputsEnabled();
            msgView.setText("已保存在本机，配对后自动同步");
            return;
        }
        final String base = at[0];
        final String token = at[1];
        final String payload = body.toString();
        saving = true;
        updateInputsEnabled();
        msgView.setText("");
        new Thread(new Runnable() {
            @Override public void run() {
                VoiceHttp.Resp resp = null;
                Exception err = null;
                try { resp = VoiceHttp.request("POST", base + "/api/settings", token, payload, 6000, 12000); }
                catch (Exception e) { err = e; }
                final VoiceHttp.Resp fr = resp;
                final Exception fe = err;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        saving = false;
                        if (fe != null) {
                            updateInputsEnabled();
                            msgView.setText("已保存在本机，同步失败：" + VoiceApi.messageOf(fe));
                            return;
                        }
                        if (fr.code == 200) {
                            try {
                                JSONObject j = new JSONObject(fr.body);
                                JSONObject stored = j.optJSONObject("settings");
                                if (stored != null) LocalSettings.save(SettingsActivity.this, stored, false);
                                applyPayload(j);
                                loaded = true;
                                updateInputsEnabled();
                                msgView.setText("已保存并同步");
                                return;
                            } catch (Exception ignored) {}
                        }
                        updateInputsEnabled();
                        msgView.setText("已保存在本机，同步失败：" + VoiceApi.apiErrorText(fr.body, fr.code));
                    }
                });
            }
        }, "voice-settings-save").start();
    }

    private void goBack() {
        finish();
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }

    @Override
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onDestroy() {
        try { httpClient.dispatcher().cancelAll(); } catch (Exception ignored) {}
        try { httpClient.dispatcher().executorService().shutdown(); } catch (Exception ignored) {}
        try { httpClient.connectionPool().evictAll(); } catch (Exception ignored) {}
        super.onDestroy();
    }
}
