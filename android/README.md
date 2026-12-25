版本 v0.6.11 / versionCode 20

# dsh-voice-android · 声伴（Voice Companion）Android 原生语音端

给 `F:\dsh\voice` 的手机端原生 Android App：解决浏览器切后台/锁屏后麦克风和 WebSocket 被系统暂停的问题，同时做成可给不同伙伴、不同音色使用的通用开源形态（v0.6.0 起不再写死「哥伦比娅」）。

## 产物

- `dist/voice-companion-android.apk`（v0.6.6，约 469 KB；Android 桌面显示名「声伴」；包名改为 `dev.voicecompanion.app`（彻底去掉旧包身份，系统「应用信息」明确显示「声伴」；因为换了包名，安装后会和旧版「哥伦比娅语音」并存，需要先卸载旧版），versionCode 15 / versionName `0.6.6`，minSdk 26 / targetSdk 34；v2+v3 签名；debug 本地证书与旧版同一把 key，但包名已变，不能直接覆盖旧「哥伦比娅语音」，请先卸载旧版再安装）
- 同一份 APK 放在 `F:\dsh\voice\public\voice-companion-android.apk`，本机语音服务启动后可经 `https://120-24-60-22.sslip.io/voice-companion-android.apk` 下载（旧的 `columbina-voice-android.apk` 文件名与路由已停用）。
- APK 里没有任何 token / API key。配对链接、个人资料、会话头像只存在手机 App 私有目录。

## 功能

1. **三页底部导航**（通话 / 聊天 / 我的）：暖白底、白色圆角卡片、藏青/金色；矢量图标 + 滑动胶囊指示器；页面淡入上滑切换。通话由独立前台 `VoiceCallService` 维持，切页、切 App、锁屏都不中断。
2. **通话页**：状态卡、扫一扫配对（Camera2 + ZXing，识别后自动保存并连接）、开始通话/挂断、电池设置；手动配对链接折叠。
3. **通话状态栏 + 锁屏**：
   - `VoiceCallService` 用新通知渠道 `voice_companion_call_v2`（IMPORTANCE_HIGH、静音无振动、`VISIBILITY_PUBLIC`、`lockscreenVisibility=PUBLIC`）保持常驻通知；标题「伙伴名 · 通话中」，正文随状态更新（正在连接/正在听/正在想/听到文字/伙伴回复/错误），带「挂断」动作，状态栏图标常驻。
   - 通话中屏幕熄灭不释放 `PARTIAL_WAKE_LOCK`，AudioRecord/MediaPlayer/WebSocket 继续；注册 `ACTION_SCREEN_OFF` 广播，在锁屏时重新刷新通知并附带全屏通知 PendingIntent，由 `CallScreenActivity`（`showWhenLocked` + `turnScreenOn`）在锁屏上显示头像、伙伴名、当前状态、通话计时、挂断/解锁按钮；解锁后自动关闭锁屏页，服务继续。
   - 需要在清单声明 `USE_FULL_SCREEN_INTENT`；Android 14+ 若用户关闭了该应用的「全屏通知」权限，`canUseFullScreenIntent()` 会为 false，此时不会自动弹出锁屏全屏页，但常驻通知本身仍公开显示在锁屏上。
4. **聊天页**：读 `GET /api/history`（最近 400 条）显示对话气泡，气泡带**会话头像**（伙伴头像/我的头像，图片存私有目录，无图片用文字头像）；监听 `ACTION_CHAT` 广播显示通话实时流式回复；底部新增输入框 + 发送按钮：
   - **未通话**：聊天页自己建一条 info WebSocket，发送 `{type:"chat",speak:false}`，服务端只回文字不调用 TTS；流式事件直接写进聊天气泡，结束刷新历史。
   - **通话中**：输入文字通过 `VoiceCallService.ACTION_SEND_TEXT` 经通话中的 WS 发送 `{type:"call_chat"}`，服务端走同一会话回复并合成语音，由前台 Service 播放；聊天页同时收到用户消息与流式回复。
   - 消息长度上限 2000 字；中文/英文均可；出错会显示在状态行或错误气泡。
