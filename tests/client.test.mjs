// 离线渲染测试：用带 hook 状态回填的假 React 加载真实 lib/client.js，
// 喂真实形状的 /status、/config 响应，验证注册信息、首屏渲染、按钮交互、hook 顺序稳定。
// 这是单元测试，不代替 DSH 真实页面验收。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(join(HERE, '..', 'lib', 'client.js'), 'utf8')

function makeHooks() {
  const state = { slots: [], cursor: 0, scheduled: false, counts: [], cleanups: [], errors: [] }
  function reset() {
    if (state.cursor > 0) state.counts.push(state.cursor)
    state.cursor = 0
  }
  function take() { const v = state.scheduled; state.scheduled = false; return v }
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i])
  return {
    state, reset, take,
    useState(init) {
      const i = state.cursor++
      if (!(i in state.slots)) state.slots[i] = { value: typeof init === 'function' ? init() : init }
      const slot = state.slots[i]
      return [slot.value, (next) => {
        const v = typeof next === 'function' ? next(slot.value) : next
        if (v !== slot.value) { slot.value = v; state.scheduled = true }
      }]
    },
    useRef(init) {
      const i = state.cursor++
      if (!(i in state.slots)) state.slots[i] = { current: init }
      return state.slots[i]
    },
    useCallback(fn, deps) {
      const i = state.cursor++
      const prev = state.slots[i]
      if (prev && prev.kind === 'callback' && same(prev.deps, deps)) return prev.fn
      state.slots[i] = { kind: 'callback', fn, deps }
      return fn
    },
    useEffect(fn, deps) {
      const i = state.cursor++
      const prev = state.slots[i]
      if (prev && deps !== undefined && same(prev.deps, deps)) return
      if (prev && typeof prev.cleanup === 'function') { try { prev.cleanup() } catch {} }
      const slot = { deps, cleanup: null }
      state.slots[i] = slot
      Promise.resolve().then(() => {
        try {
          const c = fn()
          if (typeof c === 'function') {
            if (state.slots[i] === slot) { slot.cleanup = c; state.cleanups.push(c) } else { try { c() } catch {} }
          }
        } catch (e) { state.errors.push(e) }
      })
    },
  }
}

function loadClient({ fetchImpl, confirmImpl }) {
  const hooks = makeHooks()
  const React = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      return { type, props: Object.assign({}, props || {}, { children: children.length <= 1 ? children[0] : children }) }
    },
    Component: class FakeComponent { constructor(props) { this.props = props || {} } },
    useState: (init) => hooks.useState(init),
    useRef: (init) => hooks.useRef(init),
    useCallback: (fn, deps) => hooks.useCallback(fn, deps),
    useEffect: (fn, deps) => hooks.useEffect(fn, deps),
  }
  const sandbox = {
    console,
    navigator: {},
    document: { hidden: false, body: { appendChild() {}, removeChild() {} }, createElement() { return { style: {}, setAttribute() {}, select() {} } }, execCommand() { return true } },
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t },
    clearTimeout,
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); return t },
    clearInterval,
    confirm: confirmImpl || (() => true),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    fetch: (url, options) => fetchImpl(String(url), options),
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  sandbox.isSecureContext = false
  let loaded = null
  sandbox.__ModuleLoader__ = { load(def) { loaded = def } }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'lib/client.js' })
  assert.ok(loaded, 'client bundle 必须调用 __ModuleLoader__.load')
  const exported = loaded.factory((name) => {
    if (name === 'react') return React
    throw new Error('未预期的 require: ' + name)
  })
  return { exported, hooks, sandbox, React }
}

