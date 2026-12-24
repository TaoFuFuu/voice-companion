// 语音服务 ↔ 本地 DSH 专用会话的本地桥接队列。
// 语音服务只把用户文字放进 outbox；DSH 侧插件通过本机回环 /internal/bridge/* 取走、
// 唤醒专属 DSH 会话、把助手流式文本送回。这里不接触任何密钥，鉴权在 server.mjs 用 access.token。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from './config.mjs'

const BRIDGE_FILE = join(DATA_DIR, 'bridge.json')
const UNCLAIMED_TIMEOUT_MS = 12000
const MAX_WAIT_MS = 20000
const REQUEST_TTL_MS = 120000
const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000
const MAX_OUTBOX = 16

function abortError() {
  const e = new Error('已取消')
  e.name = 'AbortError'
  return e
}

/** 读专属 DSH 会话绑定（由 dsh-voice-panel 的桥接插件写入）。没有/无效 = 不绑定，回退直连 LLM。 */
export function readBinding() {
  try {
    const raw = readFileSync(BRIDGE_FILE, 'utf8').replace(/^\uFEFF/, '')
    const j = JSON.parse(raw)
    if (j && j.enabled === true && typeof j.sessionId === 'string' && j.sessionId.trim()) {
      return {
        enabled: true,
        sessionId: j.sessionId.trim(),
        title: typeof j.title === 'string' ? j.title : '',
        updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : '',
      }
    }
  } catch {}
  return { enabled: false, sessionId: '', title: '', updatedAt: '' }
}

export class SessionBridge {
  constructor() {
    this.outbox = []
    this.waiters = new Set()
    this.pending = new Map()
    this.cancels = []
  }

  wake() {
    const list = [...this.waiters]
    this.waiters.clear()
    for (const fn of list) {
      try { fn(true) } catch {}
    }
  }

  wait(ms, req) {
    return new Promise((resolve) => {
      let done = false
      const finish = (v) => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.waiters.delete(finish)
        try { req?.off?.('close', onClose) } catch {}
        resolve(v)
      }
      const onClose = () => finish(false)
      const timer = setTimeout(() => finish(false), Math.max(0, ms))
      try { timer.unref?.() } catch {}
      this.waiters.add(finish)
      try { req?.once?.('close', onClose) } catch {}
      if (req?.destroyed || req?.aborted) finish(false)
    })
  }

  /** DSH 侧长轮询取下一件事：取消指令优先，其次待处理用户消息。 */
  async next(waitMs, req) {
    const deadline = Date.now() + Math.max(0, Math.min(MAX_WAIT_MS, Number(waitMs) || 0))
    while (true) {
      if (this.cancels.length) {
        return { ok: true, request: null, cancels: this.cancels.splice(0) }
      }
      while (this.outbox.length) {
        const item = this.outbox.shift()
        if (!item || item.claimed) continue
        if (Date.now() - item.ts >= REQUEST_TTL_MS) continue
        clearTimeout(item.claimTimer)
        item.claimed = true
        this.pending.set(item.id, item)
        return { ok: true, request: { id: item.id, text: item.text, mode: item.mode } }
      }
      const rem = deadline - Date.now()
      if (rem <= 0) return { ok: true, request: null }
      const woke = await this.wait(rem, req)
      if (!woke) return { ok: true, request: null }
    }
  }

  /** DSH 插件回传的助手流事件。返回是否被接收。 */
  event(body) {
    const id = typeof body?.id === 'string' ? body.id : ''
    const item = this.pending.get(id)
    if (!item) return false
    if (body.event === 'delta') {
      item.onEvent({ event: 'delta', delta: typeof body.delta === 'string' ? body.delta : '' })
      return true
    }
    if (body.event === 'done') {
      item.onEvent({ event: 'done', text: typeof body.text === 'string' ? body.text : '' })
      return true
    }
    if (body.event === 'error') {
      item.onEvent({ event: 'error', message: typeof body.message === 'string' ? body.message : '' })
      return true
    }
    return false
  }

  /**
   * 发起一轮绑定到 DSH 会话的请求。返回 Promise<string>（完整文字），过程中通过 onDelta 推送增量。
   * 没被 DSH 插件领走 12 秒则报错（DSH 没开 / 插件没加载）；插件领走后超时默认 10 分钟。
   */
  startTurn({ id, text, mode = 'info', signal, timeoutMs, onDelta }) {
    const turnId = String(id || '')
    const clean = String(text || '').trim()
    return new Promise((resolve, reject) => {
      let settled = false
      let full = ''
      const item = {
        id: turnId,
        text: clean,
        mode,
        ts: Date.now(),
        claimed: false,
        onEvent: null,
      }
      const finish = (err, doneText) => {
        if (settled) return
        settled = true
        clearTimeout(item.claimTimer)
        clearTimeout(turnTimer)
        try { signal?.removeEventListener?.('abort', onAbort) } catch {}
        if (this.pending.get(turnId) === item) this.pending.delete(turnId)
        const i = this.outbox.indexOf(item)
        if (i >= 0) this.outbox.splice(i, 1)
        if (err) reject(err)
        else resolve(full || String(doneText || ''))
      }
      const emitDelta = (delta) => {
        if (settled || !delta) return
        full += delta
        try {
          const r = onDelta?.(delta)
          if (r && typeof r.catch === 'function') r.catch(() => {})
        } catch {}
      }
      const onAbort = () => {
        if (settled) return
        if (item.claimed) {
          this.cancels.push(turnId)
          this.wake()
        }
        finish(abortError())
      }
      item.onEvent = (ev) => {
        if (settled) return
        if (ev.event === 'delta') {
          emitDelta(ev.delta)
          return
        }
        if (ev.event === 'done') {
          const t = String(ev.text || '')
          if (!full && t) emitDelta(t)
          finish(null, t)
          return
        }
        if (ev.event === 'error') {
          finish(new Error(String(ev.message || 'DSH 会话本轮出错').slice(0, 500)))
        }
      }
      item.claimTimer = setTimeout(() => {
        if (!item.claimed) {
          finish(new Error('DSH 语音会话桥没接上（DSH 没开，或 dsh-voice-panel 桥接插件没加载）'), '')
        }
      }, UNCLAIMED_TIMEOUT_MS)
      const turnTimer = setTimeout(() => {
        if (settled) return
        if (item.claimed) {
          this.cancels.push(turnId)
          this.wake()
        }
        finish(new Error('DSH 会话这轮超过 ' + Math.round((timeoutMs || DEFAULT_TURN_TIMEOUT_MS) / 60000) + ' 分钟没结束，已取消'), '')
      }, Math.max(10000, Number(timeoutMs) || DEFAULT_TURN_TIMEOUT_MS))
      try { item.claimTimer.unref?.() } catch {}
      try { turnTimer.unref?.() } catch {}
      if (signal?.aborted) {
        onAbort()
        return
      }
      try { signal?.addEventListener?.('abort', onAbort, { once: true }) } catch {}
      if (this.outbox.length >= MAX_OUTBOX) {
        finish(new Error('DSH 语音会话桥排队太多，先挂断重试'), '')
        return
      }
      this.outbox.push(item)
      this.wake()
    })
  }
}

export const bridge = new SessionBridge()
