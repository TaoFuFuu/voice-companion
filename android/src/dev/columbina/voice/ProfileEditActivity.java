package dev.columbina.voice;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** 编辑本机个人资料：点击「我的」顶部个人卡片打开，保存后返回。 */
public class ProfileEditActivity extends Activity {
    private static final int REQ_PICK_COMPANION = 4220;
    private static final int REQ_PICK_USER = 4221;
    private static final int C_BG = 0xFFF7F5F0;
    private static final int C_INK = 0xFF132A3A;
    private static final int C_MUTED = 0xFF8A94A3;
    private static final int C_LINE = 0xFFEAE5DB;
    private static final int C_FIELD = 0xFFF3F0E9;

    private EditText avatarInput;
    private EditText companionInput;
    private EditText userInput;
    private TextView msgView;
    private FrameLayout companionAvatarBox;
    private ImageView companionAvatarImage;
    private TextView companionAvatarFallback;
    private FrameLayout userAvatarBox;
    private ImageView userAvatarImage;
    private TextView userAvatarFallback;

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

    private EditText fieldInput(String value, int maxLen, int inputType) {
        EditText e = new EditText(this);
        e.setText(value);
        e.setSingleLine(true);
        e.setFilters(new InputFilter[]{new InputFilter.LengthFilter(maxLen)});
        e.setInputType(inputType);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        e.setTextColor(C_INK);
        e.setPadding(dp(12), dp(11), dp(12), dp(11));
        e.setBackground(rounded(C_FIELD, 12));
        return e;
    }