5. **我的**：顶部个人卡片显示头像、伙伴名、使用者名 + 版本，**整张卡片可点**，打开 `ProfileEditActivity`（新页面，顶部返回箭头 + 系统返回）：可改伙伴名称、使用者名称、文字头像，并可从相册选择/清除**会话头像**（伙伴头像）与**我的头像**；头像会立即用于「我的」和聊天气泡。下面两行状态（通话状态 / 配对服务器）；再下面一个**「设置」按钮/卡片**，点开 `SettingsActivity`（新页面，顶部返回箭头 + 系统返回）。
6. **设置页**（独立 `SettingsActivity`）：顶部「刷新 + 返回」；
   - **克隆音色**入口 → `VoiceCloneActivity`（新页面，顶部返回）：页面顶部展示「当前音色」（GET /api/voice 读取 voice/model/是否克隆/preconfigured，未配对/未配置/失败都有说明）；填音色名称（字母/数字/_/-，≤64）、参考音频文字稿（≤2000 字）、选择音频（mp3/wav/m4a/flac/ogg/webm，8–10 秒、≤10MB），上传调用服务端 `POST /api/voice/upload`，成功后写回 `tts.voice`，页面当前音色立刻更新并提示已同步到 DSH，按钮变为「返回」，下一句合成生效。依赖电脑端已配置可用的云端 TTS（当前按硅基流动 `/v1/uploads/audio/voice` JSON/base64 形态）。
   - **语音策略**两组（与 v0.3.0 语义/字段范围不变，存服务端 `data\app-settings.json`）：连续语音合并（等待时间秒 0–60、最长等待秒 1–600、最多条数 1–100；关总开关走默认 2/8/6 秒/条）、回复中消息补送（池上限 1–1000、每轮补送 1–500 段；关总开关走默认 barge-in 打断）。两个总开关始终可点、字段随总开关启停；「保存设置」只在请求中临时禁用；当前生效值显示一行小字。v0.6.1：设置改为「本机优先」——LocalSettings 把策略副本和未同步标记存进本机 SharedPreferences，没配对/服务离线时也能修改保存、返回重进仍保留且本地生效值摘要同步更新；保存时先写本机，再尝试 POST 服务端，成功显示「已保存并同步」，未配对显示「已保存在本机，配对后自动同步」，同步失败显示原因并保留本机值；配对/回到 App（MainActivity onStart/connectUsingLink）或再次打开设置页/点刷新会自动补发 POST 并清除 pending。所有未配对/连接失败提示弹窗改用 AppDialog（白底 22dp 圆角、藏青标题、灰色正文、藏青/透明胶囊按钮），不再用系统 AlertDialog/Toast 代替。
7. **未配对/失败提示**：未配对点发送不会清空输入，会弹出「还没有配对」说明并给「去通话配对」按钮；连接语音服务失败或配对失效会弹窗说明原因并把文字填回输入框；服务端返回错误除错误气泡外也会 Toast 提示。
8. **通用化/开源**：全新安装默认档案「我的伙伴 / 我 / 文字头像 伴」（旧包名不同，手机端旧配对/资料不会继承，需要重新扫码配对并在资料页改成哥伦比娅/桃FuFuu/娅；服务器端配置和克隆音色不受影响）。通知标题、锁屏页、聊天头像都读本机资料。应用名改为「声伴」（系统设置→应用信息里显示的名称；v0.5.1 起启动时还会清掉旧版残留的「哥伦比娅语音通话」通知渠道），APK 文件名改为 `voice-companion-android.apk`；包名改为 `dev.voicecompanion.app`、`android:label="声伴"` 直接写在 application 上；Java 类名与 intent action 仍保留旧字符串但用户不可见。因换包名，新安装不会继承旧版配对与资料（服务器端配置/策略/克隆音色不受影响），重新扫码并设置资料即可；旧版「哥伦比娅语音」可直接卸载。

## 技术实现

