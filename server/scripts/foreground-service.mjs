// 声伴 · 远程语音连线 —— 前台可见服务
// 由 start-voice.bat 在 cmd 窗口里启动；本机语音服务和 SSH 隧道都是这个进程的子进程，
// 启动步骤和实时日志直接打印在窗口里；关闭窗口（或 Ctrl+C / 设置页「停止服务」）服务就停。
// 没有后台 watchdog，没有开机自启。
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const NODE = process.execPath
const SSH = process.env.VOICE_SSH || 'ssh'
const LOGS = join(ROOT, 'logs')
const LOG_SERVER_OUT = join(LOGS, 'server.out.log')
const LOG_SERVER_ERR = join(LOGS, 'server.err.log')
const LOG_TUNNEL_ERR = join(LOGS, 'tunnel.err.log')
const CONSOLE_PID = join(LOGS, 'console.pid')

mkdirSync(LOGS, { recursive: true })
for (const f of [LOG_SERVER_OUT, LOG_SERVER_ERR, LOG_TUNNEL_ERR]) { try { writeFileSync(f, '', 'utf8') } catch {} }

const pad = (n) => String(n).padStart(2, '0')
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` }
const say = (s = '') => process.stdout.write(`[${clock()}] ${s}\n`)
const plain = (s = '') => process.stdout.write(s + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) } catch { return null }
}
function appendLog(file, line) {
  try { appendFileSync(file, line + '\n', 'utf8') } catch {}
}
function tail(path, max = 1600) {
  try { const t = readFileSync(path, 'utf8'); return t.length > max ? t.slice(-max) : t } catch { return '' }
}
async function probe(url, timeoutMs = 2000) {
  try {
    const ctl = new AbortController()
    const tick = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' })
      try { await r.arrayBuffer() } catch {}
      return r.status === 200
    } finally { clearTimeout(tick) }
  } catch { return false }
}
async function waitFor(url, timeoutMs, timeoutProbe = 2000) {
  const t0 = Date.now()
  let lastDot = 0
  for (;;) {
    if (await probe(url, timeoutProbe)) { plain(''); return true }
    const elapsed = Date.now() - t0
    if (elapsed >= timeoutMs) { plain(''); return false }
    if (elapsed - lastDot >= 1000) { process.stdout.write('.'); lastDot = elapsed }
    await sleep(300)
  }
}
function pipeLines(stream, onLine) {
  if (!stream) return
  let buf = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    buf += chunk
    for (;;) {
      const i = buf.indexOf('\n')
      if (i < 0) break
      let line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      onLine(line)
    }
  })
  stream.on('end', () => { if (buf.trim()) onLine(buf.replace(/\r$/, '')) })
}

plain('============================================================')
plain('  哥伦比娅 · 远程语音连线')
plain('  前台服务窗口（关闭本窗口或按 Ctrl+C 即停止服务）')
plain('============================================================')
plain(`  目录：${ROOT}`)
plain(`  时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
plain('')

let serverProc = null
let tunnelProc = null
let tunnelTimer = null
let shuttingDown = false
let startedAt = Date.now()

function shutdown(exitCode = 0, reason = '') {
  if (shuttingDown) return
  shuttingDown = true
  if (reason) say(reason)
  say('正在停止语音服务…')
  clearTimeout(tunnelTimer)
  for (const [name, child] of [['本机服务', serverProc], ['SSH 隧道', tunnelProc]]) {
    if (child && !child.killed) {
      try { child.kill() } catch {}
    }
  }
  try { unlinkSync(CONSOLE_PID) } catch {}
  setTimeout(() => process.exit(exitCode), 500)
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
  try { process.on(sig, () => shutdown(0, '收到停止信号（' + sig + '）。')) } catch {}
}
process.on('exit', () => {
  try { if (serverProc) serverProc.kill() } catch {}
  try { if (tunnelProc) tunnelProc.kill() } catch {}
  try { unlinkSync(CONSOLE_PID) } catch {}
})

// 1) 运行时
plain('[1/5] 检查运行时与文件')
if (!existsSync(NODE)) { say('失败：找不到 Node 运行时 ' + NODE); process.exit(1) }
const serverScript = join(ROOT, 'server.mjs')
if (!existsSync(serverScript)) { say('失败：找不到 ' + serverScript); process.exit(1) }
say(`OK  ${NODE}（${process.version}）`)

// 2) 配置
plain('[2/5] 读取配置 data\\config.json')
const cfg = readJson(join(ROOT, 'data', 'config.json'))
if (!cfg) { say('失败：config.json 不存在或无法解析'); process.exit(1) }
const pubBase = String(cfg.server?.publicUrl || '').trim().replace(/\/+$/, '')
const localPort = Number(cfg.server?.port) || 8787
const localBase = `http://127.0.0.1:${localPort}`
const on = (s, needVoice = false) => !!(s && s.baseUrl && s.model && (!needVoice || s.voice))
say(`公网入口：${pubBase || '（未配置 server.publicUrl，只在本机可用）'}`)
say(`云端接口：LLM ${on(cfg.llm) ? '已配置' : '待填'} · ASR ${on(cfg.asr) ? '已配置' : '待填'} · TTS ${on(cfg.tts, true) ? '已配置' : '待填'}`)
if (!on(cfg.llm) || !on(cfg.asr) || !on(cfg.tts, true)) {
  say('提示：云端接口没填全时服务也能启动；打开 DSH 设置 →「哥伦比娅语音」填好即可，填完下一轮自动生效。')
}

// 已有实例就不要重复拉起了
if (await probe(localBase + '/api/health', 1200)) {
  say(`检测到 ${localBase} 已经有语音服务在运行（可能是另一个控制台窗口或残留进程）。`)
  say('请先关闭原来的控制台窗口，或在 DSH 设置 →「哥伦比娅语音」里点「停止服务」，再重新启动。')
  process.exit(1)
}

