// 配置加载：data/config.json 可手工改（改完服务热读取，不用重启）。
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
export const DATA_DIR = process.env.COLUMBINA_VOICE_DATA
  ? (isAbsolute(process.env.COLUMBINA_VOICE_DATA) ? process.env.COLUMBINA_VOICE_DATA : join(ROOT, process.env.COLUMBINA_VOICE_DATA))
  : join(ROOT, 'data')
export const CONFIG_PATH = join(DATA_DIR, 'config.json')
export const PUBLIC_DIR = join(ROOT, 'public')

export const DEFAULT_CONFIG = {
  server: {
    host: '127.0.0.1',
    port: 8787,
    publicUrl: '',
  },
  access: {
    token: '',
  },
  persona: {
    name: '声伴',
    systemPromptFile: 'persona.md',
    memoryRecall: true,
    personaState: true,
    personaScript: '',
    personaWho: '',
  },
  llm: {
    baseUrl: '',
    apiKey: '',
    model: '',
    temperature: 0.75,
    maxTokens: 800,
    timeoutMs: 60000,
    historyMessages: 24,
    historyChars: 9000,
    stream: true,
    extraBody: {},
    extraHeaders: {},
  },
  asr: {
    baseUrl: '',
    apiKey: '',
    model: '',
    language: 'zh',
    timeoutMs: 30000,
  },
  tts: {
    baseUrl: '',
    apiKey: '',
    model: '',
    voice: '',
    format: 'mp3',
    speed: 1.0,
    timeoutMs: 30000,
    extraBody: {},
  },
  call: {
    sampleRate: 16000,
    vadThreshold: 0.02,
    silenceMs: 750,
    minSpeechMs: 240,
    maxUtteranceMs: 25000,
    bargeIn: true,
    bargeInThreshold: 0.07,
    bargeInMs: 600,
  },
  limits: {
    maxWsClients: 8,
    maxMessageBytes: 262144,
    maxHistoryStored: 600,
    authFailWindowMs: 60000,
    authFailMax: 20,
    authTimeoutMs: 5000,
  },
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function merge(base, over) {
  const out = Array.isArray(base) ? base.slice() : isObj(base) ? { ...base } : base
  if (!isObj(over)) return over === undefined ? out : over
  if (!isObj(out)) return merge({}, over)
  for (const [k, v] of Object.entries(over)) {
    if (isObj(v) && isObj(out[k])) out[k] = merge(out[k], v)
    else if (v !== undefined) out[k] = v
  }
  return out
}

function ensureDirs() {
  for (const d of [DATA_DIR, join(DATA_DIR, 'conversations')]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
  }
}

let cached = null
let cachedMtime = -1

export function getConfig() {
  ensureDirs()
  let raw = null
  let mtime = 0
  if (existsSync(CONFIG_PATH)) {
    try {
      mtime = statSync(CONFIG_PATH).mtimeMs
      raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''))
    } catch (e) {
      // 配置写坏时保留上一版能用的配置，不让服务挂掉
      if (cached) return cached
      throw new Error('config.json 解析失败: ' + e.message)
    }
  }
  if (cached && cachedMtime === mtime && raw) return cached
  const base = merge(DEFAULT_CONFIG, raw || {})
  if (!base.access.token) {
    base.access.token = randomBytes(16).toString('hex')
    try {
      writeFileSync(CONFIG_PATH, JSON.stringify(raw ? merge(raw, { access: { token: base.access.token } }) : base, null, 2) + '\n', 'utf8')
      mtime = statSync(CONFIG_PATH).mtimeMs
    } catch {}
  }
  if (!existsSync(CONFIG_PATH)) {
    try { writeFileSync(CONFIG_PATH, JSON.stringify(base, null, 2) + '\n', 'utf8') } catch {}
  }
  cached = base
  cachedMtime = mtime
  return cached
}

/** 解析 persona 提示文件路径（相对 data 目录）。 */
export function resolveDataFile(file) {
  if (!file) return join(DATA_DIR, 'persona.md')
  return isAbsolute(file) ? file : join(DATA_DIR, file)
}

/** 给浏览器看的配置摘要：绝不带 apiKey/token。 */
export function publicConfig(config = getConfig()) {
  const llmOn = !!(config.llm.baseUrl && config.llm.model)
  const asrOn = !!(config.asr.baseUrl && config.asr.model)
  const ttsOn = !!(config.tts.baseUrl && config.tts.model && config.tts.voice)
  return {
    name: config.persona?.name || '哥伦比娅',
    llm: { configured: llmOn, model: config.llm.model || '' },
    asr: { configured: asrOn, model: config.asr.model || '' },
    tts: { configured: ttsOn, model: config.tts.model || '', voice: config.tts.voice || '' },
    call: {
      sampleRate: config.call.sampleRate,
      silenceMs: config.call.silenceMs,
      bargeIn: config.call.bargeIn,
    },
    limits: { maxHistoryStored: config.limits.maxHistoryStored },
    publicUrl: config.server.publicUrl || '',
  }
}
