package dev.columbina.voice;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayDeque;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import dev.voicecompanion.app.R;

/**
 * 通话前台服务：AudioRecord(16k PCM16 单声道) → 二进制 WebSocket 帧 → 服务端 VAD/ASR/LLM/TTS；
 * 返回的 MP3 逐句解码后用 MediaPlayer 播放；屏幕关闭或切到其它 App 仍由前台服务维持。
 * 只在用户点击开始后运行；通知栏常驻，可随时挂断。
 */
public class VoiceCallService extends Service {
    public static final String ACTION_START = "dev.columbina.voice.ACTION_START";
    public static final String ACTION_STOP = "dev.columbina.voice.ACTION_STOP";
    public static final String ACTION_STATUS = "dev.columbina.voice.ACTION_STATUS";
    public static final String ACTION_CHAT = "dev.columbina.voice.ACTION_CHAT";
    public static final String ACTION_SEND_TEXT = "dev.columbina.voice.ACTION_SEND_TEXT";
    public static final String ACTION_SET_MUTED = "dev.columbina.voice.ACTION_SET_MUTED";
    public static final String EXTRA_STATUS = "status";
    public static final String EXTRA_CHAT_EVENT = "chat_event";
    public static final String EXTRA_TEXT = "text";
    public static final String EXTRA_WS_URL = "wsUrl";
    public static final String EXTRA_TOKEN = "token";
    public static final String EXTRA_MUTED = "muted";

    private static final String CHANNEL_ID = "voice_companion_call_v2";
    private static final int NOTIF_ID = 4201;
    private static final int SAMPLE_RATE = 16000;

    private static volatile boolean sRunning = false;
    private static volatile String sLastStatus = "未在通话";
    private static volatile long sStartedAt = 0;
    private static volatile boolean sMuted = false;
    private long lastReplyStatusAt = 0;

    public static boolean isRunning() { return sRunning; }
    public static String lastStatus() { return sLastStatus; }
    public static long startedAt() { return sStartedAt; }
    public static boolean isMuted() { return sMuted; }

    private WebCallSocket callSocket;
    private WebCallSocket webSocket;
    private volatile boolean authed = false;
    private volatile boolean callStarted = false;
    private volatile boolean micRunning = false;
    private volatile boolean stopping = false;
    private volatile AudioRecord recorder;
    private Thread micThread;
    private String wsUrl;
    private String token;
    private Handler mainHandler;
    private PowerManager.WakeLock wakeLock;
    private MediaPlayer player;
    private static final class PlayChunk {
        final byte[] data;
        final String mime;
        PlayChunk(byte[] data, String mime) { this.data = data; this.mime = mime == null ? "" : mime; }
    }
    private final ArrayDeque<PlayChunk> playQueue = new ArrayDeque<>();
    private File tmpAudioFile;
    private boolean screenReceiverRegistered = false;