    private void addField(LinearLayout parent, String label, EditText input, int topMargin) {
        TextView l = titleText(label, 13, C_MUTED, false);
        l.setPadding(dp(2), 0, 0, dp(6));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(topMargin), 0, 0);
        parent.addView(l, lp);
        parent.addView(input, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        AppProfile.ensureDefaults(this);
        try {
            getWindow().setStatusBarColor(C_BG);
            getWindow().setNavigationBarColor(Color.WHITE);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | (android.os.Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0));
        } catch (Exception ignored) {}

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(12), dp(14), dp(20), dp(8));
        TextView back = titleText("‹", 34, C_INK, false);
        back.setGravity(Gravity.CENTER);
        back.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { goBack(); }
        });
        top.addView(back, new LinearLayout.LayoutParams(dp(44), dp(44)));
        TextView title = titleText("编辑资料", 22, C_INK, true);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        tlp.leftMargin = dp(4);
        top.addView(title, tlp);
        root.addView(top);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(10), dp(20), dp(24));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18), dp(18), dp(18), dp(20));
        GradientDrawable cg = rounded(Color.WHITE, 18);
        cg.setStroke(dp(1), C_LINE);
        card.setBackground(cg);

        avatarInput = fieldInput(AppProfile.avatar(this), 2, InputType.TYPE_CLASS_TEXT);
        companionInput = fieldInput(AppProfile.companion(this), 20, InputType.TYPE_CLASS_TEXT);
        userInput = fieldInput(AppProfile.user(this), 20, InputType.TYPE_CLASS_TEXT);

        companionAvatarBox = new FrameLayout(this);
        companionAvatarImage = new ImageView(this);
        companionAvatarImage.setVisibility(View.GONE);
        companionAvatarBox.addView(companionAvatarImage, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        companionAvatarFallback = titleText("", 24, C_INK, true);
        companionAvatarFallback.setGravity(Gravity.CENTER);
        companionAvatarFallback.setBackground(rounded(0xFFF2E6CC, 32));
        companionAvatarBox.addView(companionAvatarFallback, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        addAvatarRow(card, "会话头像", companionAvatarBox, AvatarUtil.ROLE_COMPANION, REQ_PICK_COMPANION);

        userAvatarBox = new FrameLayout(this);
        userAvatarImage = new ImageView(this);
        userAvatarImage.setVisibility(View.GONE);
        userAvatarBox.addView(userAvatarImage, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        userAvatarFallback = titleText("", 24, C_INK, true);
        userAvatarFallback.setGravity(Gravity.CENTER);
        userAvatarFallback.setBackground(rounded(0xFFF2E6CC, 32));
        userAvatarBox.addView(userAvatarFallback, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        addAvatarRow(card, "我的头像", userAvatarBox, AvatarUtil.ROLE_USER, REQ_PICK_USER);

        addField(card, "伙伴名称", companionInput, 12);
        addField(card, "使用者名称", userInput, 16);
        addField(card, "文字头像（1 个字符，未设置图片时显示）", avatarInput, 16);
        content.addView(card, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        Button save = new Button(this);
        save.setText("保存");
        save.setAllCaps(false);
        save.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        save.setTypeface(null, Typeface.BOLD);
        save.setTextColor(Color.WHITE);
        save.setBackground(rounded(C_INK, 16));
        save.setMinHeight(0);
        save.setMinimumHeight(0);
        save.setPadding(dp(16), dp(14), dp(16), dp(14));
        save.setStateListAnimator(null);
        save.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { saveProfile(); }
        });
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(52));
        slp.setMargins(0, dp(18), 0, 0);
        content.addView(save, slp);

        msgView = titleText("", 12, C_MUTED, false);
        msgView.setPadding(dp(4), dp(10), dp(4), 0);
        content.addView(msgView, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        setContentView(root);
        refreshAvatarPreviews();
    }

    private void addAvatarRow(LinearLayout parent, String label, FrameLayout avatarBox, final String role, final int reqCode) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.addView(avatarBox, new LinearLayout.LayoutParams(dp(64), dp(64)));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(14), 0, 0, 0);
        col.addView(titleText(label, 15, C_INK, true));
        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        TextView pick = titleText("更换头像", 12, C_INK, false);
        pick.setPadding(dp(10), dp(6), dp(10), dp(6));
        pick.setBackground(rounded(0xFFF0ECE3, 12));
        pick.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { pickAvatar(reqCode); }
        });
        btnRow.addView(pick);
        TextView clear = titleText("清除", 12, C_MUTED, false);
        clear.setPadding(dp(10), dp(6), dp(10), dp(6));
        clear.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                AvatarUtil.clearAvatar(ProfileEditActivity.this, role);
                refreshAvatarPreviews();
            }
        });
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        clp.leftMargin = dp(8);
        btnRow.addView(clear, clp);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        blp.topMargin = dp(6);
        col.addView(btnRow, blp);
        row.addView(col, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rlp.setMargins(0, dp(label.equals("会话头像") ? 0 : 12), 0, 0);
        parent.addView(row, rlp);
    }

    private void refreshAvatarPreviews() {
        AvatarUtil.bind(companionAvatarBox, companionAvatarImage, companionAvatarFallback, this, AvatarUtil.ROLE_COMPANION, AppProfile.avatar(this));
        String user = AppProfile.user(this);
        String fallback = (user == null || user.isEmpty()) ? "我" : new String(Character.toChars(user.codePointAt(0)));
        AvatarUtil.bind(userAvatarBox, userAvatarImage, userAvatarFallback, this, AvatarUtil.ROLE_USER, fallback);
    }

    private void pickAvatar(int reqCode) {
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("image/*");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(i, reqCode);
        } catch (Exception e) {
            msgView.setText("打不开图片选择器");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if ((requestCode != REQ_PICK_COMPANION && requestCode != REQ_PICK_USER) || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        final String role = requestCode == REQ_PICK_COMPANION ? AvatarUtil.ROLE_COMPANION : AvatarUtil.ROLE_USER;
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                String err = null;
                try {
                    AvatarUtil.saveFromUri(getApplicationContext(), role, uri);
                } catch (Throwable e) {
                    err = String.valueOf(e.getMessage() == null ? "图片读取失败" : e.getMessage());
                }
                final String ferr = err;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        if (ferr != null) msgView.setText("头像设置失败：" + ferr);
                        else { msgView.setText(""); refreshAvatarPreviews(); }
                    }
                });
            }
        }, "avatar-save");
        t.setDaemon(true);
        t.start();
    }

    private void saveProfile() {
        String avatar = avatarInput.getText().toString().trim();
        String companion = companionInput.getText().toString().trim();
        String user = userInput.getText().toString().trim();
        if (avatar.isEmpty()) { msgView.setText("请填写头像字符"); return; }
        if (avatar.codePointCount(0, avatar.length()) > 1) { msgView.setText("文字头像只能填 1 个字符"); return; }
        if (companion.isEmpty()) { msgView.setText("请填写伙伴名称"); return; }
        if (user.isEmpty()) { msgView.setText("请填写使用者名称"); return; }
        if (companion.length() > 20) { msgView.setText("伙伴名称最多 20 个字符"); return; }
        if (user.length() > 20) { msgView.setText("使用者名称最多 20 个字符"); return; }
        AppProfile.save(this, companion, user, avatar);
        Toast.makeText(this, "已保存", Toast.LENGTH_SHORT).show();
        setResult(RESULT_OK, new Intent());
        goBack();
    }

    private void goBack() {
        finish();
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }

    @Override
    public void onBackPressed() {
        goBack();
    }
}