- 纯 Java（无 AndroidX/Gradle），OkHttp 3.14.9 + Okio 1.17.2 + ZXing core 3.5.3（`libs/`）。
- `MainActivity`：三页 `FrameLayout` + 自定义底部页签/胶囊动画；聊天历史 `/api/history` + `ACTION_CHAT` 广播 + info/call 两种发送通道；「我的」页跳转 `ProfileEditActivity` / `SettingsActivity`。
- `ProfileEditActivity`：资料与文字头像字段写 `AppProfile`（SharedPreferences：键 `profile_companion/profile_user/profile_avatar` + `pairing_link`）；相册通过 `ACTION_OPEN_DOCUMENT` 取图，`AvatarUtil.saveFromUri` 在后台线程按 320px 采样、中心裁方、JPEG 压缩保存到 `filesDir/avatar_companion.jpg` 或 `avatar_user.jpg`，读写均 try/finally 关流并 recycle 中间 Bitmap；`AvatarUtil` 用 6 项 `LruCache` 复用 160px 小图，存/清头像时 evict，避免几百条聊天重复解码造成内存膨胀。`clearAvatar` 删除文件并回退文字头像。
- `SettingsActivity`：自建 OkHttpClient（连接 4s/读 10s/写 8s），GET/POST `/api/settings`，Bearer 来自本机配对；请求回调在 UI 线程并检查 `isFinishing()/isDestroyed()`，`onDestroy` 先 `cancelAll()` 再 shutdown executor + evict 连接池；开关/字段/保存逻辑与旧版一致。
- `VoiceCloneActivity`：系统文件选择器取音频（无存储权限），后台线程按 ≤10MB 上限读取并 Base64，POST `<base>/api/voice/upload`（Bearer）；`onDestroy` 置 destroyed、cancel 当前 Call/cancelAll、shutdown client，后台线程在请求前检查 destroyed，避免离开页面后仍上传或回调泄漏；返回顶部/系统键都会结束页面。
- `CallScreenActivity`：锁屏页，`onStart` 注册 `ACTION_STATUS`（NOT_EXPORTED）与 `ACTION_USER_PRESENT`（EXPORTED）广播、1 秒计时 Runnable；`onStop` 注销并移除回调，`onDestroy` 清 Handler；动态读取 `AppProfile` 与 `AvatarUtil`。`ACTION_USER_PRESENT` 或「解锁」按钮（`requestDismissKeyguard`）后结束；「挂断」发 `VoiceCallService.ACTION_STOP`。
- `VoiceCallService`：原 AudioRecord 16k PCM / WAV 播放 / VAD 打断 / 重连逻辑保留；`handleMessage` 增加 `state` 映射为通知/状态栏文案（thinking→正在想，listening/speaking→正在听，回复后 3.5 秒内保留回复摘要）；`ACTION_SEND_TEXT` 在通话已认证时发送 `call_chat`，未就绪时广播错误事件；`sStartedAt` 供锁屏计时；`onCreate` 注册屏幕熄灭广播、`onDestroy` 注销并取消 OkHttp 全部请求、shutdown executor/连接池、移除 Handler 回调；`onStartCommand`/`shutdown`/`onDestroy` 复位计时与状态。`buildNotification` 动态读伙伴名、`BigTextStyle`、`VISIBILITY_PUBLIC`、`setFullScreenIntent`（API34 `canUseFullScreenIntent()` 为 false 时不加）。
- `QRScanActivity` 保留原有扫码解码与资源释放逻辑，只简化了文案和返回按钮样式；`VoiceApi` 提供新页面共用的配对链接→HTTP base + Bearer 解析和错误提取；`AppProfile` 统一资料/默认值。
- 服务端（`F:\dsh\voice`）新增：`lib/voice-clone.mjs`（校验名称/文字稿/MIME/base64/512B–10MB；调用云端 `/uploads/audio/voice`，超时 60s；成功原子写回 `config.json` 的 `tts.voice`，其它字段保留，`getConfig()` 按 mtime 自动热读）；`server.mjs` 新增 Bearer 鉴权的 `POST /api/voice/upload`（15MB JSON 上限，400/413/502/429 映射）和 WS `{type:"call_chat", text, id}`（仅 `conn.call` 为真时走 `startTextTurn(mode:'call', speak:true)`，非通话返回错误）；普通 `{type:"chat", speak:false}` 保持只回文字不调 TTS；静态白名单改为 `/voice-companion-android.apk`。

