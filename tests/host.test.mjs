// Host 半边离线测试：真实路由处理器 + 假 ctx，不启动服务、不改生产配置（只做只读 + 必被拒绝的非法 POST）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { Readable } from 'node:stream'

const mod = await import('../lib/index.js')

function mount() {
  const routes = new Map()
  const disposers = []
  const ctx = {
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
  }
  mod.apply(ctx, {})
  return { routes, dispose() { for (const d of disposers) { try { d() } catch {} } } }
}

async function call(routes, method, path, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  req.method = method
  req.headers = { 'content-type': 'application/json' }
  const out = { code: 200, headers: {}, chunks: [] }
  const res = {
    setHeader(k, v) { out.headers[k.toLowerCase()] = String(v) },
    set statusCode(v) { out.code = v },
    get statusCode() { return out.code },
    end(chunk) { if (chunk !== undefined) out.chunks.push(Buffer.from(chunk)) },
  }
  await routes.get(path).handler(req, res)
  const buf = Buffer.concat(out.chunks)
  let json = null
  try { json = JSON.parse(buf.toString('utf8')) } catch {}
  return { code: out.code, json, headers: out.headers, buf }
}

test('host 路由：注册完整、dispose 后清零', () => {
  const { routes, dispose } = mount()
  const paths = [...routes.keys()].sort()
  assert.deepEqual(paths, [
    '/api/dsh-voice-panel/config',
    '/api/dsh-voice-panel/models',
    '/api/dsh-voice-panel/pairing/regenerate',
    '/api/dsh-voice-panel/qr.png',
    '/api/dsh-voice-panel/start',
    '/api/dsh-voice-panel/status',
    '/api/dsh-voice-panel/stop',
    '/api/dsh-voice-panel/voice/upload',
  ])
  dispose()
  assert.equal(routes.size, 0)
})

test('status / config 脱敏，二维码 PNG 正常返回', async () => {
  const { routes, dispose } = mount()
  try {
    const rawConfig = JSON.parse(readFileSync('F:/dsh/voice/data/config.json', 'utf8'))
    const token = rawConfig.access.token
    const st = await call(routes, 'GET', '/api/dsh-voice-panel/status')
    assert.equal(st.code, 200)
    assert.equal(st.json.ok, true)
    assert.equal(typeof st.json.service.local, 'boolean')
    assert.equal(typeof st.json.service.public, 'boolean')
    assert.equal(typeof st.json.service.console, 'boolean')
    assert.equal(typeof st.json.service.running, 'boolean')
    assert.equal(typeof st.json.sessionBinding, 'object')
    assert.equal(typeof st.json.sessionBinding.enabled, 'boolean')
    assert.ok(st.json.config && st.json.config.llm && st.json.config.asr && st.json.config.tts)
    assert.equal(JSON.stringify(st.json).includes('apiKey'), false)
    if (rawConfig.llm.apiKey) assert.equal(JSON.stringify(st.json).includes(rawConfig.llm.apiKey), false)
    if (rawConfig.asr.apiKey) assert.equal(JSON.stringify(st.json).includes(rawConfig.asr.apiKey), false)
    if (rawConfig.tts.apiKey) assert.equal(JSON.stringify(st.json).includes(rawConfig.tts.apiKey), false)
    // 配对链接本来就要给设置页显示（含 token），不能出现在日志里；只验证存在与形状
    assert.ok(st.json.pairing.url === '' || st.json.pairing.url.includes('#t='))

    const cfg = await call(routes, 'GET', '/api/dsh-voice-panel/config')
    assert.equal(cfg.code, 200)
    assert.equal(JSON.stringify(cfg.json).includes('apiKey'), false)
    assert.equal(cfg.buf.toString('utf8').includes(token), false)

    const qr = await call(routes, 'GET', '/api/dsh-voice-panel/qr.png')
    assert.equal(qr.code, 200)
    assert.equal(qr.headers['content-type'], 'image/png')
    assert.ok(qr.buf.length > 500 && qr.buf[0] === 0x89 && qr.buf[1] === 0x50)
  } finally { dispose() }
})

test('config POST：非法地址 / 格式被拒绝，生产配置不被改动', async () => {
  const { routes, dispose } = mount()
  try {
    const before = createHash('sha256').update(readFileSync('F:/dsh/voice/data/config.json')).digest('hex')
    let r = await call(routes, 'POST', '/api/dsh-voice-panel/config', { llm: { baseUrl: 'ftp://bad.example' } })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/config', { tts: { format: 'exe' } })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/config', { tts: { speed: 0.1 } })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/config', { tts: { speed: 5 } })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/config', { tts: { speed: 'abc' } })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/config', { llm: { baseUrl: 'https://ok.example/v1\n injected' } })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/config', 'not-json')
    assert.equal(r.code, 400)
    r = await call(routes, 'GET', '/api/dsh-voice-panel/start')
    assert.equal(r.code, 405)
    const after = createHash('sha256').update(readFileSync('F:/dsh/voice/data/config.json')).digest('hex')
  assert.equal(before, after)
  } finally { dispose() }
})

