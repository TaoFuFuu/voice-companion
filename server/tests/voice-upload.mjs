// 音色克隆上传接口测试：本地 mock 云端 TTS + 真 server.mjs，不碰生产 data、不调真实 API。
import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DATA = join(ROOT, 'data-test-voice-upload')
const PORT = 18903
const MOCK_PORT = 18902
const TOKEN = 'test-upload-token-123456'
const UPSTREAM_KEY = 'up-key-test'

if (existsSync(DATA)) rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
writeFileSync(join(DATA, 'config.json'), JSON.stringify({
  server: { host: '127.0.0.1', port: PORT, publicUrl: '' },
  access: { token: TOKEN },
  persona: { name: '测试伙伴', systemPromptFile: 'persona.md', memoryRecall: false, personaState: false },
  llm: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'x', model: 'x', timeoutMs: 5000 },
  asr: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'x', model: 'x', timeoutMs: 5000 },
  tts: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: UPSTREAM_KEY, model: 'FunAudioLLM/CosyVoice2-0.5B', voice: 'old-voice', format: 'mp3', speed: 1, timeoutMs: 5000 },
  call: { sampleRate: 16000, vadThreshold: 0.02, silenceMs: 320, minSpeechMs: 80, maxUtteranceMs: 6000, bargeIn: true },
  limits: { maxWsClients: 8, maxMessageBytes: 262144, maxHistoryStored: 100, authFailWindowMs: 60000, authFailMax: 5 },
}, null, 2), 'utf8')
writeFileSync(join(DATA, 'persona.md'), '测试。\n', 'utf8')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const upstream = { calls: [], failName: 'failme' }
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  if (u.pathname !== '/v1/uploads/audio/voice') { res.writeHead(404); res.end('{}'); return }
  if (req.headers.authorization !== 'Bearer ' + UPSTREAM_KEY) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'bad key' } }))
    return
  }
  let body = {}
  try { body = JSON.parse(raw.toString('utf8')) } catch {}
  upstream.calls.push({ path: u.pathname, body })
  if (body.customName === upstream.failName) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not authorized' } }))
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ uri: 'speech:test-clone-voice' }))
})

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
}

const checks = []
function ok(name, cond, extra = '') {
  checks.push({ name, pass: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`)
}

let child = null
async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) return true } catch {}
    await sleep(150)
  }
  return false
}
const audioDataUrl = 'data:audio/wav;base64,' + Buffer.alloc(1200, 7).toString('base64')

async function main() {
  await listen(mock, MOCK_PORT)
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, COLUMBINA_VOICE_DATA: DATA }, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  child.stdout.on('data', (d) => logs += d)
  child.stderr.on('data', (d) => logs += d)
  const healthy = await waitHealth()
  ok('server starts', healthy, logs.slice(-400))
  if (!healthy) throw new Error(logs.slice(-600))

  const post = async (body, token = TOKEN) => {
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = 'Bearer ' + token
    const r = await fetch(`http://127.0.0.1:${PORT}/api/voice/upload`, { method: 'POST', headers, body: JSON.stringify(body) })
    let j = null; try { j = await r.json() } catch {}
    return { status: r.status, json: j }
  }

  const unauth = await post({ customName: 'myvoice', text: '你好', audioDataUrl }, 'bad-token')
  ok('upload requires auth', unauth.status === 401)

  const missing = await post({ customName: 'myvoice', text: '', audioDataUrl })
  ok('upload requires transcript', missing.status === 400)

  const badName = await post({ customName: '中文名字', text: '你好', audioDataUrl })
  ok('upload validates customName', badName.status === 400)

  const badMime = await post({ customName: 'myvoice', text: '你好', audioDataUrl: 'data:text/plain;base64,' + Buffer.alloc(1200, 7).toString('base64') })
  ok('upload validates mime', badMime.status === 400)

  const tooSmall = await post({ customName: 'myvoice', text: '你好', audioDataUrl: 'data:audio/wav;base64,' + Buffer.alloc(20, 1).toString('base64') })
  ok('upload rejects tiny audio', tooSmall.status === 400)

  const before = JSON.parse(readFileSync(join(DATA, 'config.json'), 'utf8'))
  const vUnauth = await fetch(`http://127.0.0.1:${PORT}/api/voice`)
  ok('current voice endpoint requires auth', vUnauth.status === 401)
  const vBefore = await (await fetch(`http://127.0.0.1:${PORT}/api/voice`, { headers: { authorization: 'Bearer ' + TOKEN } })).json()
  ok('current voice endpoint reports existing voice', vBefore.ok === true && vBefore.configured === true && vBefore.voice === 'old-voice'
    && vBefore.model === 'FunAudioLLM/CosyVoice2-0.5B' && vBefore.cloned === false, JSON.stringify(vBefore))
  const good = await post({ customName: 'myvoice', text: '这是我的参考文字稿', audioDataUrl })
  ok('upload succeeds', good.status === 200 && good.json?.ok === true && good.json?.voice === 'speech:test-clone-voice', JSON.stringify(good.json))
  const after = JSON.parse(readFileSync(join(DATA, 'config.json'), 'utf8'))
  ok('tts.voice written to config.json', after.tts.voice === 'speech:test-clone-voice')
  ok('other config preserved', after.access.token === TOKEN && after.llm.model === before.llm.model && after.tts.model === before.tts.model && after.persona.name === '测试伙伴')
  ok('upstream got model/customName/text/audio', upstream.calls.length === 1 && upstream.calls[0].body.model === 'FunAudioLLM/CosyVoice2-0.5B'
    && upstream.calls[0].body.customName === 'myvoice' && upstream.calls[0].body.text === '这是我的参考文字稿' && upstream.calls[0].body.audio === audioDataUrl)
  const status = await (await fetch(`http://127.0.0.1:${PORT}/api/status`, { headers: { authorization: 'Bearer ' + TOKEN } })).json()
  ok('status sees new voice immediately', status?.config?.tts?.voice === 'speech:test-clone-voice', JSON.stringify(status?.config?.tts))
  const vAfter = await (await fetch(`http://127.0.0.1:${PORT}/api/voice`, { headers: { authorization: 'Bearer ' + TOKEN } })).json()
  ok('current voice endpoint reflects cloned voice', vAfter.ok === true && vAfter.configured === true && vAfter.voice === 'speech:test-clone-voice' && vAfter.cloned === true, JSON.stringify(vAfter))

  const fail = await post({ customName: 'failme', text: '文字', audioDataUrl })
  ok('upstream error is reported and does not overwrite voice', fail.status === 400 && JSON.parse(readFileSync(join(DATA, 'config.json'), 'utf8')).tts.voice === 'speech:test-clone-voice', fail.status + ' ' + JSON.stringify(fail.json))

  const failed = checks.filter((c) => !c.pass)
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  if (failed.length) process.exitCode = 1
}

try { await main() } catch (e) { console.error('TEST ERROR:', e?.stack || e); process.exitCode = 1 }
finally {
  try { child?.kill('SIGTERM') } catch {}
  await sleep(250)
  try { mock.close() } catch {}
  await sleep(100)
  try { rmSync(DATA, { recursive: true, force: true }) } catch {}
  process.exit(process.exitCode || 0)
}