function expand(node, React) {
  if (node === null || node === undefined || typeof node === 'boolean') return null
  if (typeof node === 'string' || typeof node === 'number') return node
  if (Array.isArray(node)) return node.map((n) => expand(n, React))
  if (typeof node === 'object' && node.type) {
    if (node.type === React.Fragment) return expand(node.props.children, React)
    if (typeof node.type === 'function') return expand(node.type(node.props), React)
    return { type: node.type, props: Object.assign({}, node.props, { children: expand(node.props.children, React) }) }
  }
  return null
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (node.type === 'style') return ''
  return textOf(node.props?.children)
}
function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out }
  if (pred(node)) out.push(node)
  if (node.props && node.props.children !== undefined) findAll(node.props.children, pred, out)
  return out
}
async function settle(hooks, Panel, React, rounds = 12) {
  let tree = null
  for (let r = 0; r < rounds; r++) {
    hooks.reset()
    tree = expand(Panel({}), React)
    await new Promise((res) => setTimeout(res, 25))
    if (!hooks.take() && r > 1) break
  }
  const counts = hooks.state.counts.filter((n) => n > 0)
  if (counts.length) assert.ok(counts.every((c) => c === counts[0]), '每次渲染 hook 数量必须一致: ' + counts.join('/'))
  assert.equal(hooks.state.errors.length, 0, 'effect 里不能抛错: ' + hooks.state.errors.map(String).join('; '))
  return tree
}

test('注册 settings.section 页签：id / order / label 正确且只注册一次', () => {
  const { exported, hooks, React } = loadClient({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) })
  const registrations = []
  const ctx = {
    effect(fn) { fn(); return () => {} },
    slots: {
      inject(slot, fn) { const x = fn(); return x },
      register(meta, render) { registrations.push({ slot: meta.name, meta, render }); return { meta, render } },
    },
  }
  exported.apply(ctx)
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].slot, 'settings.section')
  assert.equal(registrations[0].meta.id, 'columbina-voice')
  assert.equal(registrations[0].meta.order, 50)
  assert.equal(registrations[0].meta.label, '哥伦比娅语音')
  const outer = registrations[0].render({})
  assert.equal(typeof outer.type, 'function')
  assert.equal(typeof outer.props.children.type, 'function')
  hooks.state.cleanups.forEach((c) => { try { c() } catch {} })
})