test('models：按 provider 获取并筛选模型；支持 OpenCode 风格 404 回退；错误不泄 key', async () => {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || ''
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
    if (auth !== 'Bearer test-key') return send(401, { error: { message: 'bad key' } })
    if (req.url === '/v1/models') {
      return send(200, { object: 'list', data: [
        { id: 'deepseek-chat', object: 'model' },
        { id: 'qwen-plus', object: 'model' },
        { id: 'text-embedding-3-small', object: 'model' },
        { id: 'FunAudioLLM/SenseVoiceSmall', object: 'model' },
        { id: 'Qwen/Qwen3-ASR-1.7B', object: 'model' },
        { id: 'FunAudioLLM/CosyVoice2-0.5B', object: 'model' },
        { id: 'whisper-large-v3', object: 'model' },
      ] })
    }
    if (req.url === '/go/openai/v1/models') return send(404, { error: { message: 'not found' } })
    if (req.url === '/go/v1/models') {
      return send(200, { data: [
        { id: 'deepseek-v4.1-flash', type: 'chat' },
        { id: 'gpt-5.3-codex', type: 'chat' },
        { id: 'text-embedding-3-small', type: 'embedding' },
        { id: 'gemini-decision-1', type: 'decision' },
      ] })
    }
    send(404, { error: { message: 'not found' } })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = 'http://127.0.0.1:' + server.address().port
  const { routes, dispose } = mount()
  try {
    let r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'llm', baseUrl: base + '/v1', apiKey: 'test-key' })
    assert.equal(r.code, 200)
    assert.deepEqual(r.json.models, ['deepseek-chat', 'qwen-plus'])
    assert.equal(r.json.total, 7)
    assert.equal(JSON.stringify(r.json).includes('test-key'), false)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'asr', baseUrl: base + '/v1/audio/transcriptions', apiKey: 'test-key' })
    assert.equal(r.code, 200)
    assert.ok(r.json.models.includes('FunAudioLLM/SenseVoiceSmall') && r.json.models.includes('Qwen/Qwen3-ASR-1.7B'))
    assert.equal(r.json.models.includes('FunAudioLLM/CosyVoice2-0.5B'), false)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'tts', baseUrl: base + '/v1', apiKey: 'test-key' })
    assert.equal(r.code, 200)
    assert.deepEqual(r.json.models, ['FunAudioLLM/CosyVoice2-0.5B'])
    r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'llm', baseUrl: base + '/go/openai/v1', apiKey: 'test-key' })
    assert.equal(r.code, 200)
    assert.deepEqual(r.json.models, ['deepseek-v4.1-flash', 'gpt-5.3-codex'])
    assert.ok(r.json.endpoint.endsWith('/go/v1/models'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'llm', baseUrl: base + '/v1', apiKey: 'wrong-key' })
    assert.equal(r.code, 401)
    assert.equal(JSON.stringify(r.json).includes('wrong-key'), false)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'asr', baseUrl: '', apiKey: 'test-key' })
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/models', { provider: 'video', baseUrl: base + '/v1', apiKey: 'test-key' })
    assert.equal(r.code, 400)
  } finally {
    dispose()
    await new Promise((r) => server.close(r))
  }
})

test('voice/upload：上传参考音频的输入校验（不发起外部请求）', async () => {
  const { routes, dispose } = mount()
  try {
    let r = await call(routes, 'GET', '/api/dsh-voice-panel/voice/upload')
    assert.equal(r.code, 405)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', {})
    assert.equal(r.code, 400)
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', { customName: 'bad name', text: '你好', audioDataUrl: 'data:audio/mpeg;base64,AAAA' })
    assert.equal(r.code, 400)
    assert.ok(r.json.error.includes('音色名'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', { customName: '哥伦比娅', text: '你好', audioDataUrl: 'data:audio/mpeg;base64,AAAA' })
    assert.equal(r.code, 400)
    assert.ok(r.json.error.includes('只能用英文字母、数字、下划线和短横线'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', { customName: 'a'.repeat(65), text: '你好', audioDataUrl: 'data:audio/mpeg;base64,AAAA' })
    assert.equal(r.code, 400)
    assert.ok(r.json.error.includes('最多 64') || r.json.error.includes('太长了'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', { customName: 'test_voice', text: '', audioDataUrl: 'data:audio/mpeg;base64,AAAA' })
    assert.equal(r.code, 400)
    assert.ok(r.json.error.includes('文字稿'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', { customName: 'test_voice', text: '你好', audioDataUrl: 'data:text/plain;base64,AAAA' })
    assert.equal(r.code, 400)
    assert.ok(r.json.error.includes('音频'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', { customName: 'test_voice', text: '你好', audioDataUrl: 'data:audio/mpeg;base64,' + Buffer.from('tiny').toString('base64') })
    assert.equal(r.code, 400)
    assert.ok(r.json.error.includes('太小'))
    r = await call(routes, 'POST', '/api/dsh-voice-panel/voice/upload', 'not-json')
    assert.equal(r.code, 400)
  } finally { dispose() }
})
