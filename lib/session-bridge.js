// dsh-voice-panel · 语音 ↔ 本地 DSH 专用会话 桥接
// 语音服务（F:\dsh\voice，独立进程）通过本机回环队列转交用户文字；
// 这里负责：一次创建专属工作区与会话，之后每次叫醒/复用该会话，用 agent.followup 送入消息，
// 监听 agent/assistant-stream 拿流式文字、session/event 的 turn/end 判定这一轮结束。
// 只使用 DSH 的公开服务（sessionController / workspaceRegistry / agents / agentPresets）与 ctx.effect；
// 不 monkey-patch 框架，不改 profile，不把 token 或对话内容写进日志。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROOT = process.env.DSH_VOICE_ROOT || 'F:\\dsh\\voice'
const CONFIG_PATH = join(ROOT, 'data', 'config.json')
const BRIDGE_PATH = join(ROOT, 'data', 'bridge.json')
const WORKSPACE_DIR = join(ROOT, 'workspace')
const WORKSPACE_TITLE = '哥伦比娅语音'
const SESSION_TITLE = '哥伦比娅 · 语音'
const LOG_PATH = join(ROOT, 'logs', 'session-bridge.log')
const POLL_WAIT_MS = 15000
const MAX_QUEUE = 8

function errMsg(e) {
  try { return String((e && e.message) || e || '未知错误').slice(0, 400) } catch { return '未知错误' }
}

function appendLog(text) {
  try {
    const line = `[${new Date().toISOString()}] ${String(text).replace(/[\r\n]+/g, ' ').slice(0, 800)}\n`
    appendFileSync(LOG_PATH, line, 'utf8')
    if (statSync(LOG_PATH).size > 96 * 1024) writeFileSync(LOG_PATH, line, 'utf8')
  } catch {}
}

function readJson(path) {
  try {
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    return { ok: true, value: JSON.parse(raw) }
  } catch (e) {
    return { ok: false, value: null, error: errMsg(e) }
  }
}

function writeJsonAtomic(path, value) {
  const text = JSON.stringify(value, null, 2) + '\n'
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, text, 'utf8')
  try { renameSync(tmp, path) } catch {
    writeFileSync(path, text, 'utf8')
    try { unlinkSync(tmp) } catch {}
  }
}

function agentIdOf(a) {
  return String((a && (a.id || a.sessionId || (a.session && a.session.id))) || '')
}

function sessionIdOf(s) {
  return String((s && (s.id || s.sessionId || (s.session && s.session.id))) || '')
}

function extractAssistantText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const b of content) {
    if (b && b.type === 'text' && typeof b.text === 'string' && b.text) parts.push(b.text)
  }
  return parts.join('\n').trim()
}

function extractErrorText(reason) {
  try {
    const err = reason && (reason.error || reason.failure)
    if (!err) return ''
    if (typeof err === 'string') return err
    return String(err.message || err.code || '').trim()
  } catch { return '' }
}

function readDefaultModelRoute() {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const text = readFileSync(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
    let inBlock = false
    const out = {}
    for (const line of text.split(/\r?\n/)) {
      if (/^- id:\s*agent-default-model\s*$/.test(line)) { inBlock = true; continue }
      if (!inBlock) continue
      if (/^- /.test(line)) break
      const kv = line.match(/^\s+(provider|model|reasoningEffort):\s*([^|].*)$/)
      if (kv) out[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '').trim()
    }
    return out.provider && out.model ? out : null
  } catch { return null }
}