test('首屏数据态渲染与交互：状态 / 配对 / 配置表单 / 启动 / 停止 / 保存', async () => {
  const configShape = {
    name: '哥伦比娅',
    llm: { baseUrl: '', model: '', hasKey: false, ready: false },
    asr: { baseUrl: '', model: '', hasKey: false, ready: false },
    tts: { baseUrl: '', model: '', voice: '', format: 'mp3', speed: 1, hasKey: false, ready: false },
  }
  const statusStopped = {
    ok: true, now: Date.now(), publicUrl: 'https://voice.example.test', localUrl: 'http://127.0.0.1:8787',
    paths: { root: 'F:\\dsh\\voice' },
    service: { local: false, public: false, console: false, consolePid: 0, running: false, partial: false, launching: false },
    config: configShape, configError: '',
    pairing: { url: 'https://voice.example.test/#t=demo-token', qrVersion: 1700000000000 },
    sessionBinding: { enabled: true, sessionId: 'session-voice-demo', title: '哥伦比娅 · 语音', workspaceTitle: '哥伦比娅语音' },
    logTail: '--- server.out.log ---\n服务已启动\n',
  }
  const statusRunning = {
    ...statusStopped,
    now: Date.now(),
    service: { local: true, public: true, console: true, consolePid: 4321, running: true, partial: false, launching: false },
    config: configShape, configError: '',
    pairing: { url: 'https://voice.example.test/#t=demo-token', qrVersion: 1700000000000 },
    logTail: '--- server.out.log ---\n服务已启动\n',
  }
  const calls = []
  let savedConfig = configShape
  let running = false
  let lastLaunchAt = 0
  const fetchImpl = async (url, opts) => {
    const method = (opts && opts.method) || 'GET'
    const body = opts && opts.body ? JSON.parse(opts.body) : null
    calls.push({ url, method, body })
    const json = (obj) => ({ ok: true, status: 200, json: async () => obj })
    if (url.endsWith('/status')) {
      const base = running ? statusRunning : statusStopped
      return json({ ...base, config: savedConfig, service: { ...base.service, launching: (Date.now() - lastLaunchAt) < 12000 } })
    }
    if (url.endsWith('/config') && method === 'GET') return json({ ok: true, config: savedConfig, file: 'F:\\dsh\\voice\\data\\config.json' })
    if (url.endsWith('/config') && method === 'POST') {
      savedConfig = {
        name: '哥伦比娅',
        llm: { baseUrl: body.llm.baseUrl, model: body.llm.model, hasKey: body.llm.apiKey !== '' || savedConfig.llm.hasKey, ready: !!(body.llm.baseUrl && body.llm.model) },
        asr: { baseUrl: body.asr.baseUrl, model: body.asr.model, hasKey: body.asr.apiKey !== '' || savedConfig.asr.hasKey, ready: !!(body.asr.baseUrl && body.asr.model) },
        tts: { baseUrl: body.tts.baseUrl, model: body.tts.model, voice: body.tts.voice, format: body.tts.format, speed: Number(body.tts.speed) || savedConfig.tts.speed || 1, hasKey: body.tts.apiKey !== '' || savedConfig.tts.hasKey, ready: !!(body.tts.baseUrl && body.tts.model && body.tts.voice) },
      }
      return json({ ok: true, config: savedConfig, message: '已保存；下一轮对话/语音自动生效' })
    }
    if (url.endsWith('/start')) { running = true; lastLaunchAt = Date.now(); return json({ ok: true, launchedAt: lastLaunchAt }) }
    if (url.endsWith('/stop')) { running = false; return json({ ok: true, stopped: true, message: '服务已停止（只停了本项目的前台服务 / 本机服务 / SSH 隧道）' }) }
    if (url.endsWith('/pairing/regenerate')) return json({ ok: true, pairing: { url: 'https://voice.example.test/#t=demo-token', qrVersion: 1700000000500 } })
    if (url.endsWith('/models') && method === 'POST') {
      const lists = {
        llm: ['deepseek-chat', 'deepseek-v4.1-flash'],
        asr: ['FunAudioLLM/SenseVoiceSmall', 'Qwen/Qwen3-ASR-1.7B'],
        tts: ['FunAudioLLM/CosyVoice2-0.5B'],
      }
      const models = lists[body.provider] || []
      return json({ ok: true, provider: body.provider, endpoint: 'mock', models, count: models.length, total: models.length + 3, filtered: true, warning: '' })
    }
    if (url.endsWith('/voice/upload') && method === 'POST') {
      return json({ ok: true, uri: 'speech:columbina:mock:abc123', voice: 'speech:columbina:mock:abc123', saved: true, tts: { ...savedConfig.tts, voice: 'speech:columbina:mock:abc123', ready: true } })
    }
    throw new Error('未预期的请求 ' + method + ' ' + url)
  }
  const { exported, hooks, React, sandbox } = loadClient({ fetchImpl })
  let renderFn = null
  exported.apply({
    effect(fn) { fn(); return () => {} },
    slots: {
      inject(slot, fn) { const x = fn(); return x },
      register(meta, render) { if (meta.name === 'settings.section') renderFn = render; return { meta, render } },
    },
  })
  const outer = renderFn({})
  const Panel = outer.props.children.type
  let tree = await settle(hooks, Panel, React)
  let txt = textOf(tree)
  for (const s of ['哥伦比娅语音', '服务状态与启动', '未启动', '不可用', '还没填', '手机扫码配对', '扫一扫', '允许', '添加到主屏幕', '开始通话', '云端接口（LLM · ASR · TTS）', '保存云端接口配置', '上传并克隆音色', '语速 speed', 'DSH 专用会话已绑定', '哥伦比娅 · 语音', '面板 v0.5.0', '没有后台守护、没有开机自启']) {
    assert.ok(txt.includes(s), '首屏应包含文字：' + s)
  }
  assert.ok(txt.includes('https://voice.example.test/#t=demo-token'), '应显示配对链接')
  const imgs = findAll(tree, (n) => n.type === 'img')
  assert.equal(imgs.length, 1)
  assert.ok(imgs[0].props.src.includes('/api/dsh-voice-panel/qr.png?v='), '二维码 src 应指向同源接口')
  const buttons = findAll(tree, (n) => n.type === 'button')
  const startBtn = buttons.find((b) => textOf(b).includes('启动语音服务'))
  assert.ok(startBtn, '未启动时主按钮应为启动语音服务')
  assert.equal(startBtn.props.disabled, false)
  assert.ok(buttons.find((b) => textOf(b).includes('停止服务')).props.disabled === true, '没运行时停止按钮应禁用')
  const styles = findAll(tree, (n) => n.type === 'style')
  assert.ok(styles.length === 1 && styles[0].props.children.includes('.cv-root'), '样式应随组件渲染')

  // 点启动（弹 cmd 窗口）
  await startBtn.props.onClick()
  const startCall = calls.find((c) => c.url.endsWith('/start'))
  assert.ok(startCall && startCall.method === 'POST' && startCall.body === null, '点击启动应 POST /start（不要求请求体）')
  tree = await settle(hooks, Panel, React)
  txt = textOf(tree)
  assert.ok(txt.includes('已用 cmd 打开启动脚本'), '应提示已用 cmd 打开启动脚本')
  assert.ok(findAll(tree, (n) => n.type === 'div' && n.props.role === 'progressbar').length === 1, '启动中应显示进度条')

  // 刷新状态 → 变为运行中（前台控制台）
  let refreshBtn = findAll(tree, (n) => n.type === 'button').find((b) => textOf(b) === '刷新状态')
  await refreshBtn.props.onClick()
  tree = await settle(hooks, Panel, React)
  txt = textOf(tree)
  assert.ok(txt.includes('前台控制台'), '运行中应显示前台控制台')
  const runningStart = findAll(tree, (n) => n.type === 'button').find((b) => { const t = textOf(b); return t.includes('启动中…') || t.includes('服务运行中（前台控制台）') })
  assert.ok(runningStart && runningStart.props.disabled === true, '运行中/启动中时启动按钮应禁用')

  // 填 Base URL + API Key → 点「获取模型」→ 从下拉里选模型 → 保存
  const inputs = findAll(tree, (n) => n.type === 'input')
  assert.equal(inputs.length, 11, 'LLM/ASR 各 baseUrl+apiKey，TTS baseUrl+voice+apiKey+speed，加克隆的文件/音色名/文字稿 = 11 个 input（模型改成下拉 select）')
  const baseInputs = inputs.filter((i) => (i.props.placeholder || '').includes('api.siliconflow.cn/v1'))
  const keyInputs = inputs.filter((i) => (i.props.placeholder || '').startsWith('填 API Key'))
  assert.equal(baseInputs.length, 3)
  assert.equal(keyInputs.length, 3)
  for (const bi of baseInputs) bi.props.onChange({ target: { value: 'https://api.test.local/v1' } })
  for (const ki of keyInputs) ki.props.onChange({ target: { value: 'sk-test-secret' } })
  const voiceInput = inputs.find((i) => (i.props.placeholder || '').includes('CosyVoice2-0.5B:alex'))
  voiceInput.props.onChange({ target: { value: 'FunAudioLLM/CosyVoice2-0.5B:claire' } })
  const speedInput = inputs.find((i) => i.props.type === 'number')
  assert.ok(speedInput, '应有语速输入框')
  assert.equal(speedInput.props.min, 0.25)
  assert.equal(speedInput.props.max, 4)
  speedInput.props.onChange({ target: { value: '1.2' } })
  tree = await settle(hooks, Panel, React)

  // 获取 LLM 模型并选择
  let fetchBtns = findAll(tree, (n) => n.type === 'button' && textOf(n) === '获取模型')
  assert.equal(fetchBtns.length, 3, 'LLM/ASR/TTS 各有一个获取模型按钮')
  assert.equal(fetchBtns[0].props.disabled, false, '填好 Base URL 与 API Key 后应可获取模型')
  await fetchBtns[0].props.onClick()
  let modelCall = calls.filter((c) => c.url.endsWith('/models') && c.method === 'POST')[0]
  assert.ok(modelCall && modelCall.body.provider === 'llm' && modelCall.body.baseUrl === 'https://api.test.local/v1' && modelCall.body.apiKey === 'sk-test-secret')
  tree = await settle(hooks, Panel, React)
  assert.ok(textOf(tree).includes('获取到 2 个模型'), '获取成功后应显示模型数量')
  const selectWith = (value) => findAll(tree, (n) => n.type === 'select').find((s) => findAll(s, (o) => o.type === 'option' && o.props.value === value).length > 0)
  let llmSelect = selectWith('deepseek-chat')
  assert.ok(llmSelect, 'LLM 下拉应包含获取到的模型')
  llmSelect.props.onChange({ target: { value: 'deepseek-chat' } })
  tree = await settle(hooks, Panel, React)

  // 获取 ASR / TTS 模型并选择
  fetchBtns = findAll(tree, (n) => n.type === 'button' && textOf(n) === '获取模型')
  await fetchBtns[1].props.onClick()
  tree = await settle(hooks, Panel, React)
  let asrSelect = selectWith('FunAudioLLM/SenseVoiceSmall')
  assert.ok(asrSelect, 'ASR 下拉应包含 SenseVoiceSmall')
  asrSelect.props.onChange({ target: { value: 'FunAudioLLM/SenseVoiceSmall' } })
  tree = await settle(hooks, Panel, React)
  fetchBtns = findAll(tree, (n) => n.type === 'button' && textOf(n) === '获取模型')
  await fetchBtns[2].props.onClick()
  tree = await settle(hooks, Panel, React)
  let ttsSelect = selectWith('FunAudioLLM/CosyVoice2-0.5B')
  assert.ok(ttsSelect, 'TTS 下拉应包含 CosyVoice2')
  ttsSelect.props.onChange({ target: { value: 'FunAudioLLM/CosyVoice2-0.5B' } })
  tree = await settle(hooks, Panel, React)
  const modelCalls = calls.filter((c) => c.url.endsWith('/models') && c.method === 'POST')
  assert.deepEqual(modelCalls.map((c) => c.body.provider), ['llm', 'asr', 'tts'])

  const saveBtn = findAll(tree, (n) => n.type === 'button').find((b) => textOf(b).includes('保存云端接口配置'))
  await saveBtn.props.onClick()
  const saveCall = calls.find((c) => c.url.endsWith('/config') && c.method === 'POST')
  assert.ok(saveCall, '应发出保存配置 POST')
  assert.equal(saveCall.body.llm.baseUrl, 'https://api.test.local/v1')
  assert.equal(saveCall.body.llm.model, 'deepseek-chat')
  assert.equal(saveCall.body.llm.apiKey, 'sk-test-secret')
  assert.equal(saveCall.body.asr.model, 'FunAudioLLM/SenseVoiceSmall')
  assert.equal(saveCall.body.tts.model, 'FunAudioLLM/CosyVoice2-0.5B')
  assert.equal(saveCall.body.tts.voice, 'FunAudioLLM/CosyVoice2-0.5B:claire')
  assert.equal(Number(saveCall.body.tts.speed), 1.2)
  tree = await settle(hooks, Panel, React)
  txt = textOf(tree)
  assert.ok(txt.includes('已保存；下一轮对话/语音自动生效'), '保存后应提示成功')
  const afterInputs = findAll(tree, (n) => n.type === 'input')
  assert.equal(afterInputs.find((i) => i.props.type === 'password' && (i.props.placeholder || '').includes('已保存')).props.value, '', '保存后密码框应清空，不回显 key')

  // 上传参考音频克隆音色 → 自动写回 voice
  const fileInput = findAll(tree, (n) => n.type === 'input' && n.props.type === 'file')[0]
  assert.ok(fileInput, '应有参考音频文件选择框')
  const fakeFile = { name: 'ref.mp3', type: 'audio/mpeg', size: 4, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }
  fileInput.props.onChange({ target: { files: [fakeFile] } })
  const textInput = findAll(tree, (n) => n.type === 'input' && (n.props.placeholder || '').includes('参考音频里逐字对应')).slice(-1)[0]
  textInput.props.onChange({ target: { value: '晚上好呀，我是哥伦比娅。' } })
  tree = await settle(hooks, Panel, React)
  // 中文/空格音色名应在本地被拦下，不调用上传接口
  let nameInput = findAll(tree, (n) => n.type === 'input' && (n.props.placeholder || '').includes('音色名')).slice(-1)[0]
  nameInput.props.onChange({ target: { value: '哥伦比娅' } })
  tree = await settle(hooks, Panel, React)
  let cloneBtn = findAll(tree, (n) => n.type === 'button' && textOf(n) === '上传并克隆音色')[0]
  assert.ok(cloneBtn && cloneBtn.props.disabled === false)
  await cloneBtn.props.onClick()
  tree = await settle(hooks, Panel, React)
  assert.ok(textOf(tree).includes('只能用英文字母、数字、下划线和短横线'), '非法音色名应显示明确错误')
  assert.equal(calls.filter((c) => c.url.endsWith('/voice/upload')).length, 0, '非法音色名不应发起上传请求')
  nameInput = findAll(tree, (n) => n.type === 'input' && (n.props.placeholder || '').includes('音色名')).slice(-1)[0]
  nameInput.props.onChange({ target: { value: 'columbina' } })
  tree = await settle(hooks, Panel, React)
  cloneBtn = findAll(tree, (n) => n.type === 'button' && textOf(n) === '上传并克隆音色')[0]
  assert.ok(cloneBtn && cloneBtn.props.disabled === false, '文件/音色名/文字稿齐了以后上传按钮应可用')
  await cloneBtn.props.onClick()
  const cloneCall = calls.find((c) => c.url.endsWith('/voice/upload'))
  assert.ok(cloneCall && cloneCall.method === 'POST')
  assert.equal(cloneCall.body.customName, 'columbina')
  assert.equal(cloneCall.body.text, '晚上好呀，我是哥伦比娅。')
  assert.ok(cloneCall.body.audioDataUrl.startsWith('data:audio/mpeg;base64,'), '应把文件读成 data URL')
  tree = await settle(hooks, Panel, React)
  txt = textOf(tree)
  assert.ok(txt.includes('克隆成功'), '上传成功应提示克隆成功')
  const voiceAfterClone = findAll(tree, (n) => n.type === 'input' && (n.props.placeholder || '').includes('CosyVoice2-0.5B:alex'))[0]
  assert.equal(voiceAfterClone.props.value, 'speech:columbina:mock:abc123', '克隆成功后 voice 输入框应自动填入返回的 uri')

  // 点停止（window.confirm 假实现返回 true）
  const stopBtn = findAll(tree, (n) => n.type === 'button').find((b) => textOf(b).includes('停止服务'))
  assert.equal(stopBtn.props.disabled, false, '运行中时停止按钮应可用')
  await stopBtn.props.onClick()
  assert.ok(calls.some((c) => c.url.endsWith('/stop') && c.method === 'POST'), '应发出停止 POST')
  tree = await settle(hooks, Panel, React)
  assert.ok(textOf(tree).includes('服务已停止'), '停止后应显示结果')

  // 重新生成二维码
  const regenBtn = findAll(tree, (n) => n.type === 'button').find((b) => textOf(b).includes('重新生成二维码'))
  await regenBtn.props.onClick()
  assert.ok(calls.some((c) => c.url.endsWith('/pairing/regenerate') && c.method === 'POST'), '应发出重新生成二维码 POST')

  // 卸载清理
  hooks.state.cleanups.forEach((c) => { try { c() } catch {} })
  assert.equal(sandbox.document.hidden, false)
})
