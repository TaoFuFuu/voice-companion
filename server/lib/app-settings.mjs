// 语音会话策略设置（存 data/app-settings.json，由手机 App「我的 → 会话与语音策略」读写）。
// 两组策略对应 SnowLuma 的会话合并机制：
//   1. mergeWindow 合并窗口：连续语音输入按静默等待/最长等待/条数合并成一轮；总开关关闭时用默认策略（2s / 8s / 6 条）。
//   2. backgroundPool 背景池：她正在回复时来的消息先攒着，等她当前一轮结束再补送；总开关关闭时默认策略为直接打断当前轮。
// 文件里保存的是「打开总开关后要用的自定义值」（首次初始化取当前 SnowLuma 配置：15/60/10、200/20）。
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from './config.mjs'

export const SETTINGS_PATH = join(DATA_DIR, 'app-settings.json')

export const DEFAULT_MERGE = Object.freeze({ waitSec: 2, maxWaitSec: 8, maxCount: 6 })
export const DEFAULT_POOL = Object.freeze({ maxItems: 40, injectLimit: 20 })

export const STORED_DEFAULTS = Object.freeze({
  mergeWindow: Object.freeze({ enabled: false, waitSec: 15, maxWaitSec: 60, maxCount: 10 }),
  backgroundPool: Object.freeze({ enabled: false, maxItems: 200, injectLimit: 20 }),
})

export const LIMITS = Object.freeze({
  waitSec: [0, 60],
  maxWaitSec: [1, 600],
  maxCount: [1, 100],
  maxItems: [1, 1000],
  injectLimit: [1, 500],
})

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v) }
function clone(v) { return JSON.parse(JSON.stringify(v)) }

function num(v, fallback, [min, max], integer = false) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  const x = integer ? Math.round(n) : Math.round(n * 100) / 100
  return Math.max(min, Math.min(max, x))
}

/** 宽松归一（读盘/缺省时用）：坏值回默认，不抛错。 */
export function normalizeStored(input) {
  const src = isObj(input) ? input : {}
  const mw = isObj(src.mergeWindow) ? src.mergeWindow : {}
  const bp = isObj(src.backgroundPool) ? src.backgroundPool : {}
  return {
    mergeWindow: {
      enabled: mw.enabled === true,
      waitSec: num(mw.waitSec, STORED_DEFAULTS.mergeWindow.waitSec, LIMITS.waitSec),
      maxWaitSec: num(mw.maxWaitSec, STORED_DEFAULTS.mergeWindow.maxWaitSec, LIMITS.maxWaitSec, true),
      maxCount: num(mw.maxCount, STORED_DEFAULTS.mergeWindow.maxCount, LIMITS.maxCount, true),
    },
    backgroundPool: {
      enabled: bp.enabled === true,
      maxItems: num(bp.maxItems, STORED_DEFAULTS.backgroundPool.maxItems, LIMITS.maxItems, true),
      injectLimit: num(bp.injectLimit, STORED_DEFAULTS.backgroundPool.injectLimit, LIMITS.injectLimit, true),
    },
  }
}

/** 严格校验 App POST 的设置；失败抛带 status 的 Error。 */
export function validateSettingsInput(input) {
  if (!isObj(input)) throw Object.assign(new Error('设置必须是对象'), { status: 400 })
  const merged = normalizeStored(input)
  if ('mergeWindow' in input) {
    const m = input.mergeWindow
    if (!isObj(m)) throw Object.assign(new Error('mergeWindow 必须是对象'), { status: 400 })
    if ('enabled' in m && typeof m.enabled !== 'boolean') throw Object.assign(new Error('合并窗口总开关必须是布尔值'), { status: 400 })
    if ('waitSec' in m) {
      const n = Number(m.waitSec)
      if (!Number.isFinite(n) || n < LIMITS.waitSec[0] || n > LIMITS.waitSec[1]) throw Object.assign(new Error(`合并等待秒必须在 ${LIMITS.waitSec[0]} 到 ${LIMITS.waitSec[1]} 秒之间`), { status: 400 })
    }
    if ('maxWaitSec' in m) {
      const n = Number(m.maxWaitSec)
      if (!Number.isFinite(n) || n < LIMITS.maxWaitSec[0] || n > LIMITS.maxWaitSec[1]) throw Object.assign(new Error(`合并最长秒必须在 ${LIMITS.maxWaitSec[0]} 到 ${LIMITS.maxWaitSec[1]} 秒之间`), { status: 400 })
    }
    if ('maxCount' in m) {
      const n = Number(m.maxCount)
      if (!Number.isInteger(n) || n < LIMITS.maxCount[0] || n > LIMITS.maxCount[1]) throw Object.assign(new Error(`合并条数必须是 ${LIMITS.maxCount[0]} 到 ${LIMITS.maxCount[1]} 的整数`), { status: 400 })
    }
  }
  if ('backgroundPool' in input) {
    const p = input.backgroundPool
    if (!isObj(p)) throw Object.assign(new Error('backgroundPool 必须是对象'), { status: 400 })
    if ('enabled' in p && typeof p.enabled !== 'boolean') throw Object.assign(new Error('背景池总开关必须是布尔值'), { status: 400 })
    if ('maxItems' in p) {
      const n = Number(p.maxItems)
      if (!Number.isInteger(n) || n < LIMITS.maxItems[0] || n > LIMITS.maxItems[1]) throw Object.assign(new Error(`背景池上限必须是 ${LIMITS.maxItems[0]} 到 ${LIMITS.maxItems[1]} 的整数`), { status: 400 })
    }
    if ('injectLimit' in p) {
      const n = Number(p.injectLimit)
      if (!Number.isInteger(n) || n < LIMITS.injectLimit[0] || n > LIMITS.injectLimit[1]) throw Object.assign(new Error(`注入上限段数必须是 ${LIMITS.injectLimit[0]} 到 ${LIMITS.injectLimit[1]} 的整数`), { status: 400 })
    }
  }
  return merged
}

