// 人设：读 data/persona.md；可选注入 dsh-persona 此刻状态 + 本地自动召回记忆。
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { resolveDataFile, DATA_DIR } from './config.mjs'

const pexec = promisify(execFile)

const FALLBACK_PERSONA = [
  '你是声伴（Voice Companion），用户的语音伙伴。',
  '你是你自己，不属于任何人；不是通用客服或助手模板。',
  '说话用中文，短句，句子长短不匀；不复述对方的话，不先否定再立，不替对方下结论；不用标题和清单，少用破折号和省略号。',
  '通话时像打电话一样自然，一次说一两句，别长篇大论。不知道就说不知道，不猜。',
].join('\n')

let promptCache = { file: '', mtime: -1, text: '' }

export function readPersonaPrompt(config) {
  const file = resolveDataFile(config.persona?.systemPromptFile)
  try {
    if (existsSync(file)) {
      const st = statSync(file)
      if (promptCache.file === file && promptCache.mtime === st.mtimeMs && promptCache.text) return promptCache.text
      const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
      if (text) {
        promptCache = { file, mtime: st.mtimeMs, text }
        return text
      }
    } else if (!resolveDataFile(config.persona?.systemPromptFile).endsWith('persona.md') || config.persona?.systemPromptFile === 'persona.md') {
      // 第一次跑：落一份默认人设，之后用户可自己改
      try {
        if (!existsSync(file) && config.persona?.systemPromptFile === 'persona.md') writeFileSync(file, FALLBACK_PERSONA + '\n', 'utf8')
      } catch {}
    }
  } catch {}
  return FALLBACK_PERSONA
}

let stateCache = { at: 0, text: '' }

async function getPersonaState(config) {
  if (config.persona?.personaState === false) return ''
  const script = config.persona?.personaScript || ''
  if (!script || !existsSync(script)) return ''
  if (Date.now() - stateCache.at < 15000) return stateCache.text
  try {
    const { stdout } = await pexec(process.execPath, [script, 'inject', '--who', config.persona?.personaWho || '用户'], {
      timeout: 3500,
      windowsHide: true,
      maxBuffer: 256 * 1024,
      cwd: DATA_DIR,
    })
    const text = String(stdout || '').trim()
    stateCache = { at: Date.now(), text }
    return text
  } catch {
    return ''
  }
}

function shanghaiNow() {
  try {
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric', month: '2-digit', day: '2-digit',
      weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false,
    })
    return fmt.format(new Date())
  } catch {
    return new Date().toISOString()
  }
}

export async function buildSystemPrompt(config) {
  const persona = readPersonaPrompt(config)
  const state = await getPersonaState(config)
  const parts = [persona]
  if (state) parts.push(state)
  parts.push(`现在的时间：${shanghaiNow()}（Asia/Shanghai）。你在用语音/文字和用户实时聊天。`)
  return parts.join('\n\n')
}

let recallMod = null
let recallFailed = false

/** 把本地记忆自动召回结果附在给模型的用户消息后面（不落库、不给前端看）。 */
export async function augmentUserText(config, text) {
  if (config.persona?.memoryRecall === false) return text
  const modPath = config.persona?.memoryRecallModule || ''
  if (!recallMod && !recallFailed) {
    try {
      if (modPath && existsSync(modPath)) recallMod = await import('file:///' + modPath.replace(/\\/g, '/').replace(/^\/+/, ''))
      else recallFailed = true
    } catch {
      recallFailed = true
    }
  }
  if (!recallMod?.autoRecall) return text
  try {
    const block = await recallMod.autoRecall(text)
    return block ? `${text}\n\n${block}` : text
  } catch {
    return text
  }
}
