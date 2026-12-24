package dev.columbina.voice;

import android.app.Activity;
import android.app.Dialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** 与 App 暖白/藏青/金色风格一致的提示弹窗，替换突兀的系统默认 AlertDialog。 */
final class AppDialog {
    private static final int C_INK = 0xFF132A3A;
    private static final int C_MUTED = 0xFF8A94A3;
    private static final int C_LINE = 0xFFEAE5DB;
    private static final int C_TEXT = 0xFF52606D;

    private AppDialog() {}

    private static int dp(Activity a, int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, a.getResources().getDisplayMetrics());
    }

    private static GradientDrawable rounded(int color, int radiusDp, Activity a) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(a, radiusDp));
        return g;
    }

    private static Button pill(Activity a, String text, boolean primary, int horizontal, int vertical) {
        Button b = new Button(a);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        b.setTypeface(null, Typeface.BOLD);
        b.setTextColor(primary ? Color.WHITE : C_MUTED);
        int bg = primary ? C_INK : 0x00FFFFFF;
        int ripple = primary ? 0x33FFFFFF : 0x18132A3A;
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(ripple), rounded(bg, 14, a), null));
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(a, horizontal), dp(a, vertical), dp(a, horizontal), dp(a, vertical));
        b.setStateListAnimator(null);
        return b;
    }

    static void show(final Activity a, String title, String message, String positiveText, final Runnable onPositive, String negativeText) {
        if (a == null || a.isFinishing() || a.isDestroyed()) return;
        try {
            final Dialog dialog = new Dialog(a);
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            LinearLayout card = new LinearLayout(a);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(a, 22), dp(a, 22), dp(a, 22), dp(a, 16));
            GradientDrawable bg = rounded(Color.WHITE, 22, a);
            bg.setStroke(dp(a, 1), C_LINE);
            card.setBackground(bg);

            TextView titleView = new TextView(a);
            titleView.setText(title);
            titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
            titleView.setTextColor(C_INK);
            titleView.setTypeface(null, Typeface.BOLD);
            card.addView(titleView);

            TextView msgView = new TextView(a);
            msgView.setText(message);
            msgView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            msgView.setTextColor(C_TEXT);
            msgView.setLineSpacing(dp(a, 3), 1f);
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            mlp.topMargin = dp(a, 10);
            card.addView(msgView, mlp);

            LinearLayout btnRow = new LinearLayout(a);
            btnRow.setOrientation(LinearLayout.HORIZONTAL);
            btnRow.setGravity(Gravity.CENTER_VERTICAL | Gravity.END);
            Button positive = pill(a, positiveText, true, 18, 10);
            positive.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    dialog.dismiss();
                    if (onPositive != null) onPositive.run();
                }
            });
            btnRow.addView(positive, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            if (negativeText != null && !negativeText.isEmpty()) {
                Button negative = pill(a, negativeText, false, 14, 10);
                negative.setOnClickListener(new View.OnClickListener() {
                    @Override public void onClick(View v) { dialog.dismiss(); }
                });
                LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                nlp.rightMargin = dp(a, 6);
                btnRow.addView(negative, 0, nlp);
            }
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            blp.topMargin = dp(a, 18);
            card.addView(btnRow, blp);

            dialog.setContentView(card);
            Window w = dialog.getWindow();
            if (w != null) {
                w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
                w.setDimAmount(0.42f);
                WindowManager.LayoutParams lp = new WindowManager.LayoutParams();
                lp.copyFrom(w.getAttributes());
                lp.width = (int) (a.getResources().getDisplayMetrics().widthPixels * 0.86f);
                lp.height = WindowManager.LayoutParams.WRAP_CONTENT;
                w.setAttributes(lp);
            }
            dialog.setCanceledOnTouchOutside(true);
            dialog.show();
        } catch (Exception e) {
            try { android.widget.Toast.makeText(a, title + "：" + message, android.widget.Toast.LENGTH_SHORT).show(); } catch (Exception ignored) {}
        }
    }
}
