package dev.columbina.voice;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/** 锁屏通话页：通话中锁屏时由全屏通知拉起的只读状态页（状态/计时/头像），可解锁或直接挂断。 */
public class CallScreenActivity extends Activity {
    private static final int C_INK = 0xFF132A3A;
    private static final int C_PILL = 0xFFF2E6CC;
    private static final int C_GOLD = 0xFFD7B36A;

    private TextView statusView;
    private TextView timerView;
    private TextView avatarFallback;
    private ImageView avatarImage;
    private FrameLayout avatarBox;
    private Button muteBtn;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean receiverRegistered = false;

    private final Runnable timerTask = new Runnable() {
        @Override public void run() {
            updateTimer();
            handler.postDelayed(this, 1000);
        }
    };

    private final BroadcastReceiver statusReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String s = intent.getStringExtra(VoiceCallService.EXTRA_STATUS);
            if (s != null) statusView.setText(s);
            refreshMuteButton();
            if (!VoiceCallService.isRunning()) {
                handler.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (!isFinishing() && !isDestroyed()) finish();
                    }
                }, 500);
            }
        }
    };

    private final BroadcastReceiver unlockReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent != null && Intent.ACTION_USER_PRESENT.equals(intent.getAction())) finish();
        }
    };

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private GradientDrawable rounded(int color, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    private TextView titleText(String text, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(null, Typeface.BOLD);
        return t;
    }

    private Button pillButton(String text, int bg, int fg) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(null, Typeface.BOLD);
        b.setTextColor(fg);
        b.setBackground(rounded(bg, 24));
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(20), dp(14), dp(20), dp(14));
        b.setStateListAnimator(null);
        return b;
    }

    private void refreshMuteButton() {
        if (muteBtn == null) return;
        boolean muted = VoiceCallService.isMuted();
        muteBtn.setText(muted ? "开麦" : "闭麦");
        muteBtn.setTextColor(muted ? C_GOLD : Color.WHITE);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (!VoiceCallService.isRunning()) { finish(); return; }
        AppProfile.ensureDefaults(this);
        try {
            getWindow().setStatusBarColor(0xFF0D1B27);
            getWindow().setNavigationBarColor(0xFF0D1B27);
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            } else {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
            }
        } catch (Exception ignored) {}

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(0xFF0D1B27);
        root.setPadding(dp(28), dp(48), dp(28), dp(32));

        root.addView(titleText("通 话 中", 12, C_GOLD, true));
        View topSpace = new View(this);
        root.addView(topSpace, new LinearLayout.LayoutParams(1, dp(42)));

        avatarBox = new FrameLayout(this);
        avatarImage = new ImageView(this);
        avatarImage.setVisibility(View.GONE);
        avatarBox.addView(avatarImage, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        avatarFallback = titleText("", 34, C_INK, true);
        avatarFallback.setGravity(Gravity.CENTER);
        avatarFallback.setBackground(rounded(C_PILL, 48));
        avatarBox.addView(avatarFallback, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(avatarBox, new LinearLayout.LayoutParams(dp(96), dp(96)));
        AvatarUtil.bind(avatarBox, avatarImage, avatarFallback, this, AvatarUtil.ROLE_COMPANION, AppProfile.avatar(this));

        TextView name = titleText(AppProfile.companion(this), 28, Color.WHITE, true);
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        nlp.topMargin = dp(18);
        root.addView(name, nlp);

        statusView = titleText(VoiceCallService.lastStatus(), 15, 0xFFE3D7BF, false);
        statusView.setGravity(Gravity.CENTER);
        statusView.setPadding(dp(8), dp(12), dp(8), 0);
        statusView.setMaxLines(3);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        root.addView(statusView, slp);

        timerView = titleText("00:00", 13, 0xFF93A5B5, false);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        tlp.topMargin = dp(12);
        root.addView(timerView, tlp);

        View spacer = new View(this);
        root.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));

        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        Button unlockBtn = pillButton("解锁", 0x26FFFFFF, Color.WHITE);
        unlockBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { unlock(); }
        });
        LinearLayout.LayoutParams ulp = new LinearLayout.LayoutParams(0, dp(52), 1f);
        ulp.setMargins(0, 0, dp(10), 0);
        btnRow.addView(unlockBtn, ulp);

        muteBtn = pillButton("闭麦", 0x26FFFFFF, Color.WHITE);
        muteBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (!VoiceCallService.isRunning()) return;
                Intent i = new Intent(CallScreenActivity.this, VoiceCallService.class);
                i.setAction(VoiceCallService.ACTION_SET_MUTED);
                i.putExtra(VoiceCallService.EXTRA_MUTED, !VoiceCallService.isMuted());
                startService(i);
            }
        });
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(0, dp(52), 0.85f);
        mlp.setMargins(0, 0, dp(10), 0);
        btnRow.addView(muteBtn, mlp);

        Button hangupBtn = pillButton("挂断", 0xFFE5484D, Color.WHITE);
        hangupBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                Intent i = new Intent(CallScreenActivity.this, VoiceCallService.class);
                i.setAction(VoiceCallService.ACTION_STOP);
                startService(i);
                finish();
            }
        });
        btnRow.addView(hangupBtn, new LinearLayout.LayoutParams(0, dp(52), 1f));
        root.addView(btnRow, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        setContentView(root);
        refreshMuteButton();
        updateTimer();
    }

    private void updateTimer() {
        if (timerView == null) return;
        long start = VoiceCallService.startedAt();
        long ms = start > 0 ? Math.max(0, System.currentTimeMillis() - start) : 0;
        long sec = ms / 1000;
        long h = sec / 3600, m = (sec % 3600) / 60, s = sec % 60;
        timerView.setText(h > 0 ? String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, s) : String.format(java.util.Locale.US, "%02d:%02d", m, s));
    }

    private void unlock() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
            if (km == null || !km.isKeyguardLocked()) { finish(); return; }
            if (Build.VERSION.SDK_INT >= 26) {
                km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                    @Override public void onDismissSucceeded() { finish(); }
                    @Override public void onDismissCancelled() {}
                    @Override public void onDismissError() {}
                });
            }
        } catch (Exception e) {
            finish();
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (!receiverRegistered) {
            IntentFilter f = new IntentFilter(VoiceCallService.ACTION_STATUS);
            IntentFilter f2 = new IntentFilter(Intent.ACTION_USER_PRESENT);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(statusReceiver, f, Context.RECEIVER_NOT_EXPORTED);
                registerReceiver(unlockReceiver, f2, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(statusReceiver, f);
                registerReceiver(unlockReceiver, f2);
            }
            receiverRegistered = true;
        }
        handler.removeCallbacks(timerTask);
        handler.post(timerTask);
    }

    @Override
    protected void onStop() {
        handler.removeCallbacks(timerTask);
        if (receiverRegistered) {
            try { unregisterReceiver(statusReceiver); } catch (Exception ignored) {}
            try { unregisterReceiver(unlockReceiver); } catch (Exception ignored) {}
            receiverRegistered = false;
        }
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
