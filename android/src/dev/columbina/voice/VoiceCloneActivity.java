package dev.columbina.voice;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.text.InputFilter;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** 上传参考音频克隆音色：选音频 + 名称 + 逐字文字稿 → 服务端代理云端克隆 → 写回 tts.voice。 */
public class VoiceCloneActivity extends Activity {
    private static final int REQ_AUDIO = 4210;
    private static final int C_BG = 0xFFF7F5F0;
    private static final int C_INK = 0xFF132A3A;
    private static final int C_MUTED = 0xFF8A94A3;
    private static final int C_LINE = 0xFFEAE5DB;
    private static final int C_FIELD = 0xFFF3F0E9;
    private static final long MAX_BYTES = 10L * 1024L * 1024L;

    private EditText nameInput;
    private EditText textInput;
    private TextView fileView;
    private TextView msgView;
    private TextView currentVoiceTag;
    private TextView currentVoiceValue;
    private TextView currentVoiceModel;
    private String currentModelText = "";
    private int voiceLoadAttempts = 0;
    private Button pickBtn;
    private Button uploadBtn;
    private Uri pickedUri;
    private String pickedName = "";
    private String pickedMime = "";
    private long pickedSize = -1;
    private boolean uploading = false;
    private boolean uploadedOk = false;
    private volatile boolean destroyed = false;
    private volatile Call activeCall;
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

    private TextView textView(String text, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(null, Typeface.BOLD);
        return t;
    }

