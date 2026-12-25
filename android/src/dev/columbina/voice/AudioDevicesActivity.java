package dev.columbina.voice;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.List;

/** 声音设备：检查当前输入/输出设备，自动或手动选择麦克风与播放设备。 */
public class AudioDevicesActivity extends Activity {
    private static final int C_BG = 0xFFF7F4ED;
    private static final int C_INK = 0xFF132A3A;
    private static final int C_MUTED = 0xFF7A8790;
    private static final int C_LINE = 0xFFE5E0D6;
    private static final int C_ACCENT = 0xFFF0ECE3;

    private AudioManager am;
    private LinearLayout content;
    private TextView statusView;
    private int dp(float v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            getWindow().setStatusBarColor(C_BG);
            getWindow().setNavigationBarColor(Color.WHITE);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        } catch (Exception ignored) {}
        am = (AudioManager) getSystemService(AUDIO_SERVICE);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        root.setPadding(dp(20), dp(16), dp(20), 0);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView back = new TextView(this);
        back.setText("‹ 返回");
        back.setTextColor(C_INK);
        back.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        back.setPadding(0, dp(8), dp(16), dp(8));
        back.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { finish(); } });
        top.addView(back);
        TextView title = new TextView(this);
        title.setText("声音设备");
        title.setTextColor(C_INK);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(null, Typeface.BOLD);
        top.addView(title);
        root.addView(top);

        statusView = new TextView(this);
        statusView.setTextColor(C_MUTED);
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        statusView.setPadding(0, dp(6), 0, dp(8));
        statusView.setLineSpacing(dp(2), 1f);
        root.addView(statusView);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, dp(4), 0, dp(24));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        MicRouter.prepareRoute(am, this);
        refresh();
        statusView.postDelayed(new Runnable() { @Override public void run() {
            if (!isFinishing() && !isDestroyed()) { MicRouter.prepareRoute(am, AudioDevicesActivity.this); refresh(); }
        } }, 1500);
    }

    @Override protected void onResume() { super.onResume(); if (am != null) refresh(); }

    private TextView actionButton(String text, boolean selected) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        b.setTextColor(selected ? Color.WHITE : C_INK);
        b.setTypeface(null, selected ? Typeface.BOLD : Typeface.NORMAL);
        b.setGravity(Gravity.CENTER_VERTICAL);
        b.setPadding(dp(16), dp(12), dp(16), dp(12));
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(14));
        bg.setColor(selected ? C_INK : Color.WHITE);
        bg.setStroke(dp(1), selected ? C_INK : C_LINE);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x22132A3A), bg, null));
        b.setClickable(true);
        return b;
    }

    private TextView sectionTitle(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(C_INK);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        t.setTypeface(null, Typeface.BOLD);
        t.setPadding(0, dp(14), 0, dp(8));
        return t;
    }

    private void refresh() {
        if (content == null || am == null) return;
        content.removeAllViews();
        String savedIn = MicRouter.inputKey(this);
        String savedOut = MicRouter.outputKey(this);
        AudioDeviceInfo effectiveIn = MicRouter.preferredInput(am, this);
        AudioDeviceInfo effectiveOut = MicRouter.preferredOutput(am, this);
        statusView.setText("当前输入：" + (effectiveIn == null ? "系统默认" : MicRouter.describe(effectiveIn))
                + "\n当前输出：" + (effectiveOut == null ? "自动（系统默认）" : MicRouter.describe(effectiveOut))
                + "\n通话中修改约 1 秒内生效；蓝牙耳机麦克风需要 SCO 通话通道，若未出现请点刷新。");

        content.addView(sectionTitle("麦克风输入"));
        final boolean autoIn = savedIn == null || savedIn.isEmpty() || MicRouter.findSaved(am, savedIn, true) == null;
        TextView inAuto = actionButton("自动选择" + (autoIn && effectiveIn != null ? "（当前：" + MicRouter.brief(effectiveIn) + "）" : ""), autoIn);
        inAuto.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            MicRouter.saveInput(AudioDevicesActivity.this, "");
            Toast.makeText(AudioDevicesActivity.this, "输入设备：自动选择", Toast.LENGTH_SHORT).show();
            refreshDevicesAndRefresh();
        }});
        content.addView(inAuto, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        List<AudioDeviceInfo> inputs = MicRouter.getInputs(am);
        for (final AudioDeviceInfo d : inputs) {
            final String key = MicRouter.deviceKey(d);
            boolean sel = key.equals(savedIn);
            TextView b = actionButton((sel ? "✓ " : "") + MicRouter.describe(d), sel);
            b.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
                MicRouter.saveInput(AudioDevicesActivity.this, key);
                Toast.makeText(AudioDevicesActivity.this, "输入设备：" + MicRouter.describe(d), Toast.LENGTH_SHORT).show();
                refreshDevicesAndRefresh();
            }});
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(8);
            content.addView(b, lp);
        }
        if (inputs.isEmpty()) content.addView(hint("没有检测到可用麦克风输入设备"));

        content.addView(sectionTitle("播放输出"));
        final boolean autoOut = savedOut == null || savedOut.isEmpty() || MicRouter.findSaved(am, savedOut, false) == null;
        TextView outAuto = actionButton("自动选择（系统默认播放）", autoOut);
        outAuto.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            MicRouter.saveOutput(AudioDevicesActivity.this, "");
            Toast.makeText(AudioDevicesActivity.this, "输出设备：自动选择", Toast.LENGTH_SHORT).show();
            refreshDevicesAndRefresh();
        }});
        content.addView(outAuto, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        List<AudioDeviceInfo> outputs = MicRouter.getOutputs(am);
        for (final AudioDeviceInfo d : outputs) {
            final String key = MicRouter.deviceKey(d);
            boolean sel = key.equals(savedOut);
            TextView b = actionButton((sel ? "✓ " : "") + MicRouter.describe(d), sel);
            b.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
                MicRouter.saveOutput(AudioDevicesActivity.this, key);
                Toast.makeText(AudioDevicesActivity.this, "输出设备：" + MicRouter.describe(d), Toast.LENGTH_SHORT).show();
                refreshDevicesAndRefresh();
            }});
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(8);
            content.addView(b, lp);
        }
        if (outputs.isEmpty()) content.addView(hint("没有检测到可用音频输出设备"));

        TextView refresh = actionButton("刷新设备 / 建立蓝牙连接", false);
        refresh.setTextColor(C_INK);
        refresh.setLongClickable(false);
        refresh.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { refreshDevicesAndRefresh(); } });
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rlp.topMargin = dp(18);
        content.addView(refresh, rlp);
    }

    private void refreshDevicesAndRefresh() {
        Toast t = Toast.makeText(this, "正在刷新设备…", Toast.LENGTH_SHORT);
        t.show();
        MicRouter.prepareRoute(am, this);
        refresh();
        statusView.postDelayed(new Runnable() { @Override public void run() {
            if (!isFinishing() && !isDestroyed()) { MicRouter.prepareRoute(am, AudioDevicesActivity.this); refresh(); }
        } }, 1500);
    }

    private TextView hint(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(C_MUTED);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        t.setPadding(0, dp(6), 0, dp(2));
        return t;
    }

    @Override public void onBackPressed() {
        finish();
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }
}