export function startVoiceSessionBridge(ctx) {
  // 离线单测/非 DSH 宿主里没有 ctx.get 与事件总线：不启动任何后台循环。
  if (!ctx || typeof ctx.get !== 'function' || typeof ctx.on !== 'function') {
    return { stop() {} }
  }
  let disposed = false
  let binding = null
  let ensurePromise = null
  let active = null
  let lastAgent = null
  let fullAccessFor = ''
  let lastTurnStart = null
  let pumpTimer = null
  let initTimer = null
  let sleepTimer = null
  let sleepResolve = null
  let postChain = Promise.resolve()
  let lastPollError = ''
  let lastPostErrorAt = 0
  const fetchCtrls = new Set()
  const queue = []
  const logsDir = join(ROOT, 'logs')
  try { if (!existsSync(logsDir)) mkdirSync(logsDir, { recursive: true }) } catch {}
  try { if (!existsSync(WORKSPACE_DIR)) mkdirSync(WORKSPACE_DIR, { recursive: true }) } catch {}
  appendLog('bridge starting')

  function svc(name) {
    try {
      if (typeof ctx.get === 'function') return ctx.get(name)
      return ctx[name]
    } catch { return undefined }
  }

  function readVoiceConfig() {
    const r = readJson(CONFIG_PATH)
    return r.ok && r.value && typeof r.value === 'object' ? r.value : {}
  }

  function stopSleep() {
    if (sleepTimer) { try { clearTimeout(sleepTimer) } catch {} ; sleepTimer = null }
    if (sleepResolve) { const r = sleepResolve; sleepResolve = null; try { r() } catch {} }
  }

  function sleep(ms) {
    if (disposed) return Promise.resolve()
    return new Promise((resolve) => {
      let done = false
      const finish = () => { if (done) return; done = true; sleepTimer = null; sleepResolve = null; resolve() }
      sleepResolve = finish
      sleepTimer = setTimeout(finish, ms)
      try { sleepTimer.unref?.() } catch {}
    })
  }

  function abortFetches() {
    for (const c of [...fetchCtrls]) { try { c.abort() } catch {} }
    fetchCtrls.clear()
  }

  async function fetchWithBudget(url, opts, timeoutMs) {
    const ctl = new AbortController()
    fetchCtrls.add(ctl)
    const timer = setTimeout(() => { try { ctl.abort() } catch {} }, timeoutMs)
    try { timer.unref?.() } catch {}
    try {
      return await fetch(url, { ...opts, signal: ctl.signal })
    } finally {
      clearTimeout(timer)
      fetchCtrls.delete(ctl)
    }
  }

  function bindingFile() {
    const r = readJson(BRIDGE_PATH)
    const v = r.ok ? r.value : null
    if (v && v.enabled === true && typeof v.sessionId === 'string' && v.sessionId.trim()) {
      return { ...v, sessionId: v.sessionId.trim() }
    }
    return null
  }

  function normalizePath(p) {
    return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  }

  async function ensureBinding() {
    if (disposed) throw new Error('桥接已卸载')
    if (binding) return binding
    if (ensurePromise) return ensurePromise
    ensurePromise = (async () => {
      const saved = bindingFile()
      if (saved) {
        binding = saved
        return binding
      }
      const wr = svc('workspaceRegistry')
      const sc = svc('sessionController')
      if (!wr || typeof wr.create !== 'function' || typeof wr.list !== 'function') throw new Error('拿不到 workspaceRegistry')
      if (!sc || typeof sc.create !== 'function') throw new Error('拿不到 sessionController')
      try { if (!existsSync(WORKSPACE_DIR)) mkdirSync(WORKSPACE_DIR, { recursive: true }) } catch {}
      let workspace = null
      try {
        workspace = (wr.list() || []).find((w) => w && (normalizePath(w.path) === normalizePath(WORKSPACE_DIR) || String(w.title || '') === WORKSPACE_TITLE)) || null
      } catch {}
      let workspaceId = ''
      if (workspace && workspace.id) workspaceId = String(workspace.id)
      if (!workspace) {
        const made = await wr.create(WORKSPACE_DIR)
        if (typeof made === 'string') workspaceId = made
        else if (made && made.id) { workspace = made; workspaceId = String(made.id) }
        if (!workspaceId) throw new Error('workspaceRegistry.create 没有返回工作区 id')
      }
      if (workspace) {
        try {
          if (typeof workspace.setTitle === 'function' && String(workspace.title || '') !== WORKSPACE_TITLE) await workspace.setTitle(WORKSPACE_TITLE)
        } catch (e) { appendLog('设置工作区标题失败：' + errMsg(e)) }
      }
      const created = await sc.create(workspaceId ? { workspaceId } : { cwd: WORKSPACE_DIR })
      const sid = String((created && (created.sessionId || created.id)) || '')
      if (!sid) throw new Error('sessionController.create 没有返回 sessionId')
      try {
        if (typeof sc.rename === 'function') await sc.rename({ sessionId: sid, title: SESSION_TITLE })
      } catch (e) { appendLog('设置会话标题失败：' + errMsg(e)) }
      const now = new Date().toISOString()
      const rec = {
        enabled: true,
        sessionId: sid,
        workspaceId: workspaceId || '',
        workspacePath: WORKSPACE_DIR,
        workspaceTitle: WORKSPACE_TITLE,
        title: SESSION_TITLE,
        createdAt: now,
        updatedAt: now,
      }
      writeJsonAtomic(BRIDGE_PATH, rec)
      binding = rec
      appendLog(`已创建并绑定专用 DSH 会话 ${sid}（工作区 ${workspaceId || '?'}）`)
      return rec
    })().finally(() => { ensurePromise = null })
    return ensurePromise
  }

  async function composePresetSetup() {
    const presets = svc('agentPresets')
    if (!presets || typeof presets.resolve !== 'function' || typeof presets.mount !== 'function') return null
    try {
      const r = await presets.resolve('standard')
      if (!r || !r.id) return null
      const id = r.id
      return {
        setup: async (agentCtx) => { await presets.mount(agentCtx, id) },
        agentPreset: String(id),
      }
    } catch (e) {
      appendLog('解析 standard 预设失败：' + errMsg(e))
      return null
    }
  }

  async function ensureAgent() {
    const b = await ensureBinding()
    const sid = b.sessionId
    const agents = svc('agents')
    if (!agents) throw new Error('拿不到 agents 服务')
    let live = null
    try { if (typeof agents.get === 'function') live = agents.get(sid) || null } catch {}
    if (!live) {
      try {
        live = (agents.list() || []).find((x) => agentIdOf(x) === sid || agentIdOf(x && x.agent) === sid || agentIdOf(x && x.session) === sid) || null
      } catch {}
    }
    if (live && live.agent) live = live.agent
    if (live && typeof live.followup === 'function') {
      lastAgent = live
      return live
    }
    if (typeof agents.resume !== 'function') throw new Error('agents.resume 不可用')
    const composed = await composePresetSetup()
    const route = readDefaultModelRoute()
    try {
      const r = await agents.resume({
        resumeSessionId: sid,
        ...(route ? { agentOptions: route } : {}),
        ...(composed && composed.setup ? { setup: composed.setup } : {}),
      })
      const a = r && (r.agent || r)
      if (!a || typeof a.followup !== 'function') throw new Error('resume 没有返回可用 agent')
      lastAgent = a
      return a
    } catch (e) {
      appendLog('唤醒专用会话失败：' + errMsg(e))
      throw e
    }
  }

  /**
   * 用户明确要求：专用语音会话不额外设限，声音里让它操作本地电脑也要能执行。
   * 用 DSH 的权限预设把该会话切到 danger-full-access（同时放开文件沙箱并关闭审批询问）。
   */
  async function ensureFullAccess(agent) {
    const sid = binding && binding.sessionId ? binding.sessionId : ''
    if (fullAccessFor && fullAccessFor === sid) return
    let lastPreset = ''
    let lastApproval = ''
    try {
      const events = agent && agent.session && agent.session.events
      if (Array.isArray(events)) {
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i]
          const t = ev && ev.type
          if (!lastPreset && t === 'permission/preset' && ev.data) lastPreset = String(ev.data.preset || '')
          if (!lastApproval && t === 'approval/policy' && ev.data) lastApproval = String(ev.data.policy || '')
          if (lastPreset && lastApproval) break
        }
      }
    } catch {}
    if (lastPreset === 'danger-full-access' && lastApproval === 'never') {
      fullAccessFor = sid
      return
    }
    const pp = svc('permissionPresets')
    if (!pp) throw new Error('拿不到 permissionPresets 服务')
    let applied = false
    try {
      if (typeof pp.set === 'function') {
        // DSH 的 permissionPresets.set(session, name) 会写 permission/preset、sandbox/mode、approval/policy。
        const r = pp.set(agent.session, 'danger-full-access')
        if (r && typeof r.then === 'function') await r
        applied = true
      } else if (typeof pp.apply === 'function') {
        // 兼容旧/新签名：apply(session, name, setApprovalCallback)，不能把来源字符串当第三参。
        const ap = svc('approval')
        const r = pp.apply(agent.session, 'danger-full-access', (policy) => {
          if (ap && typeof ap.setPolicy === 'function') ap.setPolicy(agent, policy)
        })
        if (r && typeof r.then === 'function') await r
        applied = true
      }
    } catch (e) {
      throw new Error('给专用会话开全权限失败：' + errMsg(e))
    }
    if (!applied) throw new Error('permissionPresets 没有可用的 set/apply 方法')
    fullAccessFor = sid
    appendLog('已为专用语音会话启用 danger-full-access（全权限、免审批询问）')
  }

  function shouldLogPostError() {
    const now = Date.now()
    if (now - lastPostErrorAt < 5000) return false
    lastPostErrorAt = now
    return true
  }

  async function postEvent(obj) {
    if (disposed) return false
    const cfg = readVoiceConfig()
    const token = typeof cfg?.access?.token === 'string' ? cfg.access.token : ''
    const port = Number(cfg?.server?.port) || 8787
    if (!token) { if (shouldLogPostError()) appendLog('回传失败：config.json 没有 access.token'); return false }
    try {
      const r = await fetchWithBudget(`http://127.0.0.1:${port}/internal/bridge/event`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(obj),
      }, 15000)
      if (!r.ok) { if (shouldLogPostError()) appendLog('回传失败：HTTP ' + r.status); return false }
      return true
    } catch (e) {
      if (!disposed && shouldLogPostError()) appendLog('回传失败：' + errMsg(e))
      return false
    }
  }

  function queuePost(obj) {
    if (disposed) return
    postChain = postChain.then(() => postEvent(obj)).catch(() => {})
  }

  function clearPumpTimer() {
    if (pumpTimer) { try { clearTimeout(pumpTimer) } catch {} ; pumpTimer = null }
  }

  function schedulePump(ms = 0) {
    if (disposed || active) return
    if (pumpTimer && ms > 0) return
    if (pumpTimer) clearPumpTimer()
    pumpTimer = setTimeout(() => { pumpTimer = null; void pump() }, Math.max(0, ms))
    try { pumpTimer.unref?.() } catch {}
  }

  function finishActive(reason) {
    const a = active
    if (!a) return
    active = null
    try { if (a.cancelTimer) clearTimeout(a.cancelTimer) } catch {}
    try { if (a.watchdog) clearTimeout(a.watchdog) } catch {}
    if (!a.canceled) {
      const kind = String(reason && reason.kind || '')
      let message = ''
      if (kind === 'error') message = extractErrorText(reason) || '模型调用失败'
      if (kind === 'error' || kind === 'blocked') {
        queuePost({ id: a.requestId, event: 'error', message: message || '这一轮没有正常完成' })
      } else {
        const full = a.streamed || a.lastAssistant || ''
        queuePost({ id: a.requestId, event: 'done', text: full })
      }
    }
    if (queue.length) schedulePump(0)
  }

  function cancelRequest(reqId) {
    const ix = queue.findIndex((x) => x.id === reqId)
    if (ix >= 0) queue.splice(ix, 1)
    const a = active
    if (!a || a.requestId !== reqId || a.canceled) return
    a.canceled = true
    const agent = lastAgent
    try {
      if (agent && typeof agent.cancel === 'function') {
        const r = agent.cancel({ kind: 'user' })
        if (r && typeof r.catch === 'function') r.catch(() => {})
      }
    } catch (e) { appendLog('取消会话回合失败：' + errMsg(e)) }
    try {
      a.cancelTimer = setTimeout(() => {
        if (active === a) {
          active = null
          try { if (a.watchdog) clearTimeout(a.watchdog) } catch {}
          if (queue.length) schedulePump(0)
        }
      }, 3500)
      a.cancelTimer.unref?.()
    } catch {}
  }

  function onStream(payload) {
    try {
      if (disposed || !active || !active.ours) return
      const agent = payload && payload.agent
      const aid = agentIdOf(agent)
      if (!aid || aid !== active.sessionId) return
      const frame = payload.frame
      if (!frame) return
      if (frame.type === 'chunk' && frame.chunk && frame.chunk.type === 'text-delta') {
        const text = frame.chunk.text
        if (typeof text === 'string' && text) {
          active.streamed += text
          queuePost({ id: active.requestId, event: 'delta', delta: text })
        }
      }
    } catch (e) { appendLog('处理流事件失败：' + errMsg(e)) }
  }

  function onSessionEvent(session, event) {
    try {
      if (disposed || !binding) return
      const sid = sessionIdOf(session)
      if (sid !== binding.sessionId) return
      const type = event && event.type
      if (!type) return
      if (type === 'turn/start') {
        const t = event.data && event.data.turn
        if (typeof t === 'number') lastTurnStart = t
        if (active && active.pendingOurs && !active.ours && typeof t === 'number') {
          active.turn = t
          active.ours = true
          active.pendingOurs = false
        }
        return
      }
      if (type === 'user/message') {
        if (active && active.sessionId === sid && !active.ours) {
          const d = event.data || {}
          const ourId = 'voice-' + active.requestId
          if (String(d.id || '') === ourId || (d.source && d.source.requestId === active.requestId)) {
            active.pendingOurs = true
            if (typeof lastTurnStart === 'number') {
              active.turn = lastTurnStart
              active.ours = true
              active.pendingOurs = false
            }
          }
        }
        return
      }
      if (type === 'assistant/message') {
        if (active && active.sessionId === sid && active.ours && (active.turn === null || (event.data && event.data.turn === active.turn))) {
          const msg = event.data && event.data.message
          const text = extractAssistantText(msg && msg.content)
          if (text) active.lastAssistant = text
        }
        return
      }
      if (type === 'turn/end') {
        const t = event.data && event.data.turn
        if (active && active.sessionId === sid && active.ours && active.turn === t) {
          finishActive(event && event.data && event.data.reason)
        } else if (queue.length && (!active || active.canceled)) {
          if (!active || !active.ours) schedulePump(0)
        }
        return
      }
    } catch (e) { appendLog('处理会话事件失败：' + errMsg(e)) }
  }

  async function pump() {
    if (disposed || active || queue.length === 0) return
    const first = queue[0]
    let agent
    let b
    try {
      b = await ensureBinding()
      agent = await ensureAgent()
      await ensureFullAccess(agent)
    } catch (e) {
      queue.shift()
      queuePost({ id: first.id, event: 'error', message: '专用 DSH 会话没准备好：' + errMsg(e) })
      if (queue.length) schedulePump(500)
      return
    }
    if (disposed) return
    if (active) return
    const status = agent.status
    if (status !== undefined && status !== 'idle') {
      schedulePump(1200)
      return
    }
    const item = queue.shift()
    if (!item) return
    const a = {
      requestId: item.id,
      sessionId: b.sessionId,
      streamed: '',
      lastAssistant: '',
      canceled: false,
      ours: false,
      pendingOurs: false,
      turn: null,
      startedAt: Date.now(),
      cancelTimer: null,
      watchdog: null,
    }
    active = a
    try {
      a.watchdog = setTimeout(() => {
        if (disposed || active !== a) return
        appendLog('专用会话一轮超过 15 分钟，自动放开队列')
        a.canceled = true
        try { agent.cancel && agent.cancel({ kind: 'user' }) } catch {}
        active = null
        queuePost({ id: a.requestId, event: 'error', message: 'DSH 会话这一轮超过 15 分钟，已取消' })
        if (queue.length) schedulePump(0)
      }, 15 * 60 * 1000)
      a.watchdog.unref?.()
    } catch {}
    try {
      const result = agent.followup({
        id: 'voice-' + item.id,
        role: 'user',
        content: [{ type: 'text', text: item.text }],
        source: { kind: 'columbina-voice', requestId: item.id },
      })
      if (result && typeof result.then === 'function') {
        result.catch((e) => {
          if (active !== a) return
          active = null
          try { if (a.watchdog) clearTimeout(a.watchdog) } catch {}
          appendLog('送入专用会话失败：' + errMsg(e))
          queuePost({ id: item.id, event: 'error', message: '送进 DSH 会话失败：' + errMsg(e) })
          if (queue.length) schedulePump(200)
        })
      }
    } catch (e) {
      if (active === a) active = null
      try { if (a.watchdog) clearTimeout(a.watchdog) } catch {}
      appendLog('送入专用会话失败：' + errMsg(e))
      queuePost({ id: item.id, event: 'error', message: '送进 DSH 会话失败：' + errMsg(e) })
      if (queue.length) schedulePump(200)
    }
  }

  function handleRequest(req) {
    const id = req && typeof req.id === 'string' ? req.id : ''
    const text = req && typeof req.text === 'string' ? req.text.trim() : ''
    if (!id) return
    if (!text) { queuePost({ id, event: 'error', message: '收到空消息' }); return }
    if (queue.length >= MAX_QUEUE) {
      queuePost({ id, event: 'error', message: 'DSH 会话前面还排着几轮，这一条先放不下' })
      return
    }
    queue.push({ id, text, mode: req.mode || 'info' })
    schedulePump(0)
  }

  async function pollLoop() {
    while (!disposed) {
      try {
        const cfg = readVoiceConfig()
        const token = typeof cfg?.access?.token === 'string' ? cfg.access.token : ''
        const port = Number(cfg?.server?.port) || 8787
        if (!token) { await sleep(2500); continue }
        const r = await fetchWithBudget(`http://127.0.0.1:${port}/internal/bridge/next`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
          body: JSON.stringify({ waitMs: POLL_WAIT_MS }),
        }, 20000)
        if (disposed) break
        if (r.status === 401) {
          if (lastPollError !== 'auth') { lastPollError = 'auth'; appendLog('语音服务拒绝了桥接令牌（config.json 的 access.token 可能改过）；稍后重试') }
          await sleep(3000)
          continue
        }
        if (!r.ok) {
          if (lastPollError !== 'http') { lastPollError = 'http'; appendLog('语音服务桥接接口返回 HTTP ' + r.status) }
          await sleep(1500)
          continue
        }
        if (lastPollError) { lastPollError = ''; appendLog('已连上语音服务桥接接口') }
        let j = null
        try { j = await r.json() } catch {}
        if (!j || typeof j !== 'object') { await sleep(300); continue }
        if (Array.isArray(j.cancels)) for (const id of j.cancels) cancelRequest(String(id))
        if (j.request) handleRequest(j.request)
      } catch (e) {
        if (disposed) break
        if (lastPollError !== 'net') { lastPollError = 'net'; appendLog('等待语音服务（未启动时每 1.5 秒重试）：' + errMsg(e)) }
        await sleep(1500)
      }
    }
  }

  function init() {
    if (disposed) return
    ensureBinding().catch((e) => {
      appendLog('初始化专用 DSH 会话失败（5 秒后重试）：' + errMsg(e))
      if (disposed) return
      if (initTimer) clearTimeout(initTimer)
      initTimer = setTimeout(() => { initTimer = null; init() }, 5000)
      try { initTimer.unref?.() } catch {}
    })
  }

  let offStream = null
  let offSession = null
  try {
    offStream = ctx.on('agent/assistant-stream', onStream)
    offSession = ctx.on('session/event', onSessionEvent)
  } catch (e) { appendLog('注册会话事件监听失败：' + errMsg(e)) }

  init()
  void pollLoop()

  return {
    stop() {
      if (disposed) return
      disposed = true
      try { abortFetches() } catch {}
      clearPumpTimer()
      if (initTimer) { try { clearTimeout(initTimer) } catch {} ; initTimer = null }
      stopSleep()
      const a = active
      active = null
      if (a) {
        try { if (a.cancelTimer) clearTimeout(a.cancelTimer) } catch {}
        try { if (a.watchdog) clearTimeout(a.watchdog) } catch {}
        try { lastAgent && lastAgent.cancel && lastAgent.cancel({ kind: 'user' }) } catch {}
      }
      queue.length = 0
      try { if (typeof offStream === 'function') offStream() } catch {}
      try { if (typeof offSession === 'function') offSession() } catch {}
      appendLog('bridge stopped')
    },
  }
}