try { writeFileSync(CONSOLE_PID, JSON.stringify({ pid: process.pid, startedAt, script: 'foreground-service.mjs' }) + '\n', 'utf8') } catch {}

// 3) 本机服务
plain(`[3/5] 启动本机语音服务：${localBase}`)
serverProc = spawn(NODE, [serverScript], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
serverProc.on('error', (e) => { if (!shuttingDown) { say('本机服务启动失败：' + e.message); shutdown(1) } })
pipeLines(serverProc.stdout, (line) => { say('[server] ' + line); appendLog(LOG_SERVER_OUT, line) })
pipeLines(serverProc.stderr, (line) => { say('[server:err] ' + line); appendLog(LOG_SERVER_ERR, line) })
serverProc.on('exit', (code, signal) => {
  if (shuttingDown) return
  say(`本机服务意外退出（code=${code}${signal ? ', signal=' + signal : ''}）`)
  if (tail(LOG_SERVER_ERR, 1200)) plain('--- server.err.log ---\n' + tail(LOG_SERVER_ERR, 1200))
  shutdown(1)
})
const localOk = await waitFor(localBase + '/api/health', 15000)
if (!localOk) {
  say('失败：本机语音服务在 15 秒内没有响应。')
  if (tail(LOG_SERVER_ERR, 1500)) plain('--- server.err.log ---\n' + tail(LOG_SERVER_ERR, 1500))
  if (tail(LOG_SERVER_OUT, 800)) plain('--- server.out.log ---\n' + tail(LOG_SERVER_OUT, 800))
  shutdown(1)
  await sleep(700)
}
say(`OK  本机服务已响应：${localBase}`)

// 4) 公网入口 / SSH 反向隧道
function startTunnel() {
  if (shuttingDown || !pubBase) return
  tunnelProc = spawn(SSH, ['-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes', '-R', '127.0.0.1:8787:127.0.0.1:8787', 'aliyun'], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  tunnelProc.on('error', (e) => { if (!shuttingDown) say('[tunnel] 启动失败：' + e.message) })
  pipeLines(tunnelProc.stdout, (line) => { say('[tunnel] ' + line); appendLog(LOG_TUNNEL_ERR, line) })
  pipeLines(tunnelProc.stderr, (line) => { say('[tunnel] ' + line); appendLog(LOG_TUNNEL_ERR, line) })
  tunnelProc.on('exit', (code, signal) => {
    if (shuttingDown) return
    say(`[tunnel] SSH 隧道断开（code=${code}${signal ? ', signal=' + signal : ''}），3 秒后重连…`)
    clearTimeout(tunnelTimer)
    tunnelTimer = setTimeout(async () => {
      if (shuttingDown) return
      startTunnel()
      await sleep(2500)
      if (shuttingDown) return
      const ok = await probe(pubBase + '/api/health', 3000)
      say(ok ? '[tunnel] 重连成功，公网入口已恢复。' : '[tunnel] 已发起重连，公网入口还没恢复；稍后会自动重试。')
    }, 3000)
  })
}

let publicOk = false
if (pubBase) {
  plain(`[4/5] 建立 SSH 反向隧道（ssh -R 127.0.0.1:8787 → aliyun）`)
  startTunnel()
  plain(`[5/5] 等待公网入口就绪：${pubBase}/api/health`)
  publicOk = await waitFor(pubBase + '/api/health', 25000, 2500)
  if (publicOk) say('OK  公网 HTTPS 入口已响应')
  else {
    say('警告：公网入口暂时没响应（本机服务正常）。看上面的 [tunnel] 日志；隧道断开时会自动重连。')
    if (tail(LOG_TUNNEL_ERR, 1000)) plain('--- tunnel.err.log ---\n' + tail(LOG_TUNNEL_ERR, 1000))
  }
} else {
  plain('[4/5] 未配置 publicUrl，跳过 SSH 隧道')
  plain('[5/5] 只在本机可用')
}

// 配对信息
let pair = ''
try { pair = readFileSync(join(ROOT, 'data', 'pairing.txt'), 'utf8').trim() } catch {}
if (!pair) {
  try {
    spawnSync(NODE, [join(ROOT, 'scripts', 'pair.mjs')], { cwd: ROOT, windowsHide: true, timeout: 12000 })
    pair = readFileSync(join(ROOT, 'data', 'pairing.txt'), 'utf8').trim()
  } catch {}
}

plain('')
plain('------------------------------------------------------------')
if (publicOk || !pubBase) {
  plain('  服务已就绪 ✓')
  plain(`  本机服务：${localBase}`)
  if (pubBase) plain(`  公网入口：${pubBase}${publicOk ? '' : '（暂未就绪）'}`)
  if (pair) plain('  手机配对链接：' + pair)
  plain('  手机配对二维码：' + join(ROOT, 'data', 'pairing.png'))
  plain('')
  plain('  手机上：用相机/微信扫二维码（或复制链接到手机浏览器打开）→ 允许麦克风')
  plain('          → 添加到主屏幕 → 切到「通话」→「开始通话」。')
  plain('')
  plain('  服务正在这个 cmd 窗口的前台运行；关闭窗口 / 按 Ctrl+C 或点设置页「停止服务」即可停止。')
} else {
  plain('  本机服务已启动，但公网入口还没就绪；请查看上面的 [tunnel] 日志。')
  plain('  保持窗口打开会继续自动重连 SSH 隧道。关闭窗口即停止服务。')
}
plain('------------------------------------------------------------')
plain('')
say('实时日志（下面显示本机服务和 SSH 隧道的输出）：')
