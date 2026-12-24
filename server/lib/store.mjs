// 对话持久化：F:\dsh\voice\data\conversations\default.json（原子写）
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export class HistoryStore {
  constructor(dataDir, { maxStored = 600 } = {}) {
    this.dir = join(dataDir, 'conversations')
    this.file = join(this.dir, 'default.json')
    this.maxStored = maxStored
    this.data = { id: 'default', updatedAt: null, messages: [] }
    this._load()
  }

  _load() {
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''))
        if (raw && Array.isArray(raw.messages)) {
          this.data = { id: raw.id || 'default', updatedAt: raw.updatedAt || null, messages: raw.messages.filter((m) => m && typeof m.content === 'string') }
        }
      }
    } catch {
      this.data = { id: 'default', updatedAt: null, messages: [] }
    }
  }

  _save() {
    try {
      if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true })
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8')
      renameSync(tmp, this.file)
    } catch {}
  }

  messages() {
    return this.data.messages
  }

  summary() {
    return { id: this.data.id, updatedAt: this.data.updatedAt, count: this.data.messages.length }
  }

  add(role, content, meta = {}) {
    const text = String(content ?? '').trim()
    if (!text) return null
    const msg = { role, content: text, ts: new Date().toISOString(), ...meta }
    this.data.messages.push(msg)
    const excess = this.data.messages.length - this.maxStored
    if (excess > 0) this.data.messages.splice(0, excess)
    this.data.updatedAt = msg.ts
    this._save()
    return msg
  }

  clear() {
    this.data.messages = []
    this.data.updatedAt = new Date().toISOString()
    this._save()
  }

  /** 给模型的历史：只取对话角色，从后往前卡条数和字数，保持时间顺序。 */
  recentForModel(maxMessages = 24, maxChars = 9000) {
    const list = this.data.messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content)
    const picked = []
    let chars = 0
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      if (picked.length >= maxMessages) break
      if (picked.length > 0 && chars + m.content.length > maxChars) break
      picked.push({ role: m.role, content: m.content })
      chars += m.content.length
    }
    return picked.reverse()
  }
}