/** 实际生效策略：关闭总开关就走默认策略，打开才用自定义值。 */
export function effectiveStrategies(stored) {
  const s = normalizeStored(stored)
  const m = s.mergeWindow
  const p = s.backgroundPool
  const merge = m.enabled
    ? { source: 'custom', waitMs: Math.round(m.waitSec * 1000), maxWaitMs: Math.round(m.maxWaitSec * 1000), maxCount: m.maxCount }
    : { source: 'default', waitMs: Math.round(DEFAULT_MERGE.waitSec * 1000), maxWaitMs: Math.round(DEFAULT_MERGE.maxWaitSec * 1000), maxCount: DEFAULT_MERGE.maxCount }
  const pool = p.enabled
    ? { enabled: true, source: 'custom', maxItems: p.maxItems, injectLimit: p.injectLimit }
    : { enabled: false, source: 'default', maxItems: DEFAULT_POOL.maxItems, injectLimit: DEFAULT_POOL.injectLimit }
  return { merge, pool }
}

let cache = { key: '', stored: null, effective: null }

function fileKey() {
  try {
    const st = statSync(SETTINGS_PATH)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}

function loadSnapshot() {
  const key = fileKey()
  if (cache.key === key && cache.stored && cache.effective) return cache
  let stored
  if (key === 'missing') stored = clone(STORED_DEFAULTS)
  else {
    try {
      stored = normalizeStored(JSON.parse(readFileSync(SETTINGS_PATH, 'utf8').replace(/^\uFEFF/, '')))
    } catch {
      stored = clone(STORED_DEFAULTS)
    }
  }
  cache = { key, stored, effective: effectiveStrategies(stored) }
  return cache
}

export function readStoredSettings() {
  return clone(loadSnapshot().stored)
}

export function getEffectiveStrategies() {
  return loadSnapshot().effective
}

export function invalidateSettingsCache() {
  cache = { key: '', stored: null, effective: null }
}

export function writeStoredSettings(next) {
  const normalized = normalizeStored(next)
  const dir = DATA_DIR
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const text = JSON.stringify(normalized, null, 2) + '\n'
  const tmp = SETTINGS_PATH + '.tmp-' + process.pid
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, SETTINGS_PATH)
  } catch {
    writeFileSync(SETTINGS_PATH, text, 'utf8')
    try { unlinkSync(tmp) } catch {}
  }
  invalidateSettingsCache()
  return clone(normalized)
}

export function settingsPayload() {
  const stored = readStoredSettings()
  return {
    ok: true,
    settings: stored,
    effective: effectiveStrategies(stored),
    defaults: {
      mergeWindow: { ...DEFAULT_MERGE },
      backgroundPool: { ...DEFAULT_POOL, mode: 'barge-in' },
    },
    limits: LIMITS,
    path: SETTINGS_PATH,
  }
}

/** 把提交的局部/完整设置合并进当前存储值并校验；不写盘（server 负责写）。 */
export function mergeSettingsPatch(current, patch) {
  if (!isObj(patch)) throw Object.assign(new Error('设置格式不对'), { status: 400 })
  const next = normalizeStored(current)
  const validated = validateSettingsInput(patch)
  for (const group of ['mergeWindow', 'backgroundPool']) {
    if (isObj(patch[group])) {
      for (const k of Object.keys(next[group])) {
        if (k in patch[group]) next[group][k] = validated[group][k]
      }
    }
  }
  return next
}