    private Button pillButton(String text, int bg, int fg, int sp) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        b.setTypeface(null, Typeface.BOLD);
        b.setTextColor(fg);
        b.setBackground(rounded(bg, 16));
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(14), dp(10), dp(14), dp(10));
        b.setStateListAnimator(null);
        return b;
    }

    private EditText input(String hint, int maxLen, boolean multiline) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setHintTextColor(0xFF9AA5B1);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        e.setTextColor(C_INK);
        e.setFilters(new InputFilter[]{new InputFilter.LengthFilter(maxLen)});
        if (multiline) {
            e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            e.setMinLines(3);
            e.setGravity(Gravity.TOP | Gravity.START);
        } else {
            e.setSingleLine(true);
            e.setInputType(InputType.TYPE_CLASS_TEXT);
        }
        e.setPadding(dp(12), dp(11), dp(12), dp(11));
        e.setBackground(strokeBg(C_FIELD, 12, C_LINE, 1));
        return e;
    }

    private void addLabeled(LinearLayout parent, String label, View field, int top) {
        TextView l = textView(label, 13, C_MUTED, false);
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        llp.setMargins(dp(2), dp(top), 0, dp(6));
        parent.addView(l, llp);
        parent.addView(field, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            getWindow().setStatusBarColor(C_BG);
            getWindow().setNavigationBarColor(Color.WHITE);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | (android.os.Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0));
        } catch (Exception ignored) {}
        httpClient = new OkHttpClient.Builder()
                .dns(VoiceApi.pinnedDns())
                .proxy(java.net.Proxy.NO_PROXY)
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(75, TimeUnit.SECONDS)
                .writeTimeout(40, TimeUnit.SECONDS)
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
        top.addView(textView("克隆音色", 22, C_INK, true), tlp);
        root.addView(top);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(8), dp(20), dp(24));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18), dp(18), dp(18), dp(18));
        card.setBackground(strokeBg(Color.WHITE, 18, C_LINE, 1));

        LinearLayout currentCard = new LinearLayout(this);
        currentCard.setOrientation(LinearLayout.VERTICAL);
        currentCard.setPadding(dp(18), dp(16), dp(18), dp(16));
        currentCard.setBackground(strokeBg(Color.WHITE, 18, C_LINE, 1));
        LinearLayout currentHead = new LinearLayout(this);
        currentHead.setOrientation(LinearLayout.HORIZONTAL);
        currentHead.setGravity(Gravity.CENTER_VERTICAL);
        currentHead.addView(textView("当前音色", 15, C_INK, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        currentVoiceTag = textView("", 11, C_MUTED, false);
        currentHead.addView(currentVoiceTag);
        TextView retryVoice = textView("重试", 11, C_INK, true);
        retryVoice.setPadding(dp(10), 0, 0, 0);
        retryVoice.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                voiceLoadAttempts = 0;
                loadCurrentVoice();
            }
        });
        currentHead.addView(retryVoice);
        currentCard.addView(currentHead);
        currentVoiceValue = textView("读取中…", 14, C_INK, false);
        currentVoiceValue.setPadding(0, dp(8), 0, 0);
        currentVoiceValue.setTextIsSelectable(true);
        currentVoiceValue.setLineSpacing(dp(2), 1f);
        currentCard.addView(currentVoiceValue, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        currentVoiceModel = textView("", 12, C_MUTED, false);
        currentVoiceModel.setPadding(0, dp(5), 0, 0);
        currentCard.addView(currentVoiceModel, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams currentLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        currentLp.setMargins(0, 0, 0, dp(12));
        content.addView(currentCard, currentLp);

        nameInput = input("英文、数字、下划线或短横线", 64, false);
        addLabeled(card, "音色名称", nameInput, 0);
        textInput = input("输入参考音频里逐字对应的文字稿", 2000, true);
        addLabeled(card, "参考音频文字稿", textInput, 16);

        TextView audioLabel = textView("参考音频（8–10 秒，≤10MB）", 13, C_MUTED, false);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        alp.setMargins(dp(2), dp(16), 0, dp(8));
        card.addView(audioLabel, alp);

        LinearLayout pickRow = new LinearLayout(this);
        pickRow.setOrientation(LinearLayout.HORIZONTAL);
        pickRow.setGravity(Gravity.CENTER_VERTICAL);
        pickBtn = pillButton("选择音频", 0xFFF0ECE3, C_INK, 13);
        pickBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { pickAudio(); }
        });
        pickRow.addView(pickBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        fileView = textView("未选择", 12, C_MUTED, false);
        fileView.setPadding(dp(12), 0, 0, 0);
        pickRow.addView(fileView, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        card.addView(pickRow, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView hint = textView("支持 mp3 / wav / m4a / flac / ogg / webm，单人干净录音，文字稿与录音逐字一致。上传成功后自动保存为当前音色并同步到 DSH，下一句生效。", 11, C_MUTED, false);
        hint.setPadding(dp(2), dp(10), 0, 0);
        hint.setLineSpacing(dp(2), 1f);
        card.addView(hint);
        content.addView(card, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        uploadBtn = pillButton("上传并克隆", C_INK, Color.WHITE, 15);
        uploadBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                if (uploadedOk) { goBack(); return; }
                upload();
            }
        });
        LinearLayout.LayoutParams ulp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(52));
        ulp.setMargins(0, dp(18), 0, 0);
        content.addView(uploadBtn, ulp);

        msgView = textView("", 12, C_MUTED, false);
        msgView.setPadding(dp(4), dp(10), dp(4), 0);
        msgView.setLineSpacing(dp(2), 1f);
        content.addView(msgView, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        setContentView(root);
        loadCurrentVoice();
    }

    private void applyCurrentVoice(String voice, String model, boolean configured, boolean cloned) {
        currentModelText = model == null ? "" : model;
        currentVoiceTag.setTextColor(cloned ? 0xFF8A5D12 : C_MUTED);
        if (!configured || voice == null || voice.isEmpty()) {
            currentVoiceTag.setText("未配置");
            currentVoiceTag.setTextColor(C_MUTED);
            currentVoiceValue.setText("还没有配置音色");
            currentVoiceModel.setText(currentModelText.isEmpty() ? "" : "模型：" + currentModelText);
            return;
        }
        currentVoiceTag.setText(cloned ? "克隆音色" : "预置音色");
        currentVoiceValue.setText(voice);
        currentVoiceModel.setText(currentModelText.isEmpty() ? "" : "模型：" + currentModelText);
    }

    private void loadCurrentVoice() {
        voiceLoadAttempts++;
        final String[] at = VoiceApi.baseAndToken(this);
        if (at == null) {
            currentVoiceTag.setText("未连接");
            currentVoiceValue.setText("还没有配对");
            currentVoiceModel.setText("");
            return;
        }
        if (voiceLoadAttempts == 1) {
            currentVoiceValue.setText("读取中…");
            currentVoiceModel.setText("");
        }
        Request req;
        try {
            req = new Request.Builder().url(at[0] + "/api/voice")
                    .header("Authorization", "Bearer " + at[1])
                    .header("Accept", "application/json").get().build();
        } catch (Exception e) {
            currentVoiceValue.setText("读取失败");
            return;
        }
        httpClient.newCall(req).enqueue(new Callback() {
            @Override public void onFailure(Call call, java.io.IOException e) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (destroyed || isFinishing() || isDestroyed()) return;
                        if (voiceLoadAttempts < 3) {
                            currentVoiceTag.setText("");
                            currentVoiceValue.setText("网络波动，正在重试…");
                            currentVoiceValue.postDelayed(new Runnable() {
                                @Override public void run() {
                                    if (!destroyed && !isFinishing() && !isDestroyed()) loadCurrentVoice();
                                }
                            }, 500L * voiceLoadAttempts);
                            return;
                        }
                        currentVoiceTag.setText("");
                        currentVoiceValue.setText("读取失败：" + VoiceApi.messageOf(e));
                    }
                });
            }
            @Override public void onResponse(Call call, Response response) {
                final String body = VoiceApi.readBody(response);
                final int code = response.code();
                try { response.close(); } catch (Exception ignored) {}
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (destroyed || isFinishing() || isDestroyed()) return;
                        if (code != 200) {
                            currentVoiceTag.setText("");
                            currentVoiceValue.setText("读取失败：" + VoiceApi.apiErrorText(body, code));
                            return;
                        }
                        try {
                            JSONObject j = new JSONObject(body);
                            voiceLoadAttempts = 0;
                            applyCurrentVoice(j.optString("voice", ""), j.optString("model", ""), j.optBoolean("configured", false), j.optBoolean("cloned", false));
                        } catch (Exception e) {
                            currentVoiceValue.setText("读取失败：" + VoiceApi.messageOf(e));
                        }
                    }
                });
            }
        });
    }

    private void pickAudio() {
        if (uploading) return;
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("audio/*");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(i, REQ_AUDIO);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("audio/*");
                startActivityForResult(i, REQ_AUDIO);
            } catch (Exception e2) {
                msgView.setText("没有可用的文件选择器");
            }
        }
    }

    private static String mimeFromName(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.US);
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".m4a") || n.endsWith(".mp4") || n.endsWith(".aac")) return "audio/mp4";
        if (n.endsWith(".flac")) return "audio/flac";
        if (n.endsWith(".ogg") || n.endsWith(".opus")) return "audio/ogg";
        if (n.endsWith(".webm")) return "audio/webm";
        return "";
    }

    private static String normalizeMime(String raw, String name) {
        String m = raw == null ? "" : raw.trim().toLowerCase(Locale.US);
        if (m.contains(";")) m = m.substring(0, m.indexOf(';')).trim();
        if (m.equals("audio/mp3") || m.equals("audio/x-mp3")) return "audio/mpeg";
        if (m.equals("audio/x-wav") || m.equals("audio/wave") || m.equals("audio/vnd.wave")) return "audio/wav";
        if (m.equals("audio/x-m4a") || m.equals("audio/m4a") || m.equals("audio/aac")) return "audio/mp4";
        if (m.equals("audio/x-flac")) return "audio/flac";
        if (m.equals("audio/x-ogg") || m.equals("audio/opus")) return "audio/ogg";
        if (m.equals("audio/mpeg") || m.equals("audio/wav") || m.equals("audio/mp4") || m.equals("audio/flac") || m.equals("audio/ogg") || m.equals("audio/webm")) return m;
        return mimeFromName(name);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_AUDIO || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        String name = "";
        long size = -1;
        try {
            Cursor c = getContentResolver().query(uri, null, null, null, null);
            if (c != null) {
                try {
                    if (c.moveToFirst()) {
                        int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        int si = c.getColumnIndex(OpenableColumns.SIZE);
                        if (ni >= 0) name = c.getString(ni);
                        if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
                    }
                } finally { c.close(); }
            }
        } catch (Exception ignored) {}
        if (name == null || name.trim().isEmpty()) name = uri.getLastPathSegment() == null ? "audio" : uri.getLastPathSegment();
        String mime = normalizeMime(getContentResolver().getType(uri), name);
        if (mime.isEmpty() || !(mime.equals("audio/mpeg") || mime.equals("audio/wav") || mime.equals("audio/mp4") || mime.equals("audio/flac") || mime.equals("audio/ogg") || mime.equals("audio/webm"))) {
            msgView.setText("不支持的音频格式");
            return;
        }
        if (size > MAX_BYTES) {
            msgView.setText("音频不能超过 10MB");
            return;
        }
        pickedUri = uri;
        pickedName = name;
        pickedMime = mime;
        pickedSize = size;
        uploadedOk = false;
        uploadBtn.setText("上传并克隆");
        fileView.setText(name + (size > 0 ? "  ·  " + Math.max(1, size / 1024) + " KB" : ""));
        msgView.setText("");
    }

    private byte[] readAudio(Uri uri) throws Exception {
        InputStream in = null;
        try {
            in = getContentResolver().openInputStream(uri);
            if (in == null) throw new Exception("读不到音频文件");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            long total = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_BYTES) throw new Exception("音频不能超过 10MB");
                out.write(buf, 0, n);
            }
            byte[] bytes = out.toByteArray();
            if (bytes.length < 512) throw new Exception("音频内容太小");
            return bytes;
        } finally {
            try { if (in != null) in.close(); } catch (Exception ignored) {}
        }
    }

    private void upload() {
        if (uploading) return;
        final String name = nameInput.getText().toString().trim();
        final String text = textInput.getText().toString().trim();
        if (name.isEmpty()) { msgView.setText("请填写音色名称"); return; }
        if (!name.matches("[A-Za-z0-9_-]{1,64}")) { msgView.setText("音色名称只能用英文字母、数字、下划线和短横线"); return; }
        if (text.isEmpty()) { msgView.setText("请填写参考音频文字稿"); return; }
        if (text.length() > 2000) { msgView.setText("文字稿最多 2000 字"); return; }
        if (pickedUri == null) { msgView.setText("请先选择音频"); return; }
        final String[] at = VoiceApi.baseAndToken(this);
        if (at == null) { msgView.setText("还没有配对"); return; }
        final Uri uri = pickedUri;
        final String mime = pickedMime;
        final String base = at[0];
        final String token = at[1];
        uploading = true;
        uploadBtn.setEnabled(false);
        uploadBtn.setAlpha(0.55f);
        pickBtn.setEnabled(false);
        pickBtn.setAlpha(0.55f);
        msgView.setText("正在上传并克隆，请稍候…");
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    byte[] bytes = readAudio(uri);
                    if (destroyed) return;
                    String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                    JSONObject body = new JSONObject();
                    body.put("customName", name);
                    body.put("text", text);
                    body.put("audioDataUrl", "data:" + mime + ";base64," + b64);
                    RequestBody rb = RequestBody.create(MediaType.parse("application/json; charset=utf-8"), body.toString());
                    Request req = new Request.Builder().url(base + "/api/voice/upload")
                            .header("Authorization", "Bearer " + token)
                            .header("Accept", "application/json").post(rb).build();
                    Call call = httpClient.newCall(req);
                    if (destroyed) return;
                    activeCall = call;
                    if (destroyed) { call.cancel(); return; }
                    Response resp = call.execute();
                    final String respBody = VoiceApi.readBody(resp);
                    final int code = resp.code();
                    try { resp.close(); } catch (Exception ignored) {}
                    final boolean ok = code == 200;
                    final String err = ok ? "" : VoiceApi.apiErrorText(respBody, code);
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) return;
                            uploading = false;
                            activeCall = null;
                            uploadBtn.setEnabled(true);
                            uploadBtn.setAlpha(1f);
                            pickBtn.setEnabled(true);
                            pickBtn.setAlpha(1f);
                            if (ok) {
                                uploadedOk = true;
                                uploadBtn.setText("返回");
                                try {
                                    JSONObject j = new JSONObject(respBody);
                                    String v = j.optString("voice", j.optString("uri", ""));
                                    if (!v.isEmpty()) applyCurrentVoice(v, currentModelText, true, v.startsWith("speech:"));
                                } catch (Exception ignored) {}
                                msgView.setText("克隆成功，已同步到 DSH；下一句生效。");
                                Toast.makeText(VoiceCloneActivity.this, "已保存音色并同步", Toast.LENGTH_SHORT).show();
                            } else {
                                msgView.setText("克隆失败：" + err);
                            }
                        }
                    });
                } catch (Exception e) {
                    if (destroyed) return;
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) return;
                            uploading = false;
                            activeCall = null;
                            uploadBtn.setEnabled(true);
                            uploadBtn.setAlpha(1f);
                            pickBtn.setEnabled(true);
                            pickBtn.setAlpha(1f);
                            msgView.setText("克隆失败：" + VoiceApi.messageOf(e));
                        }
                    });
                }
            }
        }, "voice-clone-upload");
        t.setDaemon(true);
        t.start();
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
        destroyed = true;
        try { if (activeCall != null) activeCall.cancel(); } catch (Exception ignored) {}
        try { httpClient.dispatcher().cancelAll(); } catch (Exception ignored) {}
        try { httpClient.dispatcher().executorService().shutdown(); } catch (Exception ignored) {}
        try { httpClient.connectionPool().evictAll(); } catch (Exception ignored) {}
        super.onDestroy();
    }
}
