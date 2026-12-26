package dev.columbina.voice;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.view.animation.AccelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.widget.Button;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import dev.voicecompanion.app.R;

/**
 * 哥伦比娅语音 Android 原生端：底部三个页面（通话 / 聊天 / 我的与设置）。
 * 通话由前台服务 VoiceCallService 独立维持，切页面、切 App、锁屏都不会中断；
 * 聊天页通过服务端 /api/history 与本地 Service 的实时事件展示同一个 DSH 会话的文字；
 * 设置页读写服务端 app-settings.json 的 SnowLuma 风格会话合并策略。
 */
public class MainActivity extends Activity {
    private static final int REQ_PERMS = 4201;
    private static final int REQ_SCAN = 4202;
    private static final String PREFS = "columbina_voice";
    private static final String PREF_LINK = "pairing_link";
    // 不内置任何服务器地址：必须通过扫码/粘贴完整配对链接指定自己的服务器
    private static final String DEFAULT_WS = "";
    private static final String APP_VERSION = VoiceHttp.APP_VERSION;
    private static final int C_BG = 0xFFF7F5F0;
    private static final int C_INK = 0xFF132A3A;
    private static final int C_MUTED = 0xFF8A94A3;
    private static final int C_GOLD = 0xFFD7B36A;
    private static final int C_LINE = 0xFFEAE5DB;
    private static final int C_FIELD = 0xFFF3F0E9;
    private static final int C_PILL = 0xFFF2E6CC;

    // 通话页
    private EditText linkInput;
    private TextView statusView;
    private Button startBtn;
    private Button stopBtn;
    private Button muteBtn;
    private Button scanBtn;
    private View callPage;
    private LinearLayout manualLinkBox;
    private TextView manualToggle;
    private boolean manualLinkOpen = false;
    private String pendingWs;
    private String pendingToken;
    private boolean receiverRegistered;
    private boolean settingsSyncInFlight = false;

    // 导航
    private FrameLayout pageContainer;
    private FrameLayout navBar;
    private View navIndicator;
    private LinearLayout navItems;
    private ImageView[] navIcons;
    private TextView[] navLabels;
    private LinearLayout[] navItemViews;
    private int currentPage = 0;

    private View chatPage;
    private View settingsPage;

    // 聊天页
    private ScrollView chatScroll;
    private LinearLayout chatList;
    private TextView chatStatusView;
    private Button chatRefreshBtn;
    private EditText chatInput;
    private Button chatSendBtn;
    private volatile WebSocket chatWs;
    private final List<ChatItem> chatMessages = new ArrayList<>();
    private boolean chatDraftActive = false;
    private boolean chatLoaded = false;
    private boolean chatPolling = false;
    private boolean chatScrollPending = false;
    private int chatLiveRevision = 0;
    private String historySignature = "";
    private int chatRequestSeq = 0;
    private ChatItem activeAssistantItem = null;
    private TextView activeAssistantTextView = null;
    private String activeAssistantId = "";

    // 设置页
    private TextView personalPairView;
    private TextView personalCallView;
    private TextView personalAppView;
    private TextView profileNameView;
    private TextView avatarFallbackView;
    private ImageView avatarImageView;
    private FrameLayout avatarBoxView;

    private OkHttpClient httpClient;
    private OkHttpClient chatWsClient;
    private OkHttpClient chatHttpClient;
    private final Handler uiHandler = new Handler(Looper.getMainLooper());

    private final Runnable chatPollTask = new Runnable() {
        @Override public void run() {
            if (chatPolling && currentPage == 1 && !chatDraftActive && apiBaseAndToken() != null) refreshChatHistory(false);
            if (chatPolling) uiHandler.postDelayed(this, 4000);
        }
    };

