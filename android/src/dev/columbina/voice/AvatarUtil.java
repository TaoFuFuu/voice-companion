package dev.columbina.voice;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Outline;
import android.net.Uri;
import android.util.LruCache;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;

/** 本机会话头像：人物头像图片存 App 私有目录，加载时缩到小尺寸、圆形裁剪，避免大图占内存。 */
final class AvatarUtil {
    static final String ROLE_COMPANION = "companion";
    static final String ROLE_USER = "user";
    private static final int MAX_STORED = 320;
    private static final LruCache<String, Bitmap> CACHE = new LruCache<>(6);

    private AvatarUtil() {}

    static File avatarFile(Context c, String role) {
        return new File(c.getFilesDir(), "avatar_" + (ROLE_USER.equals(role) ? ROLE_USER : ROLE_COMPANION) + ".jpg");
    }

    private static int sampleSize(int w, int h, int target) {
        int n = 1;
        while (w / (n * 2) >= target && h / (n * 2) >= target) n *= 2;
        return Math.max(1, n);
    }

    /** 把选中的图片裁成方形、缩放后保存到私有目录；只保留一份小图。 */
    static void saveFromUri(Context c, String role, Uri uri) throws Exception {
        InputStream in1 = null;
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try {
            in1 = c.getContentResolver().openInputStream(uri);
            if (in1 == null) throw new Exception("读不到图片");
            BitmapFactory.decodeStream(in1, null, bounds);
        } finally {
            try { if (in1 != null) in1.close(); } catch (Exception ignored) {}
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new Exception("不是有效的图片");
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, MAX_STORED);
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        InputStream in2 = null;
        Bitmap decoded = null;
        Bitmap square = null;
        Bitmap scaled = null;
        try {
            in2 = c.getContentResolver().openInputStream(uri);
            if (in2 == null) throw new Exception("读不到图片");
            decoded = BitmapFactory.decodeStream(in2, null, opts);
            if (decoded == null) throw new Exception("图片解码失败");
            int w = decoded.getWidth(), h = decoded.getHeight();
            int side = Math.min(w, h);
            int x = (w - side) / 2, y = (h - side) / 2;
            square = Bitmap.createBitmap(decoded, x, y, side, side);
            int target = Math.min(MAX_STORED, side);
            scaled = (side == target) ? square : Bitmap.createScaledBitmap(square, target, target, true);
            File dst = avatarFile(c, role);
            File tmp = new File(c.getFilesDir(), dst.getName() + ".tmp");
            FileOutputStream out = null;
            try {
                out = new FileOutputStream(tmp);
                if (!scaled.compress(Bitmap.CompressFormat.JPEG, 90, out)) throw new Exception("图片保存失败");
                out.flush();
            } finally {
                try { if (out != null) out.close(); } catch (Exception ignored) {}
            }
            if (dst.exists()) dst.delete();
            if (!tmp.renameTo(dst)) {
                FileInputStream fis = null;
                FileOutputStream fos = null;
                try {
                    fis = new FileInputStream(tmp);
                    fos = new FileOutputStream(dst);
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = fis.read(buf)) > 0) fos.write(buf, 0, n);
                    fos.flush();
                } finally {
                    try { if (fis != null) fis.close(); } catch (Exception ignored) {}
                    try { if (fos != null) fos.close(); } catch (Exception ignored) {}
                    tmp.delete();
                }
            }
            CACHE.evictAll();
        } finally {
            try { if (in2 != null) in2.close(); } catch (Exception ignored) {}
            if (decoded != null && !decoded.isRecycled()) decoded.recycle();
            if (square != null && square != decoded && !square.isRecycled()) square.recycle();
            if (scaled != null && scaled != square && scaled != decoded && !scaled.isRecycled()) scaled.recycle();
        }
    }

    static void clearAvatar(Context c, String role) {
        try {
            File f = avatarFile(c, role);
            if (f.exists()) f.delete();
            CACHE.evictAll();
        } catch (Exception ignored) {}
    }

    static boolean hasAvatar(Context c, String role) {
        File f = avatarFile(c, role);
        return f.isFile() && f.length() > 0;
    }

    /** 绑定到一个圆形头像：有图片就显示图片，否则显示文字头像。 */
    static void bind(final FrameLayout box, ImageView image, TextView fallback, Context c, String role, String fallbackChar) {
        File f = avatarFile(c, role);
        Bitmap bm = loadCached(f, role);
        image.setClipToOutline(true);
        try {
            image.setOutlineProvider(new ViewOutlineProvider() {
                @Override public void getOutline(View view, Outline outline) {
                    outline.setOval(0, 0, view.getWidth(), view.getHeight());
                }
            });
        } catch (Exception ignored) {}
        image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        if (bm != null) {
            image.setImageBitmap(bm);
            image.setVisibility(View.VISIBLE);
            fallback.setVisibility(View.GONE);
        } else {
            image.setImageDrawable(null);
            image.setVisibility(View.GONE);
            fallback.setText(fallbackChar == null || fallbackChar.isEmpty() ? "伴" : fallbackChar);
            fallback.setVisibility(View.VISIBLE);
        }
    }

    private static Bitmap loadCached(File f, String role) {
        if (!f.isFile() || f.length() <= 0) return null;
        String key = role + ':' + f.lastModified() + ':' + f.length();
        Bitmap hit = CACHE.get(key);
        if (hit != null && !hit.isRecycled()) return hit;
        Bitmap bm = null;
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(f.getAbsolutePath(), o);
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sampleSize(Math.max(1, o.outWidth), Math.max(1, o.outHeight), 160);
            bm = BitmapFactory.decodeFile(f.getAbsolutePath(), opts);
        } catch (Throwable ignored) {}
        if (bm != null) CACHE.put(key, bm);
        return bm;
    }
}
