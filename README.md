# 声伴 · Voice Companion

声伴是一套手机 ↔ 电脑的远程语音/文字伙伴套件：**DSH 设置页插件「声伴」**（本仓库根目录，包名 `dsh-voice-panel`）+ **本机语音服务**（`server/`）+ **Android 原生 App「声伴」**（`android/`）。手机可以通过一台有公网 IP 的服务器做中转（服务器提供 HTTPS 反向代理，本机用 SSH 反向隧道把语音服务端口送过去）或局域网访问电脑上的语音服务；通话支持语音识别、大模型回复、TTS 合成与克隆音色，未通话时也能纯文字聊天且不触发 TTS。

- GitHub 仓库：<https://github.com/TaoFuFuu/voice-companion>
- 最新 Release：<https://github.com/TaoFuFuu/voice-companion/releases/tag/v0.7.0>
- 最新 APK：`voice-companion-android.apk`（**v0.7.0 / versionCode 23**，约 469 KB，`dev.voicecompanion.app`，应用名「声伴」，minSdk 26 / targetSdk 34）。SHA-256：`673ABBC580E7935628701BB5123F38CC1622ACC9F7CB1900297E76D8B7A68FE7`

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
4. **安装 APK**：从 [Releases](https://github.com/TaoFuFuu/voice-companion/releases/tag/v0.7.0) 下载 `voice-companion-android.apk` 安装。手机和电脑无需同一 Wi-Fi（走公网中转时）；电脑端服务必须开启。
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

### v0.7.0（2026-12-25，当前版本）
- **Android 非通话网络栈重构为系统 HttpURLConnection**：历史记录、文字聊天、设置读写与同步、当前音色、克隆音色上传全部改走 `VoiceHttp`（Android 平台网络栈/系统 TLS/系统 DNS/系统代理，与手机浏览器一致），不再依赖 OkHttp 3.14 做这些 HTTP 请求；只有语音通话的 WebSocket 保留 OkHttp。修复部分手机 Wi-Fi/流量下 OkHttp 连接被重置、请求到不了中转的问题。
- 服务端 `POST /api/chat` 增加按 `id` 的幂等去重：同一消息重试复用同一任务/结果，避免客户端重试导致重复消息或重复回复；302 秒后自动过期。
- 保留 v0.6.10 的「App 不内置默认服务器」与 v0.6.9 的非通话 HTTP 文字聊天（`speak:false` 不触发 TTS）；`User-Agent: VoiceCompanion-Android/0.7.0` 便于中转日志识别。
- 版本号 0.7.0 / versionCode 23。

### v0.6.13（2026-12-25）
- **回退 v0.6.11/v0.6.12 的网络覆盖（恢复 v0.6.10 的已知可用连接）**：`pinnedDns` 与 `Proxy.NO_PROXY` 会在这台手机上导致流量也无法连接；已从所有 OkHttp 客户端移除，恢复系统默认 DNS/代理与 HTTPS。移动数据下已验证可用的是该组合。
- 版本号 0.6.13 / versionCode 22。

### v0.6.12（2026-12-25）
- **修复部分 Wi‑Fi 下 App 请求被系统/路由器代理劫持**：所有 OkHttp 客户端显式 `.proxy(Proxy.NO_PROXY)`，不再走系统 Wi‑Fi HTTP 代理，直连已固定解析的阿里云中转 IP；仍保留 pinnedDns 与 HTTPS 证书校验。
- 版本号 0.6.12 / versionCode 21。

### v0.6.11（2026-12-25）
- **修复家庭 Wi‑Fi 下 App 连不上**：所有 OkHttp 客户端（历史/聊天/设置/克隆/通话）接入 `VoiceApi.pinnedDns()`，对 `120-24-60-22.sslip.io` 这类 `a-b-c-d.sslip.io` 域名直接使用域名编码的 IPv4 地址，绕过手机在部分 Wi‑Fi 下被污染的/走不通的系统 DNS；URL 仍保留域名，SNI 与 HTTPS 证书校验不变。
- 版本号 0.6.11 / versionCode 20。

### v0.6.10（2026-12-25）
- **移除 App 内置默认服务器**：`DEFAULT_WS` 改为空字符串，APK 不再定向到任何个人阿里云地址；首次/重新配对必须扫码或粘贴完整配对链接（含服务器地址与 token），只填 token 不再接受。别人下载 APK 后只有扫码使用你自己的二维码或手动填写完整链接才会连到你的服务器。
- 版本号 0.6.10 / versionCode 19。
- 服务端同步最新 TTS 修复：TTS 语速 1.0 + WAV 输出裁剪与重试，减少尾音截断与逐句卡顿（详见 `server/lib/tts.mjs`、`server/server.mjs`）。

### v0.6.9（2026-12-25）
- **非通话文字聊天改走 HTTP**：新增 `POST /api/chat`（服务端 `speak:false`，不触发 TTS，等待完整回复返回）；Android 未通话发送文字不再依赖 WebSocket 握手（之前日志显示 App 的 HTTP 历史请求正常，但 WebSocket 升级根本没到 Caddy，导致一直「连接语音服务失败：Connection reset」）。失败自动重试最多 2 次，最终失败只在顶部行内提示并回填输入框。
- 服务端重启并验证公网 `/api/chat` 返回 200、`speak:false`。

### v0.6.8
- 文字聊天/通话 WebSocket 客户端强制 HTTP/1.1（仍未能解决当时手机端 WS 握手被重置的问题；v0.6.9 改用 HTTP 通道）。

### v0.6.7
- 文字聊天 WebSocket 使用独立 OkHttp 客户端（读超时 0），避免长回复被 10 秒读超时误杀；修复配对/诊断中暴露的连接稳定性问题。

### v0.6.6
- 非通话文字发送：修正「`webSocket.send()` 只是入队不等于送达」的误判；在未收到任何 assistant 回复片段前遇到连接重置会自动重连重发（固定 `msgId`，最多 2 次重试），不弹模态框；已收到回复片段则拉取历史避免重复。
- 明确非通话文字发送固定 `speak:false`，不依赖开启通话、不触发 TTS。

### v0.6.5
- 非通话文字聊天改顺滑：发送失败不再弹模态框；未发出前自动重连重试；已发出但连接断则拉取历史；最终失败仅顶部行内提示并回填输入。
- 暂时已知问题：v0.6.5 把 `send()` 入队当成送达，连接在送达前被重置时会丢消息（v0.6.6 修复）。

### v0.6.4
- 新增 **开麦 / 闭麦** 开关：通话页按钮 + 通知栏按钮 + 锁屏通话页按钮；闭麦真正停止并释放 `AudioRecord`，不采集也不发送音频；开麦恢复。服务端新增 `mic_state`（闭麦忽略二进制音频并重置 VAD）。
- 克隆音色页当前音色读取失败自动重试最多 3 次并提供「重试」；聊天历史读取遇 `IOException` 自动重试一次。

### v0.6.3
- 通话页/通知栏/锁屏页开麦/闭麦按钮（合并在 v0.6.4 发布）。

### v0.6.2
- 修复 TTS 语音被提前截断：Android 只在服务端确认 `interrupted`（barge-in/superseded/user）时清空播放，原始 VAD `speech_start` 不再切播报（回声/短杂音/回合已结束但手机还在播缓存音频时都会误切）。
- 打断门槛从 0.045 / 260ms 提高到 0.07 / 600ms；生产 `config.json` 同步更新。

### v0.6.1
- 语音策略改为本机优先：`LocalSettings` 把策略和未同步标记存入 SharedPreferences；未配对/离线也能保存，配对/服务恢复后自动同步到服务端。
- 提示弹窗改为与 App 风格一致的 `AppDialog`（白底圆角、藏青标题、藏青/透明胶囊按钮），不再使用系统默认 AlertDialog。

### v0.6.0
- 包名改为 `dev.voicecompanion.app`、应用名「声伴」，解决系统应用信息缓存旧名「哥伦比娅语音」；application label 直接写死「声伴」；旧包 `dev.columbina.voice` 需卸载，手机端旧配对资料不继承。
- 早期通用化：三页（通话/聊天/我的）、聊天输入、头像、克隆音色页、独立设置页、本机资料、锁屏通话页。

### v0.5.2 / v0.5.1 / v0.5.0
- 克隆音色页展示当前音色（`GET /api/voice`），上传克隆后立即更新并提示同步 DSH；写入 `tts.voice` 后语音服务下一句生效；DSH 面板客户端轮询自动同步 voice。
- 未配对点发送弹「还没有配对」；连接/配对失败回填输入并提示；清理旧通知渠道；改名「声伴」；通用化伙伴资料与头像；独立设置页；通知/锁屏页更新。

## 已知限制

- 需要电脑端语音服务保持运行；电脑休眠/关机/关闭 cmd 控制台后手机不可用。
- 未通话文字聊天使用 HTTP 整体返回（非流式逐字显示），所以回复会在模型完成后一次性出现；通话/WS 仍可流式。
- 非通话文字聊天固定不播放 TTS；只有通话中（或通话中的手动文字）才合成语音。
- Android App 目前无 Gradle 构建脚本，沿用源码 + `aapt2/javac/d8/zipalign/apksigner` 手工构建（详见 `android/README.md`）；仓库不包含调试签名证书。
- 手机端在部分家庭 Wi‑Fi 网络下可能受系统联网权限/路由器策略影响，若浏览器能访问但 App 不能，请检查联网控制或切换移动网络。
- DSH 插件默认面向 Windows 路径 `F:\dsh\voice`，其它系统请用 `DSH_VOICE_ROOT` 并自行替换启动/停止脚本（`server/scripts/start-voice.bat`、`stop-all.ps1` 为 Windows 脚本）。