    private final BroadcastReceiver statusReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String s = intent.getStringExtra(VoiceCallService.EXTRA_STATUS);
            if (s != null) applyStatus(s);
        }
    };

    private final BroadcastReceiver chatReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String raw = intent.getStringExtra(VoiceCallService.EXTRA_CHAT_EVENT);
            if (raw == null) return;
            handleChatEvent(raw);
        }
    };

    private static class ChatItem {
        String role;
        String content;
        String liveId;
        ChatItem(String role, String content, String liveId) {
            this.role = role;
            this.content = content;
            this.liveId = liveId == null ? "" : liveId;
        }
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private GradientDrawable rounded(int color, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }

    // ───────────────────────── 生命周期与导航 ─────────────────────────

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        VoiceHttp.init(getApplicationContext());
        AppProfile.ensureDefaults(this);
        cleanupLegacyNotificationChannels();
        try {
            getWindow().setStatusBarColor(C_BG);
            getWindow().setNavigationBarColor(Color.WHITE);
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            getWindow().getDecorView().setSystemUiVisibility(flags);
        } catch (Exception ignored) {}
        httpClient = new OkHttpClient.Builder()
                .connectTimeout(4, TimeUnit.SECONDS)
                .readTimeout(10, TimeUnit.SECONDS)
                .writeTimeout(8, TimeUnit.SECONDS)
                .pingInterval(15, TimeUnit.SECONDS)
                .build();
        // 文字聊天 WebSocket 单独用无读超时的客户端：长回复/DSH 思考超过 10 秒不会被误杀
        chatWsClient = new OkHttpClient.Builder()
                .protocols(java.util.Collections.singletonList(okhttp3.Protocol.HTTP_1_1))
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS)
                .writeTimeout(10, TimeUnit.SECONDS)
                .pingInterval(15, TimeUnit.SECONDS)
                .build();
        // 不依赖 WebSocket 的文字聊天通道：直接 HTTP POST /api/chat（服务端 speak:false，不触发 TTS）
        chatHttpClient = new OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .build();

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);

        pageContainer = new FrameLayout(this);
        root.addView(pageContainer, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        navBar = new FrameLayout(this);
        navBar.setBackgroundColor(Color.WHITE);
        navBar.setElevation(dp(10));

        navIndicator = new View(this);
        navIndicator.setBackground(rounded(C_PILL, 18));
        FrameLayout.LayoutParams pillLp = new FrameLayout.LayoutParams(dp(58), dp(32));
        pillLp.gravity = Gravity.TOP | Gravity.START;
        pillLp.topMargin = dp(8);
        navBar.addView(navIndicator, pillLp);

        navItems = new LinearLayout(this);
        navItems.setOrientation(LinearLayout.HORIZONTAL);
        navItems.setPadding(dp(10), dp(4), dp(10), dp(6));
        navBar.addView(navItems, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        navIcons = new ImageView[3];
        navLabels = new TextView[3];
        navItemViews = new LinearLayout[3];
        String[] navNames = new String[]{"通话", "聊天", "我的"};
        int[] navIconRes = new int[]{R.drawable.ic_tab_call, R.drawable.ic_tab_chat, R.drawable.ic_tab_person};
        for (int i = 0; i < 3; i++) {
            final int pageIndex = i;
            LinearLayout item = new LinearLayout(this);
            item.setOrientation(LinearLayout.VERTICAL);
            item.setGravity(Gravity.CENTER_HORIZONTAL);
            item.setPadding(0, dp(8), 0, 0);
            ImageView icon = new ImageView(this);
            icon.setLayoutParams(new LinearLayout.LayoutParams(dp(24), dp(24)));
            item.addView(icon);
            TextView label = new TextView(this);
            label.setText(navNames[i]);
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            label.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            llp.topMargin = dp(3);
            item.addView(label, llp);
            item.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { selectPage(pageIndex, true); }
            });
            LinearLayout.LayoutParams itemLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f);
            navItems.addView(item, itemLp);
            navItemViews[i] = item;
            navIcons[i] = icon;
            navLabels[i] = label;
        }
        navBar.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            @Override public void onLayoutChange(View v, int left, int top, int right, int bottom, int oldLeft, int oldTop, int oldRight, int oldBottom) {
                if ((right - left) != (oldRight - oldLeft)) positionNavIndicator(currentPage, false);
            }
        });
        root.addView(navBar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(68)));

        setContentView(root);

        callPage = buildCallPage();
        chatPage = buildChatPage();
        settingsPage = buildSettingsPage();
        updateNavStyles(0);
        selectPage(0, false);
        navBar.post(new Runnable() {
            @Override public void run() { positionNavIndicator(currentPage, false); }
        });
    }

    private void positionNavIndicator(final int page, final boolean animate) {
        if (navBar == null || navIndicator == null || navItems == null) return;
        navBar.post(new Runnable() {
            @Override public void run() {
                int w = navItems.getWidth();
                if (w <= 0) return;
                int padL = navItems.getPaddingLeft();
                int padR = navItems.getPaddingRight();
                float itemW = (w - padL - padR) / 3f;
                int pillW = dp(58);
                float target = padL + page * itemW + (itemW - pillW) / 2f;
                FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) navIndicator.getLayoutParams();
                if (lp.width != pillW) { lp.width = pillW; navIndicator.setLayoutParams(lp); }
                navIndicator.animate().cancel();
                if (animate) {
                    navIndicator.animate().translationX(target).setDuration(220).setInterpolator(new DecelerateInterpolator()).start();
                } else {
                    navIndicator.setTranslationX(target);
                }
            }
        });
    }

    private void updateNavStyles(int page) {
        if (navIcons == null) return;
        for (int i = 0; i < navIcons.length; i++) {
            boolean on = i == currentPage;
            navIcons[i].setImageResource(i == 0 ? R.drawable.ic_tab_call : (i == 1 ? R.drawable.ic_tab_chat : R.drawable.ic_tab_person));
            navIcons[i].setColorFilter(on ? C_INK : 0xFF9AA5B1);
            navLabels[i].setTextColor(on ? C_INK : 0xFF9AA5B1);
            navLabels[i].setTypeface(null, on ? Typeface.BOLD : Typeface.NORMAL);
            navItemViews[i].setSelected(on);
        }
    }

    private void selectPage(final int page, boolean animate) {
        if (page < 0 || page > 2) return;
        if (page == currentPage && pageContainer.getChildCount() > 0) return;
        if (page != 1) hideKeyboard();
        currentPage = page;
        pageContainer.removeAllViews();
        View target = page == 0 ? callPage : (page == 1 ? chatPage : settingsPage);
        target.animate().cancel();
        target.setAlpha(animate ? 0f : 1f);
        target.setTranslationY(animate ? dp(10) : 0f);
        pageContainer.addView(target, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        if (animate) {
            target.animate().alpha(1f).translationY(0f).setDuration(220).setInterpolator(new DecelerateInterpolator()).start();
        }
        updateNavStyles(page);
        positionNavIndicator(page, animate);
        if (page == 1) {
            scrollChatToBottom();
            refreshChatHistory(true);
            startChatPolling();
        } else {
            stopChatPolling();
        }
        if (page == 2) {
            refreshPersonalInfo();
        }
    }

    private void hideKeyboard() {
        try {
            View focus = getCurrentFocus();
            if (focus == null) return;
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(focus.getWindowToken(), 0);
            focus.clearFocus();
        } catch (Exception ignored) {}
    }

    /** 本机有未同步的语音策略（未配对/离线时保存的）→ 配对或回到 App 后自动 POST 到服务端。 */
    private void syncPendingSettingsIfNeeded() {
        if (settingsSyncInFlight || !LocalSettings.isPending(this)) return;
        final String[] at = apiBaseAndToken();
        if (at == null) return;
        final String base = at[0];
        final String token = at[1];
        final String payload = LocalSettings.load(this).toString();
        settingsSyncInFlight = true;
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    VoiceHttp.Resp r = VoiceHttp.request("POST", base + "/api/settings", token, payload, 6000, 10000);
                    if (r.code == 200) {
                        try {
                            JSONObject s = new JSONObject(r.body).optJSONObject("settings");
                            if (s != null) LocalSettings.save(getApplicationContext(), s, false);
                        } catch (Exception ignored) {}
                    }
                } catch (Exception ignored) {
                } finally {
                    runOnUiThread(new Runnable() {
                        @Override public void run() { settingsSyncInFlight = false; }
                    });
                }
            }
        }, "voice-settings-sync").start();
    }

    /** 清掉旧版「哥伦比娅语音」通知渠道，避免系统通知设置里还残留旧名字。 */
    private void cleanupLegacyNotificationChannels() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            nm.deleteNotificationChannel("columbina_call");
            nm.deleteNotificationChannel("columbina_voice");
        } catch (Exception ignored) {}
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (!receiverRegistered) {
            IntentFilter f = new IntentFilter(VoiceCallService.ACTION_STATUS);
            IntentFilter f2 = new IntentFilter(VoiceCallService.ACTION_CHAT);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(statusReceiver, f, Context.RECEIVER_NOT_EXPORTED);
                registerReceiver(chatReceiver, f2, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(statusReceiver, f);
                registerReceiver(chatReceiver, f2);
            }
            receiverRegistered = true;
        }
        String last = VoiceCallService.lastStatus();
        applyStatus((last == null || last.isEmpty()) ? "未在通话" : last);
        refreshPersonalInfo();
        syncPendingSettingsIfNeeded();
        if (currentPage == 1) { refreshChatHistory(false); startChatPolling(); }
    }

    @Override
    protected void onStop() {
        stopChatPolling();
        if (receiverRegistered) {
            try { unregisterReceiver(statusReceiver); } catch (Exception ignored) {}
            try { unregisterReceiver(chatReceiver); } catch (Exception ignored) {}
            receiverRegistered = false;
        }
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        stopChatPolling();
        closeChatWs();
        uiHandler.removeCallbacksAndMessages(null);
        try { httpClient.dispatcher().cancelAll(); } catch (Exception ignored) {}
        try { httpClient.dispatcher().executorService().shutdown(); } catch (Exception ignored) {}
        try { httpClient.connectionPool().evictAll(); } catch (Exception ignored) {}
        if (chatWsClient != null) {
            try { chatWsClient.dispatcher().cancelAll(); } catch (Exception ignored) {}
            try { chatWsClient.dispatcher().executorService().shutdown(); } catch (Exception ignored) {}
            try { chatWsClient.connectionPool().evictAll(); } catch (Exception ignored) {}
        }
        if (chatHttpClient != null) {
            try { chatHttpClient.dispatcher().cancelAll(); } catch (Exception ignored) {}
            try { chatHttpClient.dispatcher().executorService().shutdown(); } catch (Exception ignored) {}
            try { chatHttpClient.connectionPool().evictAll(); } catch (Exception ignored) {}
        }
        super.onDestroy();
    }

    private void applyStatus(String s) {
        if (statusView != null) statusView.setText(s);
        boolean running = VoiceCallService.isRunning();
        if (running && chatWs != null) closeChatWs();
        if (startBtn != null) {
            startBtn.setEnabled(!running);
            startBtn.setAlpha(running ? 0.5f : 1f);
        }
        if (stopBtn != null) {
            stopBtn.setEnabled(running);
            stopBtn.setAlpha(running ? 1f : 0.5f);
        }
        if (muteBtn != null) {
            boolean muted = VoiceCallService.isMuted();
            muteBtn.setEnabled(running);
            muteBtn.setAlpha(running ? 1f : 0.5f);
            muteBtn.setText(muted ? "开麦" : "闭麦");
            muteBtn.setTextColor(C_INK);
            muteBtn.setBackground(ripple(muted ? C_GOLD : 0xFFF0ECE3, 16, muted ? 0x44FFFFFF : 0x22132A3A));
        }
        if (scanBtn != null) {
            scanBtn.setEnabled(!running);
            scanBtn.setAlpha(running ? 0.5f : 1f);
        }
        if (personalCallView != null) personalCallView.setText(s);
        if (!running && chatDraftActive && chatWs == null) {
            chatDraftActive = false;
        }
    }

    private TextView titleText(String text, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(null, Typeface.BOLD);
        return t;
    }

    private TextView hintText(String text, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setLineSpacing(dp(2), 1f);
        return t;
    }

    private GradientDrawable strokeBackground(int color, int radiusDp, int strokeColor, int strokeDp) {
        GradientDrawable g = rounded(color, radiusDp);
        g.setStroke(dp(strokeDp), strokeColor);
        return g;
    }

    private RippleDrawable ripple(int color, int radiusDp, int rippleColor) {
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), rounded(color, radiusDp), null);
    }

    private Button pillButton(String text, int bgColor, int textColor, int rippleColor) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setTypeface(null, Typeface.BOLD);
        b.setTextColor(textColor);
        b.setBackground(ripple(bgColor, 16, rippleColor));
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(16), dp(13), dp(16), dp(13));
        b.setStateListAnimator(null);
        return b;
    }

    private Button ghostButton(String text) {
        Button b = pillButton(text, 0xFFF0ECE3, C_INK, 0x22132A3A);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        b.setTypeface(null, Typeface.NORMAL);
        b.setPadding(dp(12), dp(7), dp(12), dp(7));
        return b;
    }

    private LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(18), dp(18), dp(18), dp(18));
        c.setBackground(strokeBackground(Color.WHITE, 18, C_LINE, 1));
        return c;
    }

    private void addToLinear(LinearLayout parent, View child, int topMarginDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(topMarginDp), 0, 0);
        parent.addView(child, lp);
    }

    // ───────────────────────── 通话页 ─────────────────────────

    private View buildCallPage() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(C_BG);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(18), dp(20), dp(24));
        scroll.addView(root);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = titleText("通话", 28, C_INK, true);
        header.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        Button batteryBtn = ghostButton("电池设置");
        batteryBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                try {
                    Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    i.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Exception e) {
                    toast("打不开系统设置");
                }
            }
        });
        header.addView(batteryBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(header);

        LinearLayout statusCard = new LinearLayout(this);
        statusCard.setOrientation(LinearLayout.HORIZONTAL);
        statusCard.setGravity(Gravity.CENTER_VERTICAL);
        statusCard.setPadding(dp(20), dp(20), dp(18), dp(20));
        statusCard.setBackground(rounded(C_INK, 22));
        LinearLayout statusText = new LinearLayout(this);
        statusText.setOrientation(LinearLayout.VERTICAL);
        TextView statusLabel = titleText("当前状态", 11, 0xFFD9C08A, false);
        statusText.addView(statusLabel);

        statusView = new TextView(this);
        statusView.setText("未在通话");
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21);
        statusView.setTextColor(Color.WHITE);
        statusView.setTypeface(null, Typeface.BOLD);
        LinearLayout.LayoutParams statusTextLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        statusTextLp.topMargin = dp(6);
        statusText.addView(statusView, statusTextLp);
        statusCard.addView(statusText, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        ImageView heroIcon = new ImageView(this);
        heroIcon.setImageResource(R.drawable.ic_tab_call);
        heroIcon.setColorFilter(C_GOLD);
        statusCard.addView(heroIcon, new LinearLayout.LayoutParams(dp(26), dp(26)));
        addToLinear(root, statusCard, 18);

        scanBtn = pillButton("扫一扫配对", C_GOLD, C_INK, 0x44FFFFFF);
        scanBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        scanBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (VoiceCallService.isRunning()) {
                    toast("通话中，先挂断");
                    return;
                }
                try {
                    Intent i = new Intent(MainActivity.this, QRScanActivity.class);
                    startActivityForResult(i, REQ_SCAN);
                } catch (Exception e) {
                    toast("打不开扫码页");
                }
            }
        });
        LinearLayout.LayoutParams scanLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(54));
        scanLp.setMargins(0, dp(18), 0, 0);
        root.addView(scanBtn, scanLp);

        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rowLp.setMargins(0, dp(12), 0, 0);
        root.addView(btnRow, rowLp);

        startBtn = pillButton("开始通话", C_INK, Color.WHITE, 0x33FFFFFF);
        startBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { onStartClicked(); }
        });
        LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, dp(50), 1f);
        lp1.setMargins(0, 0, dp(6), 0);
        btnRow.addView(startBtn, lp1);

        muteBtn = pillButton("闭麦", 0xFFF0ECE3, C_INK, 0x22132A3A);
        muteBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        muteBtn.setEnabled(false);
        muteBtn.setAlpha(0.5f);
        muteBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (!VoiceCallService.isRunning()) return;
                boolean next = !VoiceCallService.isMuted();
                Intent i = new Intent(MainActivity.this, VoiceCallService.class);
                i.setAction(VoiceCallService.ACTION_SET_MUTED);
                i.putExtra(VoiceCallService.EXTRA_MUTED, next);
                startService(i);
                applyStatus(next ? "已闭麦" : "已开麦");
            }
        });
        LinearLayout.LayoutParams lpMute = new LinearLayout.LayoutParams(0, dp(50), 0.8f);
        lpMute.setMargins(0, 0, dp(6), 0);
        btnRow.addView(muteBtn, lpMute);

        stopBtn = pillButton("挂断", 0xFFF7E4E2, 0xFFB42318, 0x22B42318);
        stopBtn.setEnabled(false);
        stopBtn.setAlpha(0.5f);
        stopBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (!VoiceCallService.isRunning()) { applyStatus("未在通话"); return; }
                Intent i = new Intent(MainActivity.this, VoiceCallService.class);
                i.setAction(VoiceCallService.ACTION_STOP);
                startService(i);
                statusView.setText("正在挂断…");
            }
        });
        LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(0, dp(50), 0.72f);
        btnRow.addView(stopBtn, lp2);

        manualLinkBox = new LinearLayout(this);
        manualLinkBox.setOrientation(LinearLayout.VERTICAL);
        manualLinkBox.setPadding(dp(12), dp(6), dp(12), dp(6));
        manualLinkBox.setBackground(strokeBackground(C_FIELD, 14, C_LINE, 1));
        linkInput = new EditText(this);
        linkInput.setHint("粘贴配对链接");
        linkInput.setSingleLine(true);
        linkInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        linkInput.setTextColor(C_INK);
        linkInput.setHintTextColor(0xFF9AA5B1);
        linkInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        linkInput.setHorizontallyScrolling(true);
        linkInput.setBackground(null);
        linkInput.setPadding(dp(2), dp(10), dp(2), dp(10));
        manualLinkBox.addView(linkInput, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        linkInput.setText(sp.getString(PREF_LINK, ""));
        manualLinkBox.setVisibility(View.GONE);
        addToLinear(root, manualLinkBox, 12);

        manualToggle = new TextView(this);
        manualToggle.setText("手动输入配对链接");
        manualToggle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        manualToggle.setTextColor(C_MUTED);
        manualToggle.setGravity(Gravity.CENTER);
        manualToggle.setPadding(0, dp(16), 0, dp(8));
        manualToggle.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { toggleManualLink(); }
        });
        root.addView(manualToggle, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return scroll;
    }

    private void toggleManualLink() {
        manualLinkOpen = !manualLinkOpen;
        manualLinkBox.setVisibility(manualLinkOpen ? View.VISIBLE : View.GONE);
        manualToggle.setText(manualLinkOpen ? "收起" : "手动输入配对链接");
        if (manualLinkOpen) {
            manualLinkBox.setAlpha(0f);
            manualLinkBox.animate().alpha(1f).setDuration(160).start();
            linkInput.requestFocus();
        }
    }

    private void onStartClicked() {
        String raw = linkInput.getText() == null ? "" : linkInput.getText().toString();
        connectUsingLink(raw, false);
    }

    private void connectUsingLink(String raw, boolean fromScan) {
        if (VoiceCallService.isRunning()) {
            toast("已经在通话中");
            return;
        }
        String[] parsed = parsePairing(raw);
        if (parsed == null) {
            toast("请扫码或粘贴完整配对链接（含服务器地址）");
            return;
        }
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PREF_LINK, raw.trim()).apply();
        syncPendingSettingsIfNeeded();
        pendingWs = parsed[0];
        pendingToken = parsed[1];
        if (fromScan) {
            applyStatus("扫码成功，正在连接…");
            toast("已配对，正在连接");
        }
        List<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        refreshPersonalInfo();
        if (!need.isEmpty()) {
            requestPermissions(need.toArray(new String[0]), REQ_PERMS);
            return;
        }
        launchVoiceService();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_PERMS) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingWs = null;
            pendingToken = null;
            applyStatus("没有麦克风权限，无法开始通话");
            toast("需要麦克风权限才能通话，请再点一次开始并允许");
            return;
        }
        launchVoiceService();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_SCAN || resultCode != RESULT_OK || data == null) return;
        String text = data.getStringExtra(QRScanActivity.EXTRA_QR_TEXT);
        if (text == null || text.trim().isEmpty()) return;
        if (linkInput != null) linkInput.setText(text.trim());
        connectUsingLink(text, true);
    }

    private void launchVoiceService() {
        if (pendingWs == null || pendingToken == null) return;
        Intent i = new Intent(this, VoiceCallService.class);
        i.setAction(VoiceCallService.ACTION_START);
        i.putExtra(VoiceCallService.EXTRA_WS_URL, pendingWs);
        i.putExtra(VoiceCallService.EXTRA_TOKEN, pendingToken);
        pendingWs = null;
        pendingToken = null;
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        applyStatus("正在启动…");
    }

    // ───────────────────────── 聊天页 ─────────────────────────

    private View buildChatPage() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        root.setPadding(dp(20), dp(18), dp(20), 0);

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(titleText("聊天", 28, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        chatRefreshBtn = ghostButton("刷新");
        chatRefreshBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { refreshChatHistory(true); }
        });
        head.addView(chatRefreshBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(head);

        chatStatusView = hintText("", 12, C_MUTED);
        chatStatusView.setPadding(0, dp(8), 0, dp(4));
        root.addView(chatStatusView);

        chatScroll = new ScrollView(this);
        chatScroll.setFillViewport(true);
        chatList = new LinearLayout(this);
        chatList.setOrientation(LinearLayout.VERTICAL);
        chatList.setPadding(0, dp(4), 0, dp(12));
        chatScroll.addView(chatList);
        root.addView(chatScroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        chatScroll.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            @Override public void onLayoutChange(View v, int left, int top, int right, int bottom, int oldLeft, int oldTop, int oldRight, int oldBottom) {
                scheduleChatScrollToBottomNow();
            }
        });
        chatList.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            @Override public void onLayoutChange(View v, int left, int top, int right, int bottom, int oldLeft, int oldTop, int oldRight, int oldBottom) {
                if (bottom != oldBottom) scheduleChatScrollToBottomNow();
            }
        });

        LinearLayout composer = new LinearLayout(this);
        composer.setOrientation(LinearLayout.HORIZONTAL);
        composer.setGravity(Gravity.CENTER_VERTICAL);
        composer.setPadding(0, dp(4), 0, dp(10));
        chatInput = new EditText(this);
        chatInput.setHint("发消息…");
        chatInput.setHintTextColor(0xFF9AA5B1);
        chatInput.setTextColor(C_INK);
        chatInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        chatInput.setSingleLine(false);
        chatInput.setMaxLines(4);
        chatInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        chatInput.setImeOptions(EditorInfo.IME_ACTION_SEND);
        chatInput.setPadding(dp(14), dp(10), dp(14), dp(10));
        chatInput.setBackground(strokeBackground(Color.WHITE, 20, C_LINE, 1));
        chatInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override public boolean onEditorAction(TextView v, int actionId, android.view.KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_SEND || actionId == EditorInfo.IME_ACTION_DONE
                        || (event != null && event.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER && event.getAction() == android.view.KeyEvent.ACTION_DOWN)) {
                    sendChatText();
                    return true;
                }
                return false;
            }
        });
        composer.addView(chatInput, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        chatSendBtn = pillButton("发送", C_INK, Color.WHITE, 0x33FFFFFF);
        chatSendBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        chatSendBtn.setPadding(dp(16), dp(11), dp(16), dp(11));
        chatSendBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { sendChatText(); }
        });
        LinearLayout.LayoutParams sendLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        sendLp.setMargins(dp(8), 0, 0, 0);
        composer.addView(chatSendBtn, sendLp);
        root.addView(composer, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return root;
    }

    private void closeChatWs() {
        WebSocket old = chatWs;
        chatWs = null;
        if (old != null) {
            try { old.close(1000, "bye"); } catch (Exception ignored) {}
        }
    }

    private String chatWsBase(String httpBase) {
        String b = httpBase;
        if (b.startsWith("https://")) b = "wss://" + b.substring("https://".length());
        else if (b.startsWith("http://")) b = "ws://" + b.substring("http://".length());
        return b.endsWith("/") ? b.substring(0, b.length() - 1) : b;
    }

    private void sendChatText() {
        if (chatInput == null) return;
        String text = chatInput.getText() == null ? "" : chatInput.getText().toString().trim();
        if (text.isEmpty()) return;
        if (text.length() > 2000) {
            chatStatusView.setText("消息太长");
            return;
        }
        if (VoiceCallService.isRunning()) {
            chatInput.setText("");
            chatDraftActive = true;
            chatStatusView.setText("正在想…");
            try {
                Intent i = new Intent(this, VoiceCallService.class);
                i.setAction(VoiceCallService.ACTION_SEND_TEXT);
                i.putExtra(VoiceCallService.EXTRA_TEXT, text);
                startService(i);
            } catch (Exception e) {
                chatDraftActive = false;
                chatStatusView.setText("发送失败：" + messageOf(e));
            }
            return;
        }
        if (apiBaseAndToken() == null) {
            chatStatusView.setText("还没有配对，请先到「通话」页完成配对");
            showUnpairedDialog();
            return;
        }
        chatInput.setText("");
        sendChatViaHttp(text, "android-" + System.currentTimeMillis(), 0);
    }

    private void sendChatViaHttp(final String text, final String msgId, final int attempt) {
        final String[] at = apiBaseAndToken();
        if (at == null) { chatStatusView.setText("还没有配对"); return; }
        final String base = at[0];
        final String token = at[1];
        chatDraftActive = true;
        chatStatusView.setText(attempt == 0 ? "正在发送…" : "网络波动，重试中…");
        JSONObject body = new JSONObject();
        try {
            body.put("text", text);
            body.put("id", msgId);
            body.put("speak", false);
            body.put("async", true);
        } catch (Exception e) { chatDraftActive = false; chatStatusView.setText("发送失败：" + messageOf(e)); return; }
        final String payload = body.toString();
        // 兜底：即使 POST 响应返回慢，也在短时间内解除“发送中”并靠历史轮询显示消息与回复
        uiHandler.postDelayed(new Runnable() {
            @Override public void run() {
                if (isFinishing() || isDestroyed() || currentPage != 1) return;
                if (chatDraftActive) {
                    chatDraftActive = false;
                    chatStatusView.setText("已发送，等待回复…");
                    startChatPolling();
                    refreshChatHistory(false);
                }
            }
        }, 2500L);
        new Thread(new Runnable() {
            @Override public void run() {
                VoiceHttp.Resp resp = null;
                Exception err = null;
                try {
                    resp = VoiceHttp.request("POST", base + "/api/chat", token, payload, 10000, 15000);
                } catch (Exception e) { err = e; }
                final VoiceHttp.Resp fr = resp;
                final Exception fe = err;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        if (fe != null) {
                            if (attempt < 2) {
                                chatDraftActive = true;
                                chatStatusView.setText("网络波动，重试中…");
                                uiHandler.postDelayed(new Runnable() {
                                    @Override public void run() {
                                        if (!isFinishing() && !isDestroyed() && currentPage == 1 && chatDraftActive) {
                                            sendChatViaHttp(text, msgId, attempt + 1);
                                        }
                                    }
                                }, 700L * (attempt + 1));
                                return;
                            }
                            chatDraftActive = false;
                            chatStatusView.setText("发送失败：" + messageOf(fe) + "（点发送重试）");
                            if (chatInput != null && chatInput.getText().toString().trim().isEmpty()) chatInput.setText(text);
                            renderChat();
                            return;
                        }
                        if (fr.code == 200) {
                            try {
                                JSONObject j = new JSONObject(fr.body);
                                if (j.optBoolean("ok", false)) {
                                    chatDraftActive = false;
                                    chatStatusView.setText("");
                                    refreshChatHistory(false);
                                    return;
                                }
                                chatDraftActive = false;
                                chatStatusView.setText("发送失败：" + j.optString("error", "服务返回异常") + "（点发送重试）");
                                if (chatInput != null && chatInput.getText().toString().trim().isEmpty()) chatInput.setText(text);
                                return;
                            } catch (Exception ignored) {}
                        }
                        chatDraftActive = false;
                        chatStatusView.setText("发送失败：" + apiErrorText(fr.body, fr.code) + "（点发送重试）");
                        if (chatInput != null && chatInput.getText().toString().trim().isEmpty()) chatInput.setText(text);
                        renderChat();
                    }
                });
            }
        }, "voice-chat-http").start();
    }

    private void showUnpairedDialog() {
        if (isFinishing() || isDestroyed()) return;
        AppDialog.show(this, "还没有配对",
                "发送聊天前需要先完成配对。请到「通话」页点击「扫一扫配对」，或手动粘贴配对链接。",
                "去通话配对", new Runnable() {
                    @Override public void run() { selectPage(0, true); }
                }, "取消");
    }

    private void showNoticeDialog(String title, String message) {
        if (isFinishing() || isDestroyed()) return;
        AppDialog.show(this, title, message, "知道了", null, null);
    }

    private void sendChatViaInfoWs(final String text) {
        sendChatViaInfoWs(text, 0);
    }

    private void sendChatViaInfoWs(final String text, final int attempt) {
        final String[] at = apiBaseAndToken();
        if (at == null) { chatStatusView.setText("还没有配对"); return; }
        final String wsUrl;
        try { wsUrl = chatWsBase(at[0]) + "/ws"; } catch (Exception e) { chatStatusView.setText("配对地址无效"); return; }
        final String token = at[1];
        final String msgId = "android-" + System.currentTimeMillis();
        closeChatWs();
        chatDraftActive = true;
        chatStatusView.setText("正在想…");
        Request req;
        try { req = new Request.Builder().url(wsUrl).build(); }
        catch (Exception e) { chatDraftActive = false; chatStatusView.setText("发送失败：" + messageOf(e)); return; }
        final boolean[] chatSent = new boolean[]{false};
        final boolean[] gotUserMessage = new boolean[]{false};
        final boolean[] gotAssistant = new boolean[]{false};
        final WebSocket ws = chatWsClient.newWebSocket(req, new WebSocketListener() {
            @Override public void onOpen(WebSocket webSocket, Response response) {
                try {
                    JSONObject hello = new JSONObject();
                    hello.put("type", "hello");
                    hello.put("token", token);
                    hello.put("mode", "info");
                    hello.put("clientId", "android-chat");
                    webSocket.send(hello.toString());
                } catch (Exception ignored) {}
            }
            @Override public void onMessage(final WebSocket webSocket, final String raw) {
                if (webSocket != chatWs) return;
                final String type;
                try { type = new JSONObject(raw).optString("type", ""); } catch (Exception e) { return; }
                if ("user_message".equals(type)) gotUserMessage[0] = true;
                if ("assistant_delta".equals(type) || "assistant_done".equals(type) || "reply_end".equals(type)) gotAssistant[0] = true;
                if ("hello_ok".equals(type)) {
                    try {
                        JSONObject chat = new JSONObject();
                        chat.put("type", "chat");
                        chat.put("speak", false);
                        chat.put("text", text);
                        chat.put("id", msgId);
                        webSocket.send(chat.toString());
                        chatSent[0] = true;
                    } catch (Exception ignored) {}
                    return;
                }
                if ("auth_error".equals(type)) {
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webSocket != chatWs) return;
                            chatWs = null;
                            chatDraftActive = false;
                            chatStatusView.setText("配对失败，请重新到「通话」页配对");
                            if (chatInput != null && chatInput.getText().toString().trim().isEmpty()) chatInput.setText(text);
                            try { webSocket.close(1000, "auth error"); } catch (Exception ignored) {}
                            renderChat();
                            showNoticeDialog("配对失败", "配对码无效或已过期，请回到「通话」页重新扫码配对。");
                        }
                    });
                    return;
                }
                if ("user_message".equals(type) || "assistant_delta".equals(type) || "assistant_done".equals(type)
                        || "reply_end".equals(type) || "error".equals(type) || "interrupted".equals(type) || "asr_final".equals(type)) {
                    final boolean terminal = "reply_end".equals(type) || "error".equals(type);
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webSocket != chatWs) return;
                            handleChatEvent(raw);
                            if (terminal) {
                                chatWs = null;
                                try { webSocket.close(1000, "done"); } catch (Exception ignored) {}
                            }
                        }
                    });
                }
            }
            @Override public void onFailure(final WebSocket webSocket, final Throwable t, Response response) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (webSocket != chatWs) return;
                        chatWs = null;
                        if (!gotAssistant[0] && attempt < 2 && !isFinishing() && !isDestroyed()) {
                            // 连接在发出消息前/还没收到回复时被重置（常见于公网中转或手机网络抖动）：
                            // send() 只是入队，不等于服务端收到；只要还没开始回话就自动重连重发，不弹窗
                            chatStatusView.setText("网络波动，重试中…");
                            uiHandler.postDelayed(new Runnable() {
                                @Override public void run() {
                                    if (!isFinishing() && !isDestroyed() && currentPage == 1 && chatDraftActive && chatWs == null) {
                                        sendChatViaInfoWs(text, attempt + 1);
                                    }
                                }
                            }, 600L * (attempt + 1));
                            return;
                        }
                        if (gotAssistant[0]) {
                            // 已经收到回复片段：不要重发造成重复消息，改为拉取历史确认真实结果
                            chatStatusView.setText("连接波动，正在同步回复…");
                            chatDraftActive = false;
                            renderChat();
                            refreshChatHistory(true);
                            return;
                        }
                        chatDraftActive = false;
                        chatStatusView.setText("发送失败：" + messageOf(t) + "（点发送重试）");
                        if (chatInput != null && chatInput.getText().toString().trim().isEmpty()) chatInput.setText(text);
                        renderChat();
                    }
                });
            }
            @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (webSocket == chatWs) {
                            chatWs = null;
                            if (chatDraftActive) {
                                chatDraftActive = false;
                                chatStatusView.setText("连接断开");
                            }
                        }
                    }
                });
            }
        });
        chatWs = ws;
    }

    private void startChatPolling() {
        if (chatPolling) return;
        chatPolling = true;
        uiHandler.removeCallbacks(chatPollTask);
        uiHandler.postDelayed(chatPollTask, 4500);
    }

    private void stopChatPolling() {
        chatPolling = false;
        uiHandler.removeCallbacks(chatPollTask);
    }

    private GradientDrawable bubbleBackground(int color, int strokeColor) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(18));
        if (strokeColor != 0) g.setStroke(dp(1), strokeColor);
        return g;
    }

    private void appendChatBubble(ChatItem item) {
        if (item == null || item.content == null) return;
        boolean isUser = "user".equals(item.role);
        boolean isError = "error".equals(item.role);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(isUser ? (Gravity.END | Gravity.CENTER_VERTICAL) : (isError ? Gravity.CENTER_HORIZONTAL : (Gravity.START | Gravity.CENTER_VERTICAL)));
        LinearLayout bubbleBox = new LinearLayout(this);
        bubbleBox.setOrientation(LinearLayout.VERTICAL);
        TextView tv = new TextView(this);
        tv.setText(item.content);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, isError ? 12 : 15);
        tv.setLineSpacing(dp(4), 1f);
        tv.setTextIsSelectable(true);
        tv.setPadding(dp(14), dp(11), dp(14), dp(11));
        int maxBubble = Math.max(dp(140), getResources().getDisplayMetrics().widthPixels - dp(116));
        if (isUser) {
            tv.setTextColor(Color.WHITE);
            tv.setBackground(bubbleBackground(C_INK, 0));
            tv.setMaxWidth(maxBubble);
        } else if (isError) {
            tv.setTextColor(0xFF9B1C1C);
            tv.setBackground(bubbleBackground(0xFFFFE8E8, 0xFFFFC9C9));
            tv.setMaxWidth((int) (getResources().getDisplayMetrics().widthPixels * 0.84));
        } else {
            tv.setTextColor(C_INK);
            tv.setBackground(bubbleBackground(Color.WHITE, C_LINE));
            tv.setMaxWidth(maxBubble);
        }
        bubbleBox.addView(tv);
        if (isError) {
            row.addView(bubbleBox, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        } else if (isUser) {
            row.addView(bubbleBox, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            row.addView(spaceView(dp(8)));
            row.addView(makeChatAvatar(AvatarUtil.ROLE_USER, dp(34), userAvatarChar()));
        } else {
            row.addView(makeChatAvatar(AvatarUtil.ROLE_COMPANION, dp(34), AppProfile.avatar(this)));
            row.addView(spaceView(dp(8)));
            row.addView(bubbleBox, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        }
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rowLp.setMargins(0, dp(8), 0, 0);
        chatList.addView(row, rowLp);
        if (!isUser && !isError && activeAssistantItem == item && activeAssistantId.equals(item.liveId)) {
            activeAssistantTextView = tv;
        } else if (activeAssistantItem == null) {
            activeAssistantTextView = null;
        }
    }

    private View spaceView(int px) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(px, 1));
        return v;
    }

    private String userAvatarChar() {
        String user = AppProfile.user(this);
        if (user == null || user.isEmpty()) return "我";
        int cp = user.codePointAt(0);
        return new String(Character.toChars(cp));
    }

    private FrameLayout makeChatAvatar(String role, int sizePx, String fallbackChar) {
        FrameLayout box = new FrameLayout(this);
        ImageView iv = new ImageView(this);
        iv.setVisibility(View.GONE);
        box.addView(iv, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        TextView fb = new TextView(this);
        fb.setGravity(Gravity.CENTER);
        fb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        fb.setTypeface(null, Typeface.BOLD);
        fb.setTextColor(C_INK);
        fb.setBackground(rounded(C_PILL, 17));
        box.addView(fb, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        AvatarUtil.bind(box, iv, fb, this, role, fallbackChar);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(sizePx, sizePx);
        box.setLayoutParams(lp);
        return box;
    }

    private void renderChat() {
        if (chatList == null) return;
        activeAssistantTextView = null;
        chatList.removeAllViews();
        int shown = 0;
        for (ChatItem item : chatMessages) {
            if (item == null || item.content == null || item.content.trim().isEmpty()) continue;
            appendChatBubble(item);
            shown++;
        }
        if (shown == 0) {
            TextView empty = hintText("还没有聊天记录", 14, C_MUTED);
            empty.setGravity(Gravity.CENTER_HORIZONTAL);
            empty.setPadding(dp(18), dp(60), dp(18), dp(30));
            chatList.addView(empty, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        }
        scrollChatToBottom();
    }

    private void scrollChatToBottom() {
        if (chatScroll == null || chatList == null) return;
        chatScrollPending = true;
        chatScroll.post(new Runnable() {
            @Override public void run() {
                scrollChatToBottomNow();
            }
        });
        // Layout can finish after the posted pass (new bubbles, status line or
        // re-attaching the page). The layout listeners above also catch later
        // height changes; this delayed pass covers an unchanged-bounds reattach.
        final int[] tries = new int[] {0};
        chatScroll.postDelayed(new Runnable() {
            @Override public void run() {
                if (scrollChatToBottomNow()) {
                    chatScrollPending = false;
                } else if (tries[0]++ < 20) {
                    chatScroll.postDelayed(this, 16);
                } else {
                    chatScrollPending = false;
                }
            }
        }, 64);
    }

    private void scheduleChatScrollToBottomNow() {
        if (!chatScrollPending || chatScroll == null || chatList == null) return;
        chatScroll.post(new Runnable() {
            @Override public void run() {
                scrollChatToBottomNow();
            }
        });
    }

    private boolean scrollChatToBottomNow() {
        if (chatScroll == null || chatList == null) return false;
        int viewport = chatScroll.getHeight() - chatScroll.getPaddingTop() - chatScroll.getPaddingBottom();
        int content = chatList.getHeight();
        if (viewport <= 0 || content <= 0) return false;
        try {
            chatScroll.scrollTo(0, Math.max(0, content - viewport));
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private String[] apiBaseAndToken() {
        String raw = "";
        if (linkInput != null && linkInput.getText() != null) raw = linkInput.getText().toString();
        if (raw == null || raw.trim().isEmpty()) {
            try { raw = getSharedPreferences(PREFS, MODE_PRIVATE).getString(PREF_LINK, ""); } catch (Exception ignored) {}
        }
        String[] parsed = parsePairing(raw);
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

    private String messageOf(Throwable e) {
        String m = e == null ? "" : String.valueOf(e.getMessage());
        return m.isEmpty() ? (e == null ? "未知错误" : e.getClass().getSimpleName()) : m;
    }

    private String apiErrorText(String body, int code) {
        try {
            JSONObject j = new JSONObject(body == null ? "" : body);
            String e = j.optString("error", "");
            if (!e.isEmpty()) return e;
            String msg = j.optString("message", "");
            if (!msg.isEmpty()) return msg;
        } catch (Exception ignored) {}
        return "HTTP " + code;
    }

    private static String historySignatureOf(List<ChatItem> list) {
        StringBuilder sb = new StringBuilder();
        sb.append(list.size());
        for (ChatItem it : list) {
            sb.append('|').append(it.role).append(':').append(it.content == null ? 0 : it.content.hashCode());
        }
        return sb.toString();
    }

    private void refreshChatHistory(boolean userAction) {
        refreshChatHistory(userAction, 0);
    }

    private void refreshChatHistory(final boolean userAction, final int attempt) {
        if (chatStatusView == null) return;
        final int seq = ++chatRequestSeq;
        final String[] at = apiBaseAndToken();
        if (at == null) {
            chatMessages.clear();
            chatLoaded = false;
            historySignature = "";
            chatDraftActive = false;
            activeAssistantItem = null;
            activeAssistantId = "";
            chatStatusView.setText("还没有配对");
            renderChat();
            return;
        }
        final int liveRevAtStart = chatLiveRevision;
        if (userAction) chatStatusView.setText("加载中…");
        final String base = at[0];
        final String token = at[1];
        new Thread(new Runnable() {
            @Override public void run() {
                VoiceHttp.Resp resp = null;
                Exception err = null;
                try {
                    resp = VoiceHttp.request("GET", base + "/api/history", token, null, 8000, 15000);
                } catch (Exception e) { err = e; }
                final VoiceHttp.Resp fr = resp;
                final Exception fe = err;
                final int respCode = fr == null ? 0 : fr.code;
                final String respBody = fr == null ? "" : fr.body;
                final List<ChatItem> parsed = new ArrayList<>();
                boolean ok = false;
                if (respCode == 200) {
                    try {
                        JSONObject j = new JSONObject(respBody);
                        JSONArray arr = j.optJSONArray("messages");
                        if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject m = arr.optJSONObject(i);
                                if (m == null) continue;
                                String role = m.optString("role", "");
                                String content = m.optString("content", "");
                                if (("user".equals(role) || "assistant".equals(role)) && !content.trim().isEmpty()) {
                                    parsed.add(new ChatItem(role, content, ""));
                                }
                            }
                            ok = true;
                        }
                    } catch (Exception ignored) {}
                }
                final boolean good = ok;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed() || seq != chatRequestSeq) return;
                        if (fe != null) {
                            if (attempt < 1) {
                                if (userAction) chatStatusView.setText("网络波动，重试中…");
                                uiHandler.postDelayed(new Runnable() {
                                    @Override public void run() {
                                        if (!isFinishing() && !isDestroyed() && currentPage == 1 && seq == chatRequestSeq) {
                                            refreshChatHistory(userAction, attempt + 1);
                                        }
                                    }
                                }, 450);
                                return;
                            }
                            if (userAction) chatStatusView.setText("读取失败：" + messageOf(fe));
                            else if (!chatLoaded) chatStatusView.setText("读取失败：" + messageOf(fe));
                            if (!chatLoaded) renderChat();
                            return;
                        }
                        if (chatLiveRevision != liveRevAtStart) return;
                        if (chatDraftActive && !userAction) return;
                        if (!good) {
                            chatStatusView.setText("读取失败：" + apiErrorText(respBody, respCode));
                            if (!chatLoaded) renderChat();
                            return;
                        }
                        if (parsed.size() > 400) parsed.subList(0, parsed.size() - 400).clear();
                        String sig = historySignatureOf(parsed);
                        boolean same = chatLoaded && !userAction && sig.equals(historySignature);
                        if (same) return;
                        chatMessages.clear();
                        chatMessages.addAll(parsed);
                        historySignature = sig;
                        chatLoaded = true;
                        chatDraftActive = false;
                        activeAssistantItem = null;
                        activeAssistantTextView = null;
                        activeAssistantId = "";
                        chatStatusView.setText("");
                        renderChat();
                    }
                });
            }
        }, "voice-history").start();
    }

    private void handleChatEvent(String raw) {
        try {
            JSONObject o = new JSONObject(raw);
            String type = o.optString("type", "");
            String id = o.optString("id", "");
            if ("asr_final".equals(type)) {
                String t = o.optString("text", "");
                if (!t.trim().isEmpty() && currentPage == 1) chatStatusView.setText("听到：" + t);
                return;
            }
            if ("user_message".equals(type) || "assistant_delta".equals(type) || "assistant_done".equals(type)
                    || "reply_end".equals(type) || "error".equals(type) || "interrupted".equals(type)) {
                chatLiveRevision++;
            }
            if ("user_message".equals(type)) {
                String text = o.optString("text", "").trim();
                if (text.isEmpty()) return;
                chatMessages.add(new ChatItem("user", text, ""));
                chatDraftActive = true;
                activeAssistantItem = null;
                activeAssistantTextView = null;
                activeAssistantId = "";
                if (currentPage == 1) {
                    chatStatusView.setText("正在想…");
                    renderChat();
                }
                return;
            }
            if ("assistant_delta".equals(type)) {
                String delta = o.optString("delta", "");
                if (delta.isEmpty()) return;
                chatDraftActive = true;
                if (activeAssistantItem == null || !id.equals(activeAssistantId)) {
                    activeAssistantId = id;
                    activeAssistantItem = new ChatItem("assistant", delta, id);
                    chatMessages.add(activeAssistantItem);
                    if (currentPage == 1) {
                        chatStatusView.setText("正在回复…");
                        renderChat();
                    }
                } else {
                    activeAssistantItem.content += delta;
                    if (currentPage == 1) {
                        chatStatusView.setText("正在回复…");
                        if (activeAssistantTextView != null) {
                            activeAssistantTextView.setText(activeAssistantItem.content);
                            scrollChatToBottom();
                        } else {
                            renderChat();
                        }
                    }
                }
                return;
            }
            if ("assistant_done".equals(type)) {
                String text = o.optString("text", "");
                if (activeAssistantItem != null && id.equals(activeAssistantId)) {
                    if (!text.isEmpty()) {
                        activeAssistantItem.content = text;
                        if (activeAssistantTextView != null) activeAssistantTextView.setText(text);
                        if (currentPage == 1) scrollChatToBottom();
                    }
                } else if (!text.trim().isEmpty()) {
                    ChatItem item = new ChatItem("assistant", text, id);
                    chatMessages.add(item);
                    if (currentPage == 1) renderChat();
                }
                return;
            }
            if ("reply_end".equals(type)) {
                chatDraftActive = false;
                activeAssistantItem = null;
                activeAssistantTextView = null;
                activeAssistantId = "";
                if (currentPage == 1) {
                    chatStatusView.setText("");
                    uiHandler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (currentPage == 1) refreshChatHistory(false);
                        }
                    }, 300);
                }
                return;
            }
            if ("error".equals(type)) {
                String msg = o.optString("message", "出错了");
                chatMessages.add(new ChatItem("error", "出错了：" + msg, ""));
                chatDraftActive = false;
                activeAssistantItem = null;
                activeAssistantTextView = null;
                activeAssistantId = "";
                if (currentPage == 1) {
                    chatStatusView.setText("出错：" + msg);
                    renderChat();
                    toast("发送失败：" + msg);
                }
                return;
            }
            if ("interrupted".equals(type)) {
                chatDraftActive = false;
                activeAssistantItem = null;
                activeAssistantTextView = null;
                activeAssistantId = "";
                if (currentPage == 1) chatStatusView.setText("已打断");
            }
        } catch (Exception ignored) {}
    }

    // ───────────────────────── 我的与设置页 ─────────────────────────

    private View buildSettingsPage() {
        LinearLayout outer = new LinearLayout(this);
        outer.setOrientation(LinearLayout.VERTICAL);
        outer.setBackgroundColor(C_BG);
        outer.setPadding(dp(20), dp(18), dp(20), 0);
        outer.addView(titleText("我的", 28, C_INK, true));

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, dp(6), 0, dp(24));
        scroll.addView(content);
        outer.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout profileCard = card();
        profileCard.setOrientation(LinearLayout.HORIZONTAL);
        profileCard.setGravity(Gravity.CENTER_VERTICAL);
        profileCard.setPadding(dp(18), dp(16), dp(18), dp(16));
        profileCard.setBackground(new RippleDrawable(ColorStateList.valueOf(0x14132A3A), strokeBackground(Color.WHITE, 18, C_LINE, 1), null));
        profileCard.setClickable(true);
        profileCard.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { openProfileEdit(); }
        });
        avatarBoxView = new FrameLayout(this);
        avatarImageView = new ImageView(this);
        avatarImageView.setVisibility(View.GONE);
        avatarBoxView.addView(avatarImageView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        avatarFallbackView = new TextView(this);
        avatarFallbackView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21);
        avatarFallbackView.setTypeface(null, Typeface.BOLD);
        avatarFallbackView.setTextColor(C_INK);
        avatarFallbackView.setGravity(Gravity.CENTER);
        avatarFallbackView.setBackground(rounded(C_PILL, 26));
        avatarBoxView.addView(avatarFallbackView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        profileCard.addView(avatarBoxView, new LinearLayout.LayoutParams(dp(52), dp(52)));
        LinearLayout nameBox = new LinearLayout(this);
        nameBox.setOrientation(LinearLayout.VERTICAL);
        nameBox.setPadding(dp(14), 0, 0, 0);
        profileNameView = titleText(AppProfile.companion(this), 20, C_INK, true);
        profileNameView.setSingleLine(true);
        nameBox.addView(profileNameView);
        personalAppView = hintText("", 12, C_MUTED);
        personalAppView.setPadding(0, dp(4), 0, 0);
        nameBox.addView(personalAppView);
        profileCard.addView(nameBox, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        profileCard.addView(hintText("编辑 ›", 12, C_MUTED));
        addToLinear(content, profileCard, 14);

        LinearLayout infoCard = card();
        infoCard.setPadding(dp(18), dp(12), dp(18), dp(12));
        LinearLayout callRow = new LinearLayout(this);
        callRow.setOrientation(LinearLayout.HORIZONTAL);
        callRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView callLabel = hintText("通话状态", 13, C_MUTED);
        callRow.addView(callLabel, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        personalCallView = hintText("未在通话", 13, C_INK);
        personalCallView.setGravity(Gravity.END);
        callRow.addView(personalCallView);
        infoCard.addView(callRow, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(40)));
        View divider = new View(this);
        divider.setBackgroundColor(C_LINE);
        infoCard.addView(divider, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1)));
        LinearLayout pairRow = new LinearLayout(this);
        pairRow.setOrientation(LinearLayout.HORIZONTAL);
        pairRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView pairLabel = hintText("配对服务器", 13, C_MUTED);
        pairRow.addView(pairLabel, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        personalPairView = hintText("未配对", 13, C_INK);
        personalPairView.setGravity(Gravity.END);
        pairRow.addView(personalPairView, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        infoCard.addView(pairRow, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(40)));
        addToLinear(content, infoCard, 12);

        LinearLayout settingsCard = new LinearLayout(this);
        settingsCard.setOrientation(LinearLayout.HORIZONTAL);
        settingsCard.setGravity(Gravity.CENTER_VERTICAL);
        settingsCard.setPadding(dp(18), dp(16), dp(18), dp(16));
        settingsCard.setBackground(new RippleDrawable(ColorStateList.valueOf(0x14132A3A), strokeBackground(Color.WHITE, 18, C_LINE, 1), null));
        settingsCard.setClickable(true);
        settingsCard.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { openSettings(); }
        });
        settingsCard.addView(titleText("设置", 15, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        settingsCard.addView(hintText("›", 22, C_MUTED));
        addToLinear(content, settingsCard, 12);

        LinearLayout diagCard = new LinearLayout(this);
        diagCard.setOrientation(LinearLayout.HORIZONTAL);
        diagCard.setGravity(Gravity.CENTER_VERTICAL);
        diagCard.setPadding(dp(18), dp(16), dp(18), dp(16));
        diagCard.setBackground(new RippleDrawable(ColorStateList.valueOf(0x14132A3A), strokeBackground(Color.WHITE, 18, C_LINE, 1), null));
        diagCard.setClickable(true);
        diagCard.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { runNetDiag(); }
        });
        diagCard.addView(titleText("网络诊断", 15, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        diagCard.addView(hintText("›", 22, C_MUTED));
        addToLinear(content, diagCard, 12);

        LinearLayout audioCard = new LinearLayout(this);
        audioCard.setOrientation(LinearLayout.HORIZONTAL);
        audioCard.setGravity(Gravity.CENTER_VERTICAL);
        audioCard.setPadding(dp(18), dp(16), dp(18), dp(16));
        audioCard.setBackground(new RippleDrawable(ColorStateList.valueOf(0x14132A3A), strokeBackground(Color.WHITE, 18, C_LINE, 1), null));
        audioCard.setClickable(true);
        audioCard.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { openAudioDevices(); }
        });
        audioCard.addView(titleText("声音设备（输入 / 输出）", 15, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        audioCard.addView(hintText("›", 22, C_MUTED));
        addToLinear(content, audioCard, 12);

        refreshPersonalInfo();
        return outer;
    }

    private void runNetDiag() {
        final String[] at = apiBaseAndToken();
        final String base = at == null ? null : at[0];
        final String token = at == null ? null : at[1];
        toast("正在诊断…");
        new Thread(new Runnable() {
            @Override public void run() {
                final String report = NetDiag.run(getApplicationContext(), base, token) + "\n" + probeWebView(base);
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        try {
                            android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                            if (cm != null) cm.setPrimaryClip(android.content.ClipData.newPlainText("网络诊断", report));
                            toast("诊断结果已复制");
                        } catch (Exception ignored) {}
                        AppDialog.show(MainActivity.this, "网络诊断", report, "知道了", null, null);
                    }
                });
            }
        }, "voice-net-diag").start();
    }

    /** 对照测试：系统 WebView（Chromium 网络栈）能否加载同一个 HTTPS 地址。 */
    private String probeWebView(final String base) {
        if (base == null || base.isEmpty()) return "WebView：未配对";
        final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        final String[] out = new String[]{"WebView 加载：超时"};
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (isFinishing() || isDestroyed()) { latch.countDown(); return; }
                try {
                    final android.webkit.WebView wv = new android.webkit.WebView(MainActivity.this);
                    wv.getSettings().setJavaScriptEnabled(false);
                    wv.setWebViewClient(new android.webkit.WebViewClient() {
                        @Override public void onPageFinished(final android.webkit.WebView view, String url) {
                            out[0] = "WebView 加载：OK " + url;
                            latch.countDown();
                            view.postDelayed(new Runnable() {
                                @Override public void run() {
                                    try { view.stopLoading(); view.destroy(); } catch (Exception ignored) {}
                                }
                            }, 800);
                        }
                        @Override public void onReceivedError(android.webkit.WebView view, android.webkit.WebResourceRequest request, android.webkit.WebResourceError error) {
                            if (request == null || request.isForMainFrame()) {
                                out[0] = "WebView 加载：失败 " + error.getErrorCode() + " " + error.getDescription();
                                latch.countDown();
                            }
                        }
                    });
                    wv.loadUrl(base + "/api/health");
                } catch (Throwable e) {
                    out[0] = "WebView 加载：失败 " + e.getClass().getSimpleName() + " " + e.getMessage();
                    latch.countDown();
                }
            }
        });
        try { latch.await(12, TimeUnit.SECONDS); } catch (InterruptedException ignored) {}
        return out[0];
    }

    private void openProfileEdit() {
        startActivity(new Intent(this, ProfileEditActivity.class));
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }

    private void openSettings() {
        startActivity(new Intent(this, SettingsActivity.class));
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }

    private void openAudioDevices() {
        startActivity(new Intent(this, AudioDevicesActivity.class));
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }

    private void refreshPersonalInfo() {
        if (personalAppView == null) return;
        personalAppView.setText(AppProfile.user(this) + "  ·  v" + APP_VERSION);
        if (profileNameView != null) {
            String name = AppProfile.companion(this);
            profileNameView.setText(name);
        }
        if (avatarBoxView != null && avatarImageView != null && avatarFallbackView != null) {
            AvatarUtil.bind(avatarBoxView, avatarImageView, avatarFallbackView, this, AvatarUtil.ROLE_COMPANION, AppProfile.avatar(this));
        }
        String raw = "";
        if (linkInput != null && linkInput.getText() != null) raw = linkInput.getText().toString();
        String[] parsed = parsePairing(raw);
        String host = "未配对";
        if (parsed != null) {
            try {
                String h = new URI(parsed[0]).getHost();
                if (h != null && !h.isEmpty()) host = h;
            } catch (Exception ignored) {}
        }
        personalPairView.setText(host);
        String st = VoiceCallService.lastStatus();
        personalCallView.setText((st == null || st.isEmpty()) ? "未在通话" : st);
    }

    // ───────────────────────── 配对解析 ─────────────────────────

    /**
     * 接受整条配对链接 https://host/#t=TOKEN；App 不内置默认服务器，只填 token 不再接受。
     * 返回 [wsUrl, token]；无效返回 null。
     */
    static String[] parsePairing(String input) {
        if (input == null) return null;
        String s = input.trim();
        if (s.isEmpty()) return null;
        if (s.contains("#t=")) {
            int idx = s.indexOf("#t=");
            String token = s.substring(idx + 3).trim();
            if (token.isEmpty()) return null;
            try { token = URLDecoder.decode(token, "UTF-8"); } catch (Exception ignored) {}
            try {
                URI u = new URI(s.substring(0, idx));
                String host = u.getHost();
                if (host == null || host.isEmpty()) return null;
                String scheme = "https".equalsIgnoreCase(u.getScheme()) ? "wss" : "ws";
                int port = u.getPort();
                String path = u.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) path = "/ws";
                else if (path.endsWith("/")) path = path + "ws";
                String ws = scheme + "://" + host + (port > 0 ? ":" + port : "") + path;
                return new String[]{ws, token};
            } catch (Exception e) {
                return null;
            }
        }
        if (!DEFAULT_WS.isEmpty() && s.matches("[A-Za-z0-9_-]{16,128}")) return new String[]{DEFAULT_WS, s};
        return null;
    }
}
