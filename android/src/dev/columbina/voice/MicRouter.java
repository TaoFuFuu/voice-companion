package dev.columbina.voice;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;

import java.util.ArrayList;
import java.util.List;

/** 音频设备检测与路由：自动选择或按用户保存的输入/输出设备；支持蓝牙耳机(SCO)、有线耳麦、USB、内置麦克风/扬声器。 */
final class MicRouter {
    private static final String PREFS = "audio_route_prefs";
    private static final String KEY_INPUT = "input_device";
    private static final String KEY_OUTPUT = "output_device";
    private static boolean btModeRequested = false;

    private MicRouter() {}

    static String inputKey(Context c) {
        if (c == null) return "";
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_INPUT, "");
    }

    static String outputKey(Context c) {
        if (c == null) return "";
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_OUTPUT, "");
    }

    static void saveInput(Context c, String key) {
        if (c == null) return;
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_INPUT, key == null ? "" : key).apply();
    }

    static void saveOutput(Context c, String key) {
        if (c == null) return;
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_OUTPUT, key == null ? "" : key).apply();
    }

    static String deviceKey(AudioDeviceInfo d) {
        if (d == null) return "";
        String name = "";
        try { name = String.valueOf(d.getProductName()); } catch (Exception ignored) {}
        return d.getType() + "|" + name;
    }

    static boolean isBluetoothType(int t) {
        if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return true;
        return Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET;
    }

    static boolean hasBluetoothHeadset(AudioManager am) {
        if (am == null) return false;
        try {
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return true;
                if (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    /** 有蓝牙耳机或用户指定蓝牙设备时建立通话 SCO 通道，让耳机麦克风出现在输入列表。 */
    static void prepareRoute(AudioManager am, Context ctx) {
        if (am == null) return;
        boolean wantBt = hasBluetoothHeadset(am);
        String si = inputKey(ctx), so = outputKey(ctx);
        if (si.startsWith(AudioDeviceInfo.TYPE_BLUETOOTH_SCO + "|") || so.startsWith(AudioDeviceInfo.TYPE_BLUETOOTH_SCO + "|")) wantBt = true;
        if (Build.VERSION.SDK_INT >= 31) {
            if (si.startsWith(AudioDeviceInfo.TYPE_BLE_HEADSET + "|") || so.startsWith(AudioDeviceInfo.TYPE_BLE_HEADSET + "|")) wantBt = true;
        }
        if (wantBt) {
            try {
                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                btModeRequested = true;
                try { am.startBluetoothSco(); } catch (Exception ignored) {}
                try { am.setBluetoothScoOn(true); } catch (Exception ignored) {}
            } catch (Exception ignored) {}
        } else if (btModeRequested) {
            try { am.setMode(AudioManager.MODE_NORMAL); } catch (Exception ignored) {}
            btModeRequested = false;
        }
    }

    static void prepareRoute(AudioManager am) { prepareRoute(am, null); }

    static List<AudioDeviceInfo> getInputs(AudioManager am) {
        List<AudioDeviceInfo> out = new ArrayList<AudioDeviceInfo>();
        if (am == null) return out;
        try {
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_WIRED_HEADSET
                        || t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE
                        || t == AudioDeviceInfo.TYPE_BUILTIN_MIC
                        || (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                    out.add(d);
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    static List<AudioDeviceInfo> getOutputs(AudioManager am) {
        List<AudioDeviceInfo> out = new ArrayList<AudioDeviceInfo>();
        if (am == null) return out;
        try {
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER || t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                        || t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                        || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        || t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE
                        || (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER))) {
                    out.add(d);
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    static AudioDeviceInfo findSaved(AudioManager am, String key, boolean input) {
        if (am == null || key == null || key.isEmpty()) return null;
        List<AudioDeviceInfo> list = input ? getInputs(am) : getOutputs(am);
        for (AudioDeviceInfo d : list) if (key.equals(deviceKey(d))) return d;
        return null;
    }

    /** 自动优先级：蓝牙 SCO > 有线耳麦 > USB 耳麦 > 内置麦克风。 */
    static AudioDeviceInfo selectInput(AudioManager am) {
        if (am == null) return null;
        AudioDeviceInfo bt = null, wired = null, usb = null, builtin = null;
        for (AudioDeviceInfo d : getInputs(am)) {
            int t = d.getType();
            if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET)) { if (bt == null) bt = d; }
            else if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET) { if (wired == null) wired = d; }
            else if (t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE) { if (usb == null) usb = d; }
            else if (t == AudioDeviceInfo.TYPE_BUILTIN_MIC) { if (builtin == null) builtin = d; }
        }
        if (bt != null) return bt;
        if (wired != null) return wired;
        if (usb != null) return usb;
        return builtin;
    }

    /** 当前应该使用的输入：用户手动指定且在线优先，否则自动选择。 */
    static AudioDeviceInfo preferredInput(AudioManager am, Context ctx) {
        AudioDeviceInfo saved = findSaved(am, inputKey(ctx), true);
        if (saved != null) return saved;
        return selectInput(am);
    }

    /** 自动输出优先级：有线耳机 > USB > 蓝牙 SCO（通话中）> 蓝牙 LE > 蓝牙 A2DP > 手机扬声器。 */
    static AudioDeviceInfo selectOutput(AudioManager am) {
        if (am == null) return null;
        AudioDeviceInfo wired = null, usb = null, btSco = null, ble = null, btA2dp = null, speaker = null, earpiece = null;
        for (AudioDeviceInfo d : getOutputs(am)) {
            int t = d.getType();
            if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) { if (wired == null) wired = d; }
            else if (t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE) { if (usb == null) usb = d; }
            else if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) { if (btSco == null) btSco = d; }
            else if (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER)) { if (ble == null) ble = d; }
            else if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) { if (btA2dp == null) btA2dp = d; }
            else if (t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { if (speaker == null) speaker = d; }
            else if (t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) { if (earpiece == null) earpiece = d; }
        }
        if (wired != null) return wired;
        if (usb != null) return usb;
        if (btSco != null) return btSco;
        if (ble != null) return ble;
        if (btA2dp != null) return btA2dp;
        if (speaker != null) return speaker;
        return earpiece;
    }

    /** 当前应该使用的输出：用户手动指定且在线优先，否则按优先级自动选择。 */
    static AudioDeviceInfo preferredOutput(AudioManager am, Context ctx) {
        AudioDeviceInfo saved = findSaved(am, outputKey(ctx), false);
        if (saved != null) return saved;
        return selectOutput(am);
    }

    static String typeLabel(int t) {
        if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return "蓝牙耳机(SCO 通话)";
        if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return "蓝牙耳机(A2DP 媒体)";
        if (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET) return "蓝牙 LE 耳机";
        if (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_SPEAKER) return "蓝牙 LE 音箱";
        if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET) return "有线耳麦";
        if (t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) return "有线耳机";
        if (t == AudioDeviceInfo.TYPE_USB_HEADSET) return "USB 耳麦";
        if (t == AudioDeviceInfo.TYPE_USB_DEVICE) return "USB 音频设备";
        if (t == AudioDeviceInfo.TYPE_BUILTIN_MIC) return "手机麦克风";
        if (t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return "手机扬声器";
        if (t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) return "手机听筒";
        return "类型 " + t;
    }

    static String describe(AudioDeviceInfo d) {
        if (d == null) return "自动（系统默认）";
        String name = "";
        try { name = String.valueOf(d.getProductName()); } catch (Exception ignored) {}
        return typeLabel(d.getType()) + (name == null || name.isEmpty() || "null".equals(name) ? "" : " · " + name);
    }

    static String brief(AudioDeviceInfo d) {
        if (d == null) return "自动";
        return typeLabel(d.getType());
    }

    static void cleanup(AudioManager am) {
        if (am == null) return;
        try { am.stopBluetoothSco(); } catch (Exception ignored) {}
        try { am.setBluetoothScoOn(false); } catch (Exception ignored) {}
        if (Build.VERSION.SDK_INT >= 31) {
            try { am.clearCommunicationDevice(); } catch (Exception ignored) {}
        }
        try { am.setMode(AudioManager.MODE_NORMAL); } catch (Exception ignored) {}
        btModeRequested = false;
    }
}
