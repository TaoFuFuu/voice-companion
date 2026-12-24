package dev.columbina.voice;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Size;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;

import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * 扫一扫配对：Camera2 预览 + ZXing 解 QR；识别到有效配对链接/token 后把原文回传给
 * MainActivity，由它保存并自动开始通话。只认哥伦比娅配对码，其它二维码只提示、不退出。
 */
public class QRScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    public static final String EXTRA_QR_TEXT = "qr_text";
    private static final int REQ_CAMERA = 4301;

    private TextureView textureView;
    private TextView statusView;
    private CameraManager cameraManager;
    private String cameraId;
    private CameraCharacteristics characteristics;
    private Size previewSize;
    private int sensorOrientation = 90;
    private CameraDevice cameraDevice;
    private CameraCaptureSession captureSession;
    private ImageReader imageReader;
    private Surface previewSurface;
    private HandlerThread cameraThread;
    private Handler cameraHandler;
    private boolean surfaceReady = false;
    private boolean permissionAsked = false;
    private boolean decoded = false;
    private boolean closing = false;
    private long lastDecodeAt = 0;
    private long lastInvalidAt = 0;

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setResult(RESULT_CANCELED);
        try {
            getWindow().setStatusBarColor(Color.BLACK);
            getWindow().setNavigationBarColor(Color.BLACK);
        } catch (Exception ignored) {}

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        textureView = new TextureView(this);
        textureView.setSurfaceTextureListener(this);
        root.addView(textureView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        root.addView(new GuideView(this), new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.VERTICAL);
        top.setPadding(dp(22), dp(24), dp(22), dp(14));
        top.setBackgroundColor(0x66000000);
        TextView title = new TextView(this);
        title.setText("扫一扫配对");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        top.addView(title);
        FrameLayout.LayoutParams topLp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        topLp.gravity = Gravity.TOP;
        root.addView(top, topLp);

        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.HORIZONTAL);
        bottom.setGravity(Gravity.CENTER_VERTICAL);
        bottom.setPadding(dp(22), dp(12), dp(18), dp(18));
        bottom.setBackgroundColor(0x66000000);
        statusView = new TextView(this);
        statusView.setText("对准二维码");
        statusView.setTextColor(Color.WHITE);
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        bottom.addView(statusView, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        Button back = new Button(this);
        back.setText("返回");
        back.setAllCaps(false);
        back.setTextColor(Color.WHITE);
        back.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        back.setMinHeight(0);
        back.setMinimumHeight(0);
        back.setMinWidth(0);
        back.setMinimumWidth(0);
        back.setPadding(dp(16), dp(8), dp(16), dp(8));
        GradientDrawable backBg = new GradientDrawable();
        backBg.setColor(0x33FFFFFF);
        backBg.setCornerRadius(dp(18));
        back.setBackground(backBg);
        back.setStateListAnimator(null);
        back.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { finish(); }
        });
        bottom.addView(back, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        FrameLayout.LayoutParams bottomLp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        bottomLp.gravity = Gravity.BOTTOM;
        root.addView(bottom, bottomLp);

        setContentView(root);
    }

    @Override
    protected void onResume() {
        super.onResume();
        decoded = false;
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            if (textureView.isAvailable()) {
                surfaceReady = true;
                maybeStartCamera();
            }
        } else if (!permissionAsked) {
            permissionAsked = true;
            statusView.setText("需要相机权限");
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
        } else {
            statusView.setText("没有相机权限");
        }
    }

    @Override
    protected void onPause() {
        closeCamera();
        super.onPause();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_CAMERA) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            statusView.setText("对准二维码");
            if (textureView.isAvailable()) {
                surfaceReady = true;
                maybeStartCamera();
            }
        } else {
            statusView.setText("没有相机权限");
        }
    }

    @Override
    public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) {
        surfaceReady = true;
        maybeStartCamera();
        configureTransform(width, height);
    }

    @Override
    public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {
        configureTransform(width, height);
    }

    @Override
    public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
        surfaceReady = false;
        return true;
    }

    @Override
    public void onSurfaceTextureUpdated(SurfaceTexture surface) {}

    private void setStatus(final String text) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (!isFinishing() && statusView != null) statusView.setText(text);
            }
        });
    }

    private void maybeStartCamera() {
        if (decoded || closing || cameraDevice != null || cameraThread != null) return;
        if (!surfaceReady || previewSurface != null) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        if (!textureView.isAvailable()) return;
        try {
            if (cameraManager == null) cameraManager = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
            chooseCamera();
            SurfaceTexture texture = textureView.getSurfaceTexture();
            if (texture == null) return;
            texture.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
            previewSurface = new Surface(texture);
            startBackgroundThread();
            statusView.setText("对准二维码");
            cameraManager.openCamera(cameraId, cameraStateCallback, cameraHandler);
        } catch (Exception e) {
            closeCamera();
            statusView.setText("打不开相机：" + safeMessage(e));
        }
    }

    private void chooseCamera() throws CameraAccessException {
        cameraId = null;
        characteristics = null;
        if (cameraManager == null) throw new IllegalStateException("取不到相机服务");
        for (String id : cameraManager.getCameraIdList()) {
            CameraCharacteristics ch = cameraManager.getCameraCharacteristics(id);
            Integer facing = ch.get(CameraCharacteristics.LENS_FACING);
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                cameraId = id;
                characteristics = ch;
                break;
            }
            if (cameraId == null) {
                cameraId = id;
                characteristics = ch;
            }
        }
        if (cameraId == null || characteristics == null) throw new IllegalStateException("没有可用相机");
        Integer orient = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION);
        sensorOrientation = orient == null ? 90 : orient;
        StreamConfigurationMap map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        if (map == null) throw new IllegalStateException("相机不支持预览");
        Size[] sizes = map.getOutputSizes(android.graphics.ImageFormat.YUV_420_888);
        if (sizes == null || sizes.length == 0) sizes = map.getOutputSizes(android.graphics.ImageFormat.JPEG);
        if (sizes == null || sizes.length == 0) throw new IllegalStateException("相机没有可用输出尺寸");
        // 选 1280×720 附近、不超过约 1280×960 的预览尺寸，兼顾扫码清晰度和解码速度。
        long cap = 1280L * 960L;
        Size best = null;
        long bestScore = Long.MAX_VALUE;
        for (Size s : sizes) {
            if (s == null) continue;
            long area = (long) s.getWidth() * s.getHeight();
            if (area > cap || area <= 0) continue;
            long score = Math.abs(area - 1280L * 720L);
            if (best == null || score < bestScore) {
                best = s;
                bestScore = score;
            }
        }
        if (best == null) {
            for (Size s : sizes) {
                if (s == null) continue;
                long area = (long) s.getWidth() * s.getHeight();
                if (best == null || area < (long) best.getWidth() * best.getHeight()) best = s;
            }
        }
        previewSize = best;
        if (previewSize == null) throw new IllegalStateException("相机没有可用输出尺寸");
    }

    private void startBackgroundThread() {
        if (cameraThread != null) return;
        cameraThread = new HandlerThread("columbina-qr-camera");
        cameraThread.start();
        cameraHandler = new Handler(cameraThread.getLooper());
    }

    private void stopBackgroundThread() {
        HandlerThread t = cameraThread;
        cameraThread = null;
        cameraHandler = null;
        if (t != null) {
            try { t.quitSafely(); } catch (Exception ignored) {}
            try { t.join(800); } catch (Exception ignored) {}
        }
    }

    private final CameraDevice.StateCallback cameraStateCallback = new CameraDevice.StateCallback() {
        @Override public void onOpened(CameraDevice camera) {
            if (closing || isFinishing() || cameraHandler == null) {
                try { camera.close(); } catch (Exception ignored) {}
                return;
            }
            cameraDevice = camera;
            createPreviewSession();
        }

        @Override public void onDisconnected(CameraDevice camera) {
            try { camera.close(); } catch (Exception ignored) {}
            if (cameraDevice == camera) cameraDevice = null;
        }

        @Override public void onError(CameraDevice camera, int error) {
            try { camera.close(); } catch (Exception ignored) {}
            if (cameraDevice == camera) cameraDevice = null;
            setStatus("相机出错：" + error);
        }
    };

    private void createPreviewSession() {
        try {
            if (cameraDevice == null || previewSurface == null || cameraHandler == null) return;
            if (imageReader != null) { try { imageReader.close(); } catch (Exception ignored) {} }
            imageReader = ImageReader.newInstance(previewSize.getWidth(), previewSize.getHeight(), android.graphics.ImageFormat.YUV_420_888, 2);
            imageReader.setOnImageAvailableListener(imageListener, cameraHandler);
            List<Surface> targets = new ArrayList<>();
            targets.add(previewSurface);
            targets.add(imageReader.getSurface());
            cameraDevice.createCaptureSession(targets, new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession session) {
                    if (closing || cameraDevice == null || imageReader == null || previewSurface == null) {
                        try { session.close(); } catch (Exception ignored) {}
                        return;
                    }
                    captureSession = session;
                    try {
                        CaptureRequest.Builder b = cameraDevice.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        b.addTarget(previewSurface);
                        b.addTarget(imageReader.getSurface());
                        b.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
                        Integer maxAf = null;
                        if (characteristics != null) {
                            CameraCharacteristics.Key<int[]> k = CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES;
                            int[] modes = characteristics.get(k);
                            if (modes != null) {
                                for (int m : modes) {
                                    if (m == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) {
                                        b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                                        break;
                                    }
                                }
                            }
                        }
                        session.setRepeatingRequest(b.build(), null, cameraHandler);
                    } catch (Exception e) {
                        setStatus("相机启动失败：" + safeMessage(e));
                    }
                }

                @Override public void onConfigureFailed(CameraCaptureSession session) {
                    setStatus("相机配置失败");
                }
            }, cameraHandler);
        } catch (Exception e) {
            setStatus("相机启动失败：" + safeMessage(e));
        }
    }

    private final ImageReader.OnImageAvailableListener imageListener = new ImageReader.OnImageAvailableListener() {
        @Override public void onImageAvailable(ImageReader reader) {
            Image image = null;
            try {
                image = reader.acquireLatestImage();
                if (image == null || decoded) return;
                long now = SystemClock.elapsedRealtime();
                if (now - lastDecodeAt < 180) return;
                lastDecodeAt = now;
                byte[] luminance = extractLuminance(image);
                if (luminance == null) return;
                String text = decodeQrLuminance(luminance, image.getWidth(), image.getHeight());
                if (text != null && !text.isEmpty()) handleQrText(text);
            } catch (Throwable ignored) {
                // 相机帧偶发异常：丢掉这一帧，下一帧继续。
            } finally {
                if (image != null) {
                    try { image.close(); } catch (Exception ignored) {}
                }
            }
        }
    };

    private static byte[] extractLuminance(Image image) {
        try {
            int w = image.getWidth();
            int h = image.getHeight();
            if (w <= 0 || h <= 0) return null;
            Image.Plane plane = image.getPlanes()[0]; // Y plane
            ByteBuffer buf = plane.getBuffer();
            int rowStride = plane.getRowStride();
            int pixelStride = plane.getPixelStride();
            if (rowStride <= 0 || pixelStride <= 0) return null;
            byte[] out = new byte[w * h];
            int pos = buf.position();
            if (pixelStride == 1) {
                for (int row = 0; row < h; row++) {
                    int start = pos + row * rowStride;
                    if (start < 0 || start + w > buf.limit()) return null;
                    ByteBuffer dup = buf.duplicate();
                    dup.position(start);
                    dup.get(out, row * w, w);
                }
            } else {
                for (int row = 0; row < h; row++) {
                    for (int col = 0; col < w; col++) {
                        int p = pos + row * rowStride + col * pixelStride;
                        if (p < 0 || p >= buf.limit()) return null;
                        out[row * w + col] = buf.get(p);
                    }
                }
            }
            return out;
        } catch (Throwable e) {
            return null;
        }
    }

    /** 纯亮度数组 → QR 文本；抽成静态方法，JVM 上也能用生成的二维码图验证。 */
    static String decodeQrLuminance(byte[] luminance, int width, int height) {
        if (luminance == null || width <= 0 || height <= 0 || luminance.length < width * height) return null;
        MultiFormatReader reader = new MultiFormatReader();
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Arrays.asList(BarcodeFormat.QR_CODE));
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
        reader.setHints(hints);
        try {
            PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(luminance, width, height, 0, 0, width, height, false);
            BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(source));
            Result result = reader.decodeWithState(bitmap);
            return result == null ? null : result.getText();
        } catch (Throwable e) {
            return null;
        } finally {
            try { reader.reset(); } catch (Exception ignored) {}
        }
    }

    private void handleQrText(final String text) {
        if (decoded) return;
        if (MainActivity.parsePairing(text) == null) {
            long now = SystemClock.elapsedRealtime();
            if (now - lastInvalidAt > 1800) {
                lastInvalidAt = now;
                setStatus("不是有效的配对二维码");
            }
            return;
        }
        decoded = true;
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (isFinishing()) return;
                statusView.setText("识别成功，正在连接…");
                Intent data = new Intent();
                data.putExtra(EXTRA_QR_TEXT, text.trim());
                setResult(RESULT_OK, data);
                finish();
            }
        });
    }

    private void closeCamera() {
        closing = true;
        if (captureSession != null) { try { captureSession.close(); } catch (Exception ignored) {} captureSession = null; }
        if (imageReader != null) { try { imageReader.close(); } catch (Exception ignored) {} imageReader = null; }
        if (cameraDevice != null) { try { cameraDevice.close(); } catch (Exception ignored) {} cameraDevice = null; }
        if (previewSurface != null) { try { previewSurface.release(); } catch (Exception ignored) {} previewSurface = null; }
        stopBackgroundThread();
        closing = false;
    }

    private void configureTransform(int viewWidth, int viewHeight) {
        try {
            if (previewSize == null || viewWidth <= 0 || viewHeight <= 0) return;
            int rotation = getWindowManager().getDefaultDisplay().getRotation();
            Matrix matrix = new Matrix();
            RectF viewRect = new RectF(0, 0, viewWidth, viewHeight);
            if (rotation == Surface.ROTATION_0 || rotation == Surface.ROTATION_180) {
                RectF bufferRect = new RectF(0, 0, previewSize.getHeight(), previewSize.getWidth());
                float centerX = bufferRect.centerX();
                float centerY = bufferRect.centerY();
                bufferRect.offset(centerX - viewRect.centerX(), centerY - viewRect.centerY());
                matrix.setRectToRect(viewRect, bufferRect, Matrix.ScaleToFit.FILL);
                float scale = Math.max((float) viewHeight / previewSize.getHeight(), (float) viewWidth / previewSize.getWidth());
                matrix.postScale(scale, scale, centerX, centerY);
                matrix.postRotate(90 * (rotation - 2), centerX, centerY);
            } else if (rotation == Surface.ROTATION_90 || rotation == Surface.ROTATION_270) {
                matrix.postRotate(90 * (rotation - 2), viewRect.centerX(), viewRect.centerY());
            }
            textureView.setTransform(matrix);
        } catch (Exception ignored) {}
    }

    private static String safeMessage(Exception e) {
        String m = e == null ? "" : String.valueOf(e.getMessage());
        return m.isEmpty() ? (e == null ? "未知错误" : e.getClass().getSimpleName()) : m;
    }

    /** 取景框：压暗四周，中间留出方形扫码区。 */
    private static class GuideView extends View {
        private final Paint dimPaint = new Paint();
        private final Paint framePaint = new Paint();
        private float density;

        GuideView(Context context) {
            super(context);
            density = context.getResources().getDisplayMetrics().density;
            dimPaint.setColor(0x66000000);
            dimPaint.setStyle(Paint.Style.FILL);
            framePaint.setColor(0xFFD9B36C);
            framePaint.setStyle(Paint.Style.STROKE);
            framePaint.setStrokeWidth(3f * density);
            framePaint.setAntiAlias(true);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth();
            float h = getHeight();
            float side = Math.min(w, h) * 0.68f;
            float left = (w - side) / 2f;
            float top = (h - side) / 2f - 40f * density;
            if (top < 120f * density) top = (h - side) / 2f;
            canvas.drawRect(0, 0, w, top, dimPaint);
            canvas.drawRect(0, top + side, w, h, dimPaint);
            canvas.drawRect(0, top, left, top + side, dimPaint);
            canvas.drawRect(left + side, top, w, top + side, dimPaint);
            float corner = 26f * density;
            float r = left + side;
            float b = top + side;
            canvas.drawLine(left, top, left + corner, top, framePaint);
            canvas.drawLine(left, top, left, top + corner, framePaint);
            canvas.drawLine(r, top, r - corner, top, framePaint);
            canvas.drawLine(r, top, r, top + corner, framePaint);
            canvas.drawLine(left, b, left + corner, b, framePaint);
            canvas.drawLine(left, b, left, b - corner, framePaint);
            canvas.drawLine(r, b, r - corner, b, framePaint);
            canvas.drawLine(r, b, r, b - corner, framePaint);
        }
    }
}
