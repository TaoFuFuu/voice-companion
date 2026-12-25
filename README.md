# 声伴 · Voice Companion

声伴是一套手机 ↔ 电脑的远程语音/文字伙伴套件：**DSH 设置页插件「声伴」**（本仓库根目录，包名 `dsh-voice-panel`）+ **本机语音服务**（`server/`）+ **Android 原生 App「声伴」**（`android/`）。手机可以通过一台有公网 IP 的服务器做中转（服务器提供 HTTPS 反向代理，本机用 SSH 反向隧道把语音服务端口送过去）或局域网访问电脑上的语音服务；通话支持语音识别、大模型回复、TTS 合成与克隆音色，未通话时也能纯文字聊天且不触发 TTS。

- GitHub 仓库：<https://github.com/TaoFuFuu/voice-companion>
- 最新 Release：<https://github.com/TaoFuFuu/voice-companion/releases/tag/v1.0.2>
- 最新 APK：`voice-companion-android.apk`（**v1.0.2 / versionCode 34**，约 489 KB，`dev.voicecompanion.app`，应用名「声伴」，minSdk 26 / targetSdk 34）。SHA-256：`BC07550A17FC93A708411082B9A3F4A573F923B7126CCFEFCEA0BCD69E065215`

> 首次使用请先看下面的「快速开始」。旧版「哥伦比娅语音」（包名 `dev.columbina.voice`）和新包名不同，如果手机上还有旧版，请先卸载旧版再安装「声伴」；服务器端的 `data/config.json`、语音策略、克隆音色和对话历史不受影响。

## 目录结构

```text
.
├─ package.json / cordis.patch.yml / lib/ / locale/ / icon.svg / tests/   # DSH 插件「声伴」(dsh-voice-panel)
├─ server/          # 本机语音网关（Node.js ESM）：WS 通话/文字聊天、HTTP /api/chat、DSH 会话桥、TTS/克隆音色
├─ android/         # Android App 源码（纯 Java + 手工 aapt2/javac/d8 构建，libs/ 已带 okhttp/okio/zxing）
└─ README.md        # 本文件：使用方式 + 更新日志
```

## 快速开始（插件 + APK）

1. **准备电脑端语音服务**（详见下方「语音服务端」）：Node.js 20+，把 `server/` 放到电脑上（默认路径 `F:\dsh\voice`，也可用环境变量 `DSH_VOICE_ROOT` 指定），复制 `server/config.example.json` 为 `data/config.json` 并填写 LLM / ASR / TTS 的 `baseUrl`、`apiKey`、`model`、`voice`，再配置公网入口与配对二维码。
2. **安装 DSH 插件**：把本仓库克隆/下载到 `F:\dsh\tools\dsh-voice-panel`（仓库根目录就是 DSH 插件本体），在 DSH profile 里挂上：
   - `profiles/desktop/node_modules/dsh-voice-panel` junction/软链到插件目录；
   - `profiles/desktop/package.json` 的 `dependencies` 加 `"dsh-voice-panel": "link:F:/dsh/tools/dsh-voice-panel"`，`dsh.profile.bundles` 加 `"dsh-voice-panel"`；
   - 按 DSH 插件安装约定同步 lockfile，往 `profiles/desktop/cordis.patch.yml` 末尾追加一行注释触发重组（或重启 DSH）。
   - 本插件不依赖 `@deepseek-ai/dsh-*` 宿主包，兼容 DSH 0.3.0-rc.4（React 19 客户端）。