    private final BroadcastReceiver screenOffReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null || !Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) return;
            if (!sRunning) return;
            mainHandler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (sRunning) {
                        try { notifyForeground(sLastStatus); } catch (Exception ignored) {}
                    }
                }
            }, 450);
        }
    };

    private final Runnable reconnectRunnable = new Runnable() {
        @Override public void run() {
            if (sRunning && !stopping) connect();
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        mainHandler = new Handler(Looper.getMainLooper());
        tmpAudioFile = new File(getCacheDir(), "voice_play.mp3");
        createChannel();
        try {
            IntentFilter sf = new IntentFilter(Intent.ACTION_SCREEN_OFF);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOffReceiver, sf, Context.RECEIVER_EXPORTED);
            else registerReceiver(screenOffReceiver, sf);
            screenReceiverRegistered = true;
        } catch (Exception ignored) {}
        callSocket = new WebCallSocket(getApplicationContext());
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "语音通话", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("通话状态、锁屏显示与挂断");
        ch.setShowBadge(false);
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
        try { nm.deleteNotificationChannel("columbina_call"); } catch (Exception ignored) {}
    }

    private Notification buildNotification(String text) {
        AppProfile.ensureDefaults(this);
        String companion = AppProfile.companion(this);
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent callScreen = new Intent(this, CallScreenActivity.class);
        callScreen.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent fullScreen = PendingIntent.getActivity(this, 2, callScreen,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, VoiceCallService.class);
        stop.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent mute = new Intent(this, VoiceCallService.class);
        mute.setAction(ACTION_SET_MUTED);
        PendingIntent mutePi = PendingIntent.getService(this, 3, mute,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle(companion + " · 通话中")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setContentIntent(content)
                .addAction(0, sMuted ? "开麦" : "闭麦", mutePi)
                .addAction(0, "挂断", stopPi)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setColor(0xFF132A3A);
        if (canUseFullScreenIntent()) {
            b.setFullScreenIntent(fullScreen, true);
        }
        if (Build.VERSION.SDK_INT >= 31) {
            try { b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE); } catch (Exception ignored) {}
        }
        return b.build();
    }

    private boolean canUseFullScreenIntent() {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                return nm == null || nm.canUseFullScreenIntent();
            }
        } catch (Exception ignored) {}
        return true;
    }

    private void startForegroundWithNotification(String text) {
        Notification n = buildNotification(text);
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private void notifyForeground(String text) {
        if (!sRunning) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotification(text));
        } catch (Exception ignored) {}
    }

    private void updateStatus(String text, boolean updateNotification) {
        if (sMuted && !"已闭麦".equals(text) && !text.startsWith("已闭麦 · ")) text = "已闭麦 · " + text;
        boolean changed = !text.equals(sLastStatus);
        sLastStatus = text;
        Intent i = new Intent(ACTION_STATUS);
        i.setPackage(getPackageName());
        i.putExtra(EXTRA_STATUS, text);
        try { sendBroadcast(i); } catch (Exception ignored) {}
        if (updateNotification && changed) notifyForeground(text);
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ColumbinaVoice:call");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
        } catch (Exception ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            if (sRunning) shutdown("已挂断", false);
            else { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); }
            return START_NOT_STICKY;
        }
        if (ACTION_SEND_TEXT.equals(action)) {
            String text = intent == null ? null : intent.getStringExtra(EXTRA_TEXT);
            text = text == null ? "" : text.trim();
            if (text.isEmpty()) return START_NOT_STICKY;
            if (!sRunning || webSocket == null || !authed || !callStarted) {
                broadcastChatError("正在连接，稍后再发");
                return START_NOT_STICKY;
            }
            try {
                JSONObject msg = new JSONObject();
                msg.put("type", "call_chat");
                msg.put("text", text);
                msg.put("id", "text-" + System.currentTimeMillis());
                webSocket.sendText(msg.toString());
            } catch (Exception e) {
                broadcastChatError("发送失败");
            }
            return START_NOT_STICKY;
        }
        if (ACTION_SET_MUTED.equals(action)) {
            if (!sRunning) return START_NOT_STICKY;
            boolean next = intent.hasExtra(EXTRA_MUTED) ? intent.getBooleanExtra(EXTRA_MUTED, false) : !sMuted;
            setMuted(next);
            return START_NOT_STICKY;
        }
        if (ACTION_START.equals(action)) {
            String newWs = intent.getStringExtra(EXTRA_WS_URL);
            String newToken = intent.getStringExtra(EXTRA_TOKEN);
            if (newWs == null || newToken == null) {
                updateStatus("配对信息缺失", false);
                stopSelf();
                return START_NOT_STICKY;
            }
            if (sRunning) return START_NOT_STICKY;
            wsUrl = newWs;
            token = newToken;
            stopping = false;
            sRunning = true;
            sStartedAt = System.currentTimeMillis();
            lastReplyStatusAt = 0;
            authed = false;
            callStarted = false;
            sMuted = false;
            try { startForegroundWithNotification("正在连接…"); }
            catch (Exception e) {
                sRunning = false;
                sLastStatus = "无法启动前台服务：" + e.getClass().getSimpleName();
                stopSelf();
                return START_NOT_STICKY;
            }
            acquireWakeLock();
            updateStatus("正在连接…", true);
            connect();
            return START_NOT_STICKY;
        }
        return START_NOT_STICKY;
    }

    private void connect() {
        if (!sRunning || stopping || wsUrl == null) return;
        mainHandler.removeCallbacks(reconnectRunnable);
        authed = false;
        callStarted = false;
        WebCallSocket old = webSocket;
        webSocket = null;
        if (old != null) old.close();
        if (callSocket == null) callSocket = new WebCallSocket(getApplicationContext());
        final WebCallSocket created = callSocket;
        webSocket = created;
        try {
            created.connect(wsUrl, new WebCallSocket.Listener() {
                @Override public void onOpen() {
                    if (created != webSocket || !sRunning) return;
                    sendHello();
                }

                @Override public void onText(String text) {
                    if (created != webSocket || !sRunning) return;
                    handleMessage(text);
                }

                @Override public void onClosed(String reason) {
                    if (created != webSocket) return;
                    webSocket = null;
                    authed = false;
                    callStarted = false;
                    clearPlayback();
                    if (sRunning && !stopping) scheduleReconnect("连接断开，重连中…");
                }

                @Override public void onError(String reason) {
                    if (created != webSocket) return;
                    webSocket = null;
                    authed = false;
                    callStarted = false;
                    clearPlayback();
                    if (sRunning && !stopping) scheduleReconnect("网络异常，重连中…");
                }
            });
        } catch (Exception e) {
            updateStatus("连接地址无效：" + e.getMessage(), true);
            shutdown("连接失败", false);
        }
    }

    private void scheduleReconnect(String reason) {
        if (!sRunning || stopping) return;
        updateStatus(reason, true);
        mainHandler.removeCallbacks(reconnectRunnable);
        mainHandler.postDelayed(reconnectRunnable, 2000);
    }

    private void sendJson(JSONObject o) {
        WebCallSocket ws = webSocket;
        if (ws != null) { try { ws.sendText(o.toString()); } catch (Exception ignored) {} }
    }

    private void sendHello() {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "hello");
            o.put("token", token);
            o.put("clientId", "android-columbina");
            o.put("mode", "call");
            sendJson(o);
        } catch (Exception e) {
            updateStatus("握手失败", true);
        }
    }

    private void handleMessage(String text) {
        try {
            JSONObject o = new JSONObject(text);
            String type = o.optString("type", "");
            if ("user_message".equals(type) || "assistant_delta".equals(type) || "assistant_done".equals(type)
                    || "reply_end".equals(type) || "error".equals(type) || "asr_final".equals(type)
                    || "tts_error".equals(type) || "interrupted".equals(type)) {
                broadcastChatEvent(text);
            }
            if ("hello_ok".equals(type)) {
                mainHandler.removeCallbacks(reconnectRunnable);
                authed = true;
                JSONObject cs = new JSONObject();
                cs.put("type", "call_start");
                sendJson(cs);
                callStarted = true;
                ensureMic();
                sendMicState();
                updateStatus("连接成功，通话中…", true);
            } else if ("call_started".equals(type)) {
                authed = true;
                callStarted = true;
                ensureMic();
                sendMicState();
                updateStatus("通话中（后台运行）", true);
            } else if ("auth_error".equals(type)) {
                String msg = o.optString("message", "配对失败");
                shutdown("配对失败：" + msg, false);
            } else if ("interrupted".equals(type)) {
                // 只有服务端确认打断（barge-in / superseded / user）才清空正在播放的语音；
                // 原始 VAD speech_start 可能只是回声或杂音，不能直接切掉还没说完的话。
                clearPlayback();
            } else if ("audio".equals(type)) {
                String data = o.optString("data", "");
                if (!data.isEmpty()) {
                    try {
                        byte[] audioBytes = Base64.decode(data, Base64.DEFAULT);
                        if (audioBytes != null && audioBytes.length > 0) {
                            playQueue.addLast(new PlayChunk(audioBytes, o.optString("mime", "audio/wav")));
                            if (player == null) playNext();
                        }
                    } catch (Exception ignored) {}
                }
            } else if ("asr_final".equals(type)) {
                String t = o.optString("text", "");
                if (!t.isEmpty()) updateStatus("听到：" + clip(t, 60), true);
            } else if ("assistant_done".equals(type)) {
                String t = o.optString("text", "");
                if (!t.isEmpty()) {
                    lastReplyStatusAt = System.currentTimeMillis();
                    updateStatus(AppProfile.companion(this) + "：" + clip(t, 60), true);
                }
            } else if ("state".equals(type)) {
                String st = o.optString("state", "");
                if ("thinking".equals(st)) {
                    updateStatus("正在想…", true);
                } else if ("listening".equals(st) || "speaking".equals(st)) {
                    if (System.currentTimeMillis() - lastReplyStatusAt > 3500) updateStatus("正在听…", true);
                } else if ("idle".equals(st) && connCallActive()) {
                    if (System.currentTimeMillis() - lastReplyStatusAt > 3500) updateStatus("通话中", true);
                }
            } else if ("tts_error".equals(type)) {
                updateStatus("语音合成失败：" + clip(o.optString("message", ""), 60), false);
            } else if ("error".equals(type)) {
                updateStatus("出错：" + clip(o.optString("message", ""), 60), true);
            } else if ("call_stopped".equals(type)) {
                callStarted = false;
            }
        } catch (Exception ignored) {}
    }

    private void broadcastChatEvent(String raw) {
        try {
            Intent i = new Intent(ACTION_CHAT);
            i.setPackage(getPackageName());
            i.putExtra(EXTRA_CHAT_EVENT, raw);
            sendBroadcast(i);
        } catch (Exception ignored) {}
    }

    private boolean connCallActive() {
        return sRunning && callStarted;
    }

    private void broadcastChatError(String message) {
        try {
            JSONObject e = new JSONObject();
            e.put("type", "error");
            e.put("scope", "chat");
            e.put("message", message);
            broadcastChatEvent(e.toString());
        } catch (Exception ignored) {}
    }

    private static String clip(String s, int max) {
        if (s == null) return "";
        s = s.replace('\n', ' ').trim();
        return s.length() > max ? s.substring(0, max) + "…" : s;
    }

    private void ensureMic() {
        if (micThread != null && micThread.isAlive()) return;
        micRunning = true;
        micThread = new Thread(new Runnable() {
            @Override public void run() {
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO);
                recordLoop();
            }
        }, "columbina-mic");
        micThread.start();
    }

    /** 把当前开麦/闭麦状态告诉服务端；接通过程中或重连后会再发一次。 */
    private void sendMicState() {
        WebCallSocket ws = webSocket;
        if (ws == null || !authed) return;
        try {
            JSONObject o = new JSONObject();
            o.put("type", "mic_state");
            o.put("muted", sMuted);
            ws.sendText(o.toString());
        } catch (Exception ignored) {}
    }

    private void setMuted(boolean muted) {
        if (sMuted == muted) { updateStatus(muted ? "已闭麦" : "已开麦", true); return; }
        sMuted = muted;
        sendMicState();
        updateStatus(muted ? "已闭麦" : "已开麦", true);
    }

    private void recordLoop() {
        int minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bufSize = Math.max(minBuf > 0 ? minBuf : 6400, 6400);
        AudioRecord rec = null;
        final int[] sources = { MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.VOICE_COMMUNICATION };
        int srcIdx = 0;
        int trialsUsed = 0;
        boolean sourceLocked = false;
        int zeroRun = 0;
        final AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
        MicRouter.prepareRoute(am, VoiceCallService.this);
        int chosenId = Integer.MIN_VALUE;
        String chosenDesc = "default";
        int chosenOutId = Integer.MIN_VALUE;
        AudioDeviceInfo chosenDev = null;
        long lastRouteCheck = 0;
        try {
            byte[] buf = new byte[640]; // 20ms @ 16k mono PCM16
            while (micRunning && sRunning) {
                if (sMuted) {
                    // 闭麦：真正停掉并释放麦克风，不采集也不发送任何音频
                    if (rec != null) {
                        if (recorder == rec) recorder = null;
                        try { rec.stop(); } catch (Exception ignored) {}
                        try { rec.release(); } catch (Exception ignored) {}
                        rec = null;
                    }
                    try { Thread.sleep(50); } catch (InterruptedException e) { break; }
                    continue;
                }
                long routeNow = System.currentTimeMillis();
                if (routeNow - lastRouteCheck >= 1000) {
                    lastRouteCheck = routeNow;
                    MicRouter.prepareRoute(am, VoiceCallService.this);
                    AudioDeviceInfo pick = MicRouter.preferredInput(am, VoiceCallService.this);
                    int pickId = pick == null ? -1 : pick.getId();
                    if (pickId != chosenId) {
                        chosenId = pickId;
                        chosenDev = pick;
                        chosenDesc = MicRouter.describe(pick);
                        if (rec != null) {
                            // 耳机插入/拔出或蓝牙耳机接通/断开：重建 AudioRecord 切到当前最佳输入
                            if (recorder == rec) recorder = null;
                            try { rec.stop(); } catch (Exception ignored) {}
                            try { rec.release(); } catch (Exception ignored) {}
                            rec = null;
                            zeroRun = 0;
                        }
                    }
                    AudioDeviceInfo outPick = MicRouter.preferredOutput(am, VoiceCallService.this);
                    int outPickId = outPick == null ? -1 : outPick.getId();
                    if (outPickId != chosenOutId) {
                        chosenOutId = outPickId;
                        MediaPlayer mp = player;
                        if (mp != null && outPick != null) {
                            try { mp.setPreferredDevice(outPick); } catch (Exception ignored) {}
                        }
                    }
                }
                if (rec == null) {
                    AudioRecord cand = null;
                    for (int tries = 0; tries < sources.length; tries++) {
                        int idx = (srcIdx + tries) % sources.length;
                        AudioRecord tmp = null;
                        try {
                            tmp = new AudioRecord(sources[idx], SAMPLE_RATE,
                                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
                        } catch (Exception ignored) {}
                        if (tmp != null && tmp.getState() == AudioRecord.STATE_INITIALIZED) {
                            cand = tmp;
                            srcIdx = idx;
                            break;
                        }
                        if (tmp != null) { try { tmp.release(); } catch (Exception ignored) {} }
                    }
                    if (cand == null) {
                        mainHandler.post(new Runnable() {
                            @Override public void run() {
                                updateStatus("麦克风初始化失败（可能被其它应用占用）", false);
                                shutdown("麦克风不可用", false);
                            }
                        });
                        return;
                    }
                    rec = cand;
                    zeroRun = 0;
                    if (chosenDev != null) {
                        try { rec.setPreferredDevice(chosenDev); } catch (Exception ignored) {}
                    }
                    recorder = rec;
                    rec.startRecording();
                }
                int n;
                try { n = rec.read(buf, 0, buf.length); }
                catch (Exception e) { break; }
                if (n <= 0) {
                    if (n < 0) { try { Thread.sleep(20); } catch (InterruptedException e) { break; } }
                    continue;
                }
                if (sMuted) continue; // 读取途中刚好闭麦，丢弃这一小块
                int samples = n / 2;
                double rms = 0;
                for (int i = 0; i < samples; i++) {
                    int v = (short) ((buf[i * 2] & 0xff) | (buf[i * 2 + 1] << 8));
                    double s = v / 32768.0;
                    rms += s * s;
                }
                if (samples > 0) rms = Math.sqrt(rms / samples);
                if (rms > 0.0) {
                    sourceLocked = true;
                    zeroRun = 0;
                } else if (!sourceLocked) {
                    zeroRun++;
                    // 只在开机阶段试音源（最多 3 次）；一旦听到任何非零采样就锁定，不再因为长时间沉默来回切麦
                    if (zeroRun >= 75) {
                        zeroRun = 0;
                        int nextIdx = -1;
                        if (trialsUsed < sources.length - 1) {
                            trialsUsed++;
                            nextIdx = (srcIdx + 1) % sources.length;
                        } else if (srcIdx != 1) {
                            // 三个音源全是数字零：固定回退到 MIC，之后不再循环切换
                            nextIdx = 1;
                            trialsUsed = sources.length;
                        }
                        if (nextIdx >= 0 && nextIdx != srcIdx) {
                            srcIdx = nextIdx;
                            if (recorder == rec) recorder = null;
                            try { rec.stop(); } catch (Exception ignored) {}
                            try { rec.release(); } catch (Exception ignored) {}
                            rec = null;
                            continue;
                        }
                    }
                }
                WebCallSocket ws = webSocket;
                if (callStarted && authed && ws != null && !sMuted) {
                    try { ws.sendBinary(buf, n); } catch (Exception ignored) {}
                }
            }
        } catch (Exception e) {
            final String msg = e.getClass().getSimpleName() + (e.getMessage() == null ? "" : "：" + e.getMessage());
            mainHandler.post(new Runnable() {
                @Override public void run() {
                    updateStatus("麦克风出错：" + clip(msg, 70), false);
                    if (sRunning) shutdown("麦克风不可用", false);
                }
            });
        } finally {
            MicRouter.cleanup(am);
            if (rec != null) {
                if (recorder == rec) recorder = null;
                try { rec.stop(); } catch (Exception ignored) {}
                try { rec.release(); } catch (Exception ignored) {}
            }
        }
    }

    private void playNext() {
        if (!sRunning || player != null) return;
        PlayChunk chunk = playQueue.pollFirst();
        if (chunk == null) return;
        FileOutputStream fos = null;
        File playFile = null;
        try {
            String mime = chunk.mime == null ? "" : chunk.mime.toLowerCase();
            String ext = mime.contains("wav") ? ".wav" : mime.contains("ogg") ? ".ogg" : mime.contains("flac") ? ".flac" : mime.contains("aac") ? ".aac" : ".mp3";
            playFile = new File(getCacheDir(), "voice_play" + ext);
            fos = new FileOutputStream(playFile);
            fos.write(chunk.data);
            fos.close();
            fos = null;
            final MediaPlayer mp = new MediaPlayer();
            final File fPlay = playFile;
            int usage = AudioAttributes.USAGE_MEDIA;
            try {
                AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
                MicRouter.prepareRoute(am, VoiceCallService.this);
                AudioDeviceInfo outPick = MicRouter.preferredOutput(am, VoiceCallService.this);
                if (outPick != null) {
                    try { mp.setPreferredDevice(outPick); } catch (Exception ignored) {}
                    int t = outPick.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                        usage = AudioAttributes.USAGE_VOICE_COMMUNICATION;
                    }
                }
            } catch (Exception ignored) {}
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(usage)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            try { mp.setVolume(1f, 1f); } catch (Exception ignored) {}
            mp.setDataSource(fPlay.getAbsolutePath());
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override public void onCompletion(MediaPlayer m) {
                    if (player != m) { try { m.release(); } catch (Exception ignored) {} return; }
                    player = null;
                    try { m.release(); } catch (Exception ignored) {}
                    try { fPlay.delete(); } catch (Exception ignored) {}
                    playNext();
                }
            });
            mp.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override public boolean onError(MediaPlayer m, int what, int extra) {
                    if (player != m) { try { m.release(); } catch (Exception ignored) {} return true; }
                    player = null;
                    try { m.release(); } catch (Exception ignored) {}
                    try { fPlay.delete(); } catch (Exception ignored) {}
                    playNext();
                    return true;
                }
            });
            player = mp;
            mp.prepare();
            mp.start();
        } catch (Exception e) {
            if (fos != null) { try { fos.close(); } catch (Exception ignored) {} }
            if (player != null) { try { player.release(); } catch (Exception ignored) {} player = null; }
            if (playFile != null) { try { playFile.delete(); } catch (Exception ignored) {} }
            updateStatus("播报播放失败：" + clip(messageOf(e), 60), false);
            if (!playQueue.isEmpty()) playNext();
        }
    }

    private static String messageOf(Throwable e) {
        if (e == null) return "未知错误";
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }

    private void clearPlayback() {
        playQueue.clear();
        MediaPlayer mp = player;
        player = null;
        if (mp != null) {
            try { mp.stop(); } catch (Exception ignored) {}
            try { mp.release(); } catch (Exception ignored) {}
        }
    }

    private void shutdown(String status, boolean notUsed) {
        if (stopping && !sRunning) return;
        boolean wasRunning = sRunning;
        stopping = true;
        sRunning = false;
        sStartedAt = 0;
        sMuted = false;
        authed = false;
        callStarted = false;
        micRunning = false;
        mainHandler.removeCallbacks(reconnectRunnable);
        clearPlayback();
        // 挂断第一时间退出通话音频模式并关闭蓝牙 SCO，避免其他媒体停留在通话路由/通话音量
        try { MicRouter.cleanup((AudioManager) getSystemService(AUDIO_SERVICE)); } catch (Exception ignored) {}
        WebCallSocket ws = webSocket;
        webSocket = null;
        if (ws != null) {
            try { ws.sendText("{\"type\":\"call_stop\"}"); } catch (Exception ignored) {}
            try { ws.close(); } catch (Exception ignored) {}
        }
        AudioRecord rec = recorder;
        recorder = null;
        if (rec != null) { try { rec.stop(); } catch (Exception ignored) {} }
        Thread mt = micThread;
        micThread = null;
        if (mt != null && mt != Thread.currentThread()) {
            try { mt.join(300); } catch (Exception ignored) {}
        }
        releaseWakeLock();
        if (tmpAudioFile != null) { try { tmpAudioFile.delete(); } catch (Exception ignored) {} }
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Exception ignored) {}
        sLastStatus = status;
        Intent i = new Intent(ACTION_STATUS);
        i.setPackage(getPackageName());
        i.putExtra(EXTRA_STATUS, status);
        try { sendBroadcast(i); } catch (Exception ignored) {}
        if (wasRunning || !stopping) stopSelf();
        else stopSelf();
    }

    @Override
    public void onDestroy() {
        if (sRunning) shutdown("已断开", false);
        clearPlayback();
        try { MicRouter.cleanup((AudioManager) getSystemService(AUDIO_SERVICE)); } catch (Exception ignored) {}
        releaseWakeLock();
        WebCallSocket ws = webSocket;
        webSocket = null;
        if (ws != null) { try { ws.close(); } catch (Exception ignored) {} }
        if (callSocket != null) { try { callSocket.destroy(); } catch (Exception ignored) {} }
        AudioRecord rec = recorder;
        recorder = null;
        if (rec != null) { try { rec.stop(); } catch (Exception ignored) {} try { rec.release(); } catch (Exception ignored) {} }
        micRunning = false;
        sRunning = false;
        sStartedAt = 0;
        if (screenReceiverRegistered) {
            try { unregisterReceiver(screenOffReceiver); } catch (Exception ignored) {}
            screenReceiverRegistered = false;
        }
        try { mainHandler.removeCallbacksAndMessages(null); } catch (Exception ignored) {}
        if (tmpAudioFile != null) { try { tmpAudioFile.delete(); } catch (Exception ignored) {} }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
