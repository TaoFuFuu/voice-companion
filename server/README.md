# 声伴语音服务端

Node.js 20+ ESM 服务。详细使用方式见仓库根目录 `README.md`。

快速启动（Windows）：把此目录放到 `F:\dsh\voice`（或设置 `DSH_VOICE_ROOT`），复制 `config.example.json` 到 `data/config.json` 并填写 LLM/ASR/TTS 配置，然后运行 `scripts\start-voice.bat`。

手动启动（任意平台）：

```bash
npm install --omit=dev
mkdir -p data
cp config.example.json data/config.json   # 编辑填入接口地址/模型/密钥，可写 data/persona.md 自定义人设
node server.mjs
```

- 默认监听 `127.0.0.1:8787`
- 生成配对二维码：`npm run pair`
- 公网访问需要 HTTPS 反代（如 Caddy）和到本机的 SSH 反向隧道，把公网地址写入 `data/config.json` 的 `server.publicUrl`
- 纯文字聊天接口：`POST /api/chat`（Bearer token；`speak:false` 不触发 TTS）
- 不要把 `data/config.json`、`logs/`、`node_modules/` 提交到 Git