## 验证与已知限制

- 本机没有 Android 手机/模拟器，**未做真机运行验证**：页面渲染、页签/切页动画、资料编辑页、系统图片/音频选择器、新聊天输入与双方头像、克隆上传、锁屏全屏页、通知权限/全屏通知权限、相机取景、后台麦克风与省电策略都需装到手机上实测。
- 已跑：`aapt2 compile/link`（versionCode 15 / 0.6.6）、`javac`、`jar + d8`、`zipalign`、`apksigner` v2/v3、`aapt2 dump badging`（package dev.voicecompanion.app、label 声伴、versionCode 10、USE_FULL_SCREEN_INTENT 等权限）；服务端 `node --check`；`tests/e2e.mjs` 26/26（含 speak:false 不调 TTS / 不返回 audio）、`tests/strategies.mjs` 25/25（含 call_chat 通话中手动文字）、`tests/voice-upload.mjs` 12/12（鉴权、字段校验、MIME/体积、上传成功写回 `tts.voice`、其它配置保留、上游错误不覆盖、`/api/status` 立刻读到新 voice）。此前 JVM 验证过 `QRScanActivity.decodeQrLuminance` + `MainActivity.parsePairing`（本次未改这两处二维码逻辑）。
- 已按内存泄漏审查：所有新 Activity 的 OkHttpClient 在 `onDestroy` cancelAll/shutdown/evict、广播在 `onStop` 注销、Handler 回调移除、上传线程/头像线程检查 destroyed、头像 Bitmap 限制尺寸并 LruCache 复用、`VoiceCallService` 注销屏幕广播并释放 OkHttp/MediaPlayer/AudioRecord。真机上的系统级行为（如 Android 14 全屏通知权限、不同 ROM 锁屏展示与省电）仍以实测为准。

## 构建（工具链都在 F 盘）

`.toolchain/` 下放了 Microsoft JDK 17.0.21.1、Android platform-34 的 `android.jar`、build-tools 34.0.0（aapt2/d8/zipalign/apksigner）。设置 `JAVA_HOME` 与 PATH 指向 `.toolchain/jdk/jdk-17.0.21.1+2/bin`：

1. `aapt2 compile --dir res -o build/res.zip`
2. `aapt2 link -o build/base.apk -I android.jar --manifest AndroidManifest.xml --java build/gen --min-sdk-26 --target-sdk-34 --version-code 15 --version-name 0.6.6 build/res.zip`
3. `javac -source 8 -target 8 -encoding UTF-8 -bootclasspath android.jar -cp "android.jar;libs/okhttp-3.14.9.jar;libs/okio-1.17.2.jar;libs/zxing-core-3.5.3.jar" -d build/classes <src + build/gen 的 .java>`
4. `jar cf build/classes.jar -C build/classes .`（匿名类超过 90 个后 d8 直接传 .class 会命令行过长）
5. `d8.bat --release --min-api 26 --lib android.jar --output build/dex build/classes.jar libs/okhttp-3.14.9.jar libs/okio-1.17.2.jar libs/zxing-core-3.5.3.jar`
6. `jar ufM build/base.apk -C build/dex classes.dex` → 复制为 unsigned.apk；`zipalign -f -p 4 build/unsigned.apk build/aligned.apk`
7. `apksigner.bat sign --ks build/debug.keystore --ks-pass pass:android --key-pass pass:android --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out dist/voice-companion-android.apk build/aligned.apk`
8. 复制到 `F:\dsh\voice\public\voice-companion-android.apk`（本机语音服务当前按「显式启动」规则处于停止状态）。

ZXing core 3.5.3 来自 `https://maven.aliyun.com/repository/public/com/google/zxing/core/3.5.3/core-3.5.3.jar`（约 608 KB）。