3. **打开设置页**：DSH → 设置 → 左侧「声伴」。在面板里点「启动语音服务」、查看状态/日志/云端接口配置、二维码和克隆音色入口。
4. **安装 APK**：从 [Releases](https://github.com/TaoFuFuu/voice-companion/releases/tag/v1.0.2) 下载 `voice-companion-android.apk` 安装。手机和电脑无需同一 Wi-Fi（走公网中转时）；电脑端服务必须开启。
5. **配对**：手机 App → 通话页 →「扫一扫配对」扫 DSH 面板里的二维码（或手动粘贴配对链接）。配对链接含 token，请勿公开分享。配对信息保存在手机本机，退出 App/重启后仍保留。

## DSH 插件「声伴」使用说明

插件在 DSH 设置页注册独立页签「声伴」（`settings.section`，id `columbina-voice`），提供：

- **服务状态与启动**：显示本机服务 `127.0.0.1:8787`、公网入口、运行方式、云端接口就绪数（LLM/ASR/TTS）、DSH 专用会话绑定状态；每 2.5 秒刷新。支持启动/停止语音服务（Windows 下由 `server/scripts/start-voice.bat` 与 `stop-all.ps1` 管理；启动会弹出可见 cmd 控制台）。
- **手机扫码配对**：展示 `data/pairing.png` 与 `data/pairing.txt` 链接、复制链接、重新生成二维码。
- **云端接口**：编辑 LLM / ASR / TTS 的 Base URL、模型、API Key、TTS 音色/格式/语速；Key 只保存在电脑端 `data/config.json`，页面不回显。支持「获取模型」从兼容 `/models` 的接口拉取模型。
- **克隆音色**：上传 8–10 秒参考音频（mp3/wav/m4a/flac/ogg/webm，≤10MB）+ 音色名 + 逐字文字稿，调用云端 `/uploads/audio/voice` 生成音色并写回 `tts.voice`，下一句生效。
- **DSH 专用会话桥**：语音消息进入 DSH 中的一个专用会话（默认标题「哥伦比娅 · 语音」，可在 `server/data/bridge.json` 查看/修改绑定）。会话需要 DSH 正在运行；插件通过 `ctx.webServer.register` 注册同源接口，不修改 DSH 框架全局。
- **路径配置**：插件默认操作 `F:\dsh\voice`；放在其它目录时设置环境变量 `DSH_VOICE_ROOT` 指向 `server/` 所在目录。启动/停止按钮使用 `server/scripts/start-voice.bat` 与 `server/scripts/stop-all.ps1`（Windows）。
- **更新插件**：`git pull` 后刷新 DSH 设置页即可加载新客户端；若 DSH 未热重载，重启 DSH。客户端资源可能被浏览器缓存，强制刷新一次。

## Android App「声伴」使用说明

- **下载安装**：打开 Releases 下载 `voice-companion-android.apk`。同一包名 `dev.voicecompanion.app` 可直接覆盖升级；从旧「哥伦比娅语音」换过来需先卸载旧版。APK 内不含任何 API Key / token。
- **三页**：
  - **通话**：状态卡、扫一扫配对、手动输入配对链接、开始通话/挂断；通话中新增 **闭麦 / 开麦** 开关（同时出现在通知栏与锁屏通话页）。闭麦会真正停止并释放麦克风，不采集也不发送任何音频；开麦重新打开。
  - **聊天**：读取 `/api/history` 显示历史消息与头像。**不需要开启通话**就能发文字：未通话时走 `POST /api/chat`（`speak:false`），服务端只回文字、完全不调用 TTS；收到完整回复后刷新聊天记录。提示失败会自动重试（最多 2 次），不会弹模态框打断输入；已发出但结果未知时会拉取历史，避免重复消息。通话中则发 `call_chat`，走同一会话并合成语音由前台服务播放。发送失败时输入框会保留/回填。
  - **我的**：个人资料（伙伴名/使用者名/头像，可改）与「设置」入口。
- **设置**：
  - **克隆音色**：顶部显示当前音色（voice ID、模型、克隆/预置），支持「重试」；上传参考音频并克隆，成功后提示已同步到 DSH。
  - **语音策略**：连续语音合并（等待时间/最长等待时间/最多条数）和回复中消息补送（池上限/每轮补送段数）。设置采用**本机优先**：没配对/服务离线也能在本机修改保存，配对或网络恢复后自动同步到服务端。
- **网络**：手机与电脑不在同一局域网时，手机访问你在 `server.publicUrl` 里配置的公网 HTTPS 地址；请求到中转服务器上的反向代理（如 Caddy），再经 SSH 反向隧道转到你电脑上的 `127.0.0.1:8787`。**电脑端语音服务必须运行且电脑不能睡眠**，否则手机显示网络异常 / Connection reset。公网往返通常几十到一百多毫秒，回复速度主要取决于模型与 TTS。
  - 如果手机浏览器能打开 `https://<你的域名>/api/health` 但 App 连不上，请检查手机系统的「联网控制/应用联网权限」是否允许「声伴」使用 Wi‑Fi 和流量、是否开了 VPN/私人 DNS/流量节省，或切换网络重试（本项目在测试机上遇到过家庭 Wi‑Fi 下 App HTTP 请求不可达、切流量恢复的情况，属于手机/网络侧限制，不是配对失效）。
- **更新**：下载最新 Release APK 覆盖安装；配对记录、本机设置和头像会保留（卸载/清除应用数据才会丢失）。

## 语音服务端（server/）

`server/` 是配套 Node.js ESM 服务（`server.mjs` + `lib/`），提供：

- WebSocket `/ws`：通话（二进制 PCM 音频 + VAD/ASR/LLM/TTS 流式事件）和文字聊天（`chat`，`speak:false` 不触发 TTS）；通话中手动文字用 `call_chat`。
- HTTP：`GET /api/health`（无鉴权）、`GET /api/status`、`GET /api/history`、`GET/POST /api/settings`、`GET /api/voice`（当前音色/模型/是否克隆）、`POST /api/voice/upload`（克隆音色）、`POST /api/chat`（无需通话的纯文字聊天，固定 `speak:false`，返回完整回复，不产生 TTS 请求）。
- DSH 会话桥：`/internal/bridge/next` 与 `/internal/bridge/event`，由根目录插件轮询；不需要 DSH 时也可直接用内置 LLM 对话（取决于 `server/data/bridge.json` 的绑定状态）。
- 配置文件：`server/data/config.json`（参考 `server/config.example.json`，不要提交真实配置/密钥）；`server/data/app-settings.json` 为手机语音策略；首次运行需要可写的 `server/data/` 与 `server/logs/` 目录。
- 启动方式（Windows）：`server/scripts/start-voice.bat`（内部 `node scripts/foreground-service.mjs`，前台控制台运行本地服务与服务端 SSH 反向隧道）；Linux/macOS 或手动：`cd server && npm install --omit=dev && node server.mjs`。生成配对二维码：`npm run pair`。
- 公网中转（服务器只做中转）：准备一台有公网 IP、能 SSH 登录的服务器（云服务器或其它都行），装 Caddy 等反向代理并把 `https://<你的域名>` 反代到服务器本机的 `127.0.0.1:8787`（HTTPS 443，Caddy 可自动申请证书）；在电脑上运行 `ssh -N -T -R 127.0.0.1:8787:127.0.0.1:8787 <user>@<服务器地址>` 建立 SSH 反向隧道；把公网地址填进 `server/data/config.json` 的 `server.publicUrl`。手机端配对与访问都走这个公网地址，手机配对链接里的 `#t=` 是访问 token。服务器只做公网 HTTPS 反代与隧道中转，不存 API Key、配置文件或聊天记录，这些都在电脑本机。

## 更新日志（Changelog / 日志）

### v1.0.2（2026-12-25，当前版本）
- **修复蓝牙耳机通话挂断后其他媒体/视频声音极小**：挂断第一时间恢复音频模式（停止 Bluetooth SCO、取消通话音频模式、`setMode(MODE_NORMAL)`），并在 onDestroy 再次兜底清理；避免通话结束后系统仍停留在 SCO/通话路由导致媒体走通话音量。
- 版本号 1.0.2 / versionCode 34。

### v1.0.1（2026-12-25）
- **修复通话回复没有声音**：服务端 TTS 返回的是 `audio/wav`，App 之前把音频一律写成 `voice_play.mp3` 再交给 MediaPlayer；改为按服务端 `mime` 选择 `.wav/.ogg/.flac/.aac/.mp3` 扩展名并播放，播放失败会在通话状态提示具体原因。
- **修复播报输出路由**：自动输出优先级改为有线耳机 > USB > 蓝牙 SCO > 蓝牙 LE > 蓝牙 A2DP > 手机扬声器；MediaPlayer 明确 `setPreferredDevice`，蓝牙 SCO 播报使用 `USAGE_VOICE_COMMUNICATION`，有线耳机/手机扬声器使用 `USAGE_MEDIA`，避免蓝牙耳机通话时 TTS 走错路由没声音。
- 版本号 1.0.1 / versionCode 33。

### v1.0.0（2026-12-25，正式版）
- **1.0.0 正式版**：整合 v0.8.0 的非通话 HTTP 走系统 WebView（Chromium 网络栈）与 v0.9.0 的通话 WebSocket 走 WebView，App 全部网络请求都不再依赖会被部分网络设备注入 RST 的 Conscrypt TLS。
- **自动检测麦克风/播放设备并支持手动选择**：「我的 → 声音设备（输入 / 输出）」可查看当前输入/输出设备列表；自动优先级蓝牙耳机 SCO > 有线耳麦 > USB 耳麦 > 手机麦克风；支持切换输入设备与输出设备（含自动/手动），保存后通话中约 1 秒生效；输出设备通过 MediaPlayer 首选设备生效，蓝牙耳机自动建立 SCO 通话通道。
- **设置页自动检查更新**：打开「我的 → 设置」自动请求服务端 `GET /api/app/version`，与当前版本比较并显示已是最新或发现新版本，可一键打开下载链接；服务端从 GitHub 最新 Release 读取版本/说明/APK 地址，5 分钟缓存，失败时回退 `data/app-update.json`。
- **全量检查与修复**：文字发送使用服务端 `async:true` 立即返回 + 历史轮询，避免长回复时卡在「正在发送…」；通话麦克风音源探测只做一轮并锁定音源，避免长时间沉默反复切麦；VAD 对短句更宽容（生产配置 vadThreshold 0.015 / minSpeechMs 80 / silenceMs 700）；修复 WebBridge 首次加载页面就发请求的竞态、WebCallSocket 重连复用页面回调问题；设置/克隆页面 HTTP 全部走 WebBridge。
- 版本号 1.0.0 / versionCode 32。

### v0.9.1（2026-12-25）
- **修复文字发送后一直显示「正在发送…」**：服务端 `POST /api/chat` 支持 `async:true`，立即返回 `{ok:true,accepted:true}`，后台继续生成回复；App 发送时启用异步模式，解除“发送中”并靠历史轮询（4 秒）显示已发消息与回复；另加 2.5 秒兜底解除发送锁，避免 POST 响应慢时卡住。
- 同步修复 App 内版本号显示（0.9.0 构建时内部常量未同步的问题一并修正为 0.9.1）。
- 版本号 0.9.1 / versionCode 28。

### v0.9.0（2026-12-25）
- **通话 WebSocket 也改走系统 WebView（Chromium 网络栈）**：新增 `WebCallSocket.java`，在隐藏 WebView 里用 JS `WebSocket` 建立 `wss://.../ws`，文本 JSON 事件和麦克风 PCM 二进制帧（Base64 → ArrayBuffer）双向桥接；语音通话/锁屏/通知栏/闭麦逻辑不变。
- 至此 App 的全部网络请求（非通话 HTTP 与通话 WebSocket）都不再使用会被中间设备注入 RST 的 Conscrypt TLS；OkHttp 仅保留源码依赖，不再参与实际连接。
- 版本号 0.9.0 / versionCode 27。

### v0.8.0（2026-12-25）
- **Android 非通话 HTTP 全部改走系统 WebView（Chromium 网络栈）**：历史记录、文字聊天、设置读写与同步、当前音色、克隆音色上传通过隐藏的 WebView + 同源 `fetch` 完成（`WebBridge.java` / `VoiceHttp.java`），TLS 指纹与手机浏览器一致。
- 根因：部分移动网络/宽带对 Android 默认 Conscrypt TLS 握手下发 RST（阿里云抓包见 TCP 到达、ClientHello 后出现 TTL 59/55 的注入 RST，Caddy 来不及回 ServerHello；换现代套件也失败）；系统 WebView 实测可正常加载同一 HTTPS 地址，因此改用它做 HTTP 传输。
- 服务端 `POST /api/chat` 保留按消息 id 幂等去重；版本号 0.8.0 / versionCode 26。

### v0.7.0（2026-12-25）
- **Android 非通话 HTTP 改用系统 HttpURLConnection**：历史记录、文字聊天、设置读写与同步、当前音色、克隆上传全部走 Android 平台网络栈（与手机浏览器一致），只有通话 WebSocket 保留 OkHttp；解决手机端 OkHttp 请求到不了中转、读取/发送失败的问题。
- 服务端 `POST /api/chat` 按消息 id 幂等去重：客户端重试复用同一任务与结果，不重复发消息或回复；5 分钟过期。
- 版本号 0.7.0 / versionCode 23。

### v0.6.10（2026-12-25）
- **移除 App 内置默认服务器**：`DEFAULT_WS` 改为空，APK 不再定向任何个人阿里云地址；必须扫码或粘贴完整配对链接（含服务器地址与 token），只填 token 不再接受。
- 服务端 TTS 语速改 1.0，WAV 输出裁剪重试，减少尾音截断与逐句卡顿。
- 版本号 0.6.10 / versionCode 19。

### v0.6.9（2026-12-25）
- 非通话文字聊天新增 `POST /api/chat`（`speak:false`，不触发 TTS，等待完整回复返回），不再依赖聊天 WebSocket 握手；失败最多重试 2 次，最终失败只在顶部行内提示并回填输入框。

### v0.6.4（2026-12-25）
- 新增开麦 / 闭麦开关（通话页、通知栏、锁屏页）：闭麦真正停止并释放 `AudioRecord`，不采集不发送；服务端支持 `mic_state`。
- 克隆音色当前音色读取失败自动重试；聊天历史失败自动重试一次。

### v0.6.2（2026-12-25）
- 修复 TTS 语音提前被截断：只在服务端确认 `interrupted` 时清播放；打断门槛调为 0.07 / 600ms。

### v0.6.1（2026-12-25）
- 语音策略本机优先：本机保存、离线可改，配对/恢复后自动同步服务端；弹窗统一为 App 风格自绘 `AppDialog`。

### v0.6.0（2026-12-25）
- 包名改为 `dev.voicecompanion.app`、应用名「声伴」；三页（通话/聊天/我的）、聊天输入、会话头像、克隆音色页、独立设置页、本机资料、锁屏通话页等基础功能完成通用化。

### v0.5.0（2026-12-24）
- 初版 Android App：配对、实时语音通话、文字聊天、克隆音色、DSH 面板。

## 已知限制

- 需要电脑端语音服务保持运行；电脑休眠/关机/关闭 cmd 控制台后手机不可用。
- 未通话文字聊天使用 HTTP 整体返回（非流式逐字显示），所以回复会在模型完成后一次性出现；通话/WS 仍可流式。
- 非通话文字聊天固定不播放 TTS；只有通话中（或通话中的手动文字）才合成语音。
- Android App 目前无 Gradle 构建脚本，沿用源码 + `aapt2/javac/d8/zipalign/apksigner` 手工构建（详见 `android/README.md`）；仓库不包含调试签名证书。
- 手机端如遇连接问题，优先确认系统联网权限（WLAN/移动数据）、VPN/代理设置与家庭路由器策略；v0.7.0 起非通话 HTTP 已与系统浏览器使用同一套网络栈。
- DSH 插件默认面向 Windows 路径 `F:\dsh\voice`，其它系统请用 `DSH_VOICE_ROOT` 并自行替换启动/停止脚本（`server/scripts/start-voice.bat`、`stop-all.ps1` 为 Windows 脚本）。