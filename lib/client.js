// dsh-voice-panel · 浏览器半边（手写 __ModuleLoader__ bundle，无需构建工具）
// 在 DSH 设置页注册独立页签「声伴」：服务状态 / 启动控制 / 手机扫码配对 / 云端接口配置。
// 只通过同源 HTTP（/api/dsh-voice-panel/*）和宿主半边通信；不改框架、不读写别的插件 DOM。
window.__ModuleLoader__.load({
  id: 'dsh-voice-panel',
  factory: function (require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React
    const API = '/api/dsh-voice-panel'
    const PANEL_VERSION = '0.6.0'
    const FRAGMENT = React.Fragment
    const asStr = (x) => (typeof x === 'string' ? x : '')

    async function api(path, opts) {
      const res = await fetch(API + path, Object.assign({ cache: 'no-store' }, opts || {}))
      let body = null
      try { body = await res.json() } catch {}
      if (!res.ok || !body || body.ok === false) {
        throw new Error((body && body.error) || ('HTTP ' + res.status))
      }
      return body
    }

    function clockLabel(ms) {
      try {
        const d = new Date(ms)
        const p = (n) => (n < 10 ? '0' + n : String(n))
        return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
      } catch { return '—' }
    }

    function toForm(c) {
      const cfg = c || {}
      const s = (x) => (typeof x === 'string' ? x : '')
      return {
        llm: { baseUrl: s(cfg.llm && cfg.llm.baseUrl), model: s(cfg.llm && cfg.llm.model), apiKey: '' },
        asr: { baseUrl: s(cfg.asr && cfg.asr.baseUrl), model: s(cfg.asr && cfg.asr.model), apiKey: '' },
        tts: {
          baseUrl: s(cfg.tts && cfg.tts.baseUrl),
          model: s(cfg.tts && cfg.tts.model),
          voice: s(cfg.tts && cfg.tts.voice),
          format: s(cfg.tts && cfg.tts.format) || 'mp3',
          speed: String(Number.isFinite(Number(cfg.tts && cfg.tts.speed)) && Number(cfg.tts.speed) > 0 ? Number(cfg.tts.speed) : 1),
          apiKey: '',
        },
      }
    }

    async function copyText(text) {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
        return
      }
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      let ok = false
      try { ok = document.execCommand('copy') } finally { document.body.removeChild(ta) }
      if (!ok) throw new Error('浏览器不允许自动复制，请手动选中链接')
    }

    const CSS = `
.cv-root{padding:4px 0 28px;max-width:820px;color:var(--dsw-alias-label-primary,#1f2329);font-size:13px;line-height:1.55;}
.cv-root *{box-sizing:border-box;}
.cv-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:14px;}
.cv-mark{flex:none;width:38px;height:38px;border-radius:11px;background:var(--dsw-alias-bg-layer-2,#eef1f5);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));display:flex;align-items:center;justify-content:center;}
.cv-title{margin:0;font-size:16px;font-weight:650;line-height:1.35;}
.cv-sub{margin:3px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);line-height:1.55;}
.cv-card{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:12px;padding:14px 16px;margin-bottom:12px;}
.cv-card-quiet{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));}
.cv-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;}
.cv-card h3{margin:0;font-size:13.5px;font-weight:650;line-height:1.4;}
.cv-muted{color:var(--dsw-alias-label-secondary,#6b7280);font-size:12px;line-height:1.6;}
.cv-status-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px;}
.cv-stat{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16));border-radius:10px;padding:9px 11px;min-width:0;}
.cv-stat-label{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280);margin-bottom:3px;}
.cv-stat-value{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;line-height:1.4;word-break:break-word;}
.cv-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary,#9ca3af);}
.cv-dot.ok{background:var(--dsw-alias-state-success-primary,#16a34a);}
.cv-dot.warn{background:var(--dsw-alias-state-warn-primary,#d97706);}
.cv-dot.err{background:var(--dsw-alias-state-error-primary,#dc2626);}
.cv-stat-sub{font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.cv-btn-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px;}
.cv-btn{font:inherit;font-size:12.5px;line-height:1.2;padding:8px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#111827);cursor:pointer;transition:background-color .15s ease,opacity .15s ease;}
.cv-btn:hover:not(:disabled){filter:brightness(.97);}
.cv-btn:disabled{opacity:.45;cursor:default;}
.cv-btn-primary{background:var(--dsw-alias-brand-primary,#3b6ef1);border-color:var(--dsw-alias-brand-primary,#3b6ef1);color:#fff;font-weight:600;}
.cv-btn-danger{color:var(--dsw-alias-state-error-primary,#dc2626);}
.cv-msg{font-size:12px;line-height:1.55;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));color:var(--dsw-alias-label-secondary,#6b7280);margin-top:10px;word-break:break-word;}
.cv-msg.ok{color:var(--dsw-alias-state-success-primary,#15803d);}
.cv-msg.err{color:var(--dsw-alias-state-error-primary,#dc2626);}
.cv-msg.warn{color:var(--dsw-alias-state-warn-primary,#b45309);}
.cv-progress{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.16));overflow:hidden;margin-top:10px;position:relative;}
.cv-progress-bar{position:absolute;top:0;bottom:0;left:0;width:36%;border-radius:999px;background:var(--dsw-alias-brand-primary,#3b6ef1);animation:cvslide 1.15s ease-in-out infinite;}
@keyframes cvslide{0%{left:-36%;width:30%}50%{left:35%;width:40%}100%{left:104%;width:30%}}
@media (prefers-reduced-motion:reduce){.cv-progress-bar{animation:none;left:0;width:100%;opacity:.6}}
.cv-details{margin-top:10px;}
.cv-details summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);user-select:none;}
.cv-pre{margin:8px 0 0;padding:9px 10px;border-radius:8px;max-height:190px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:11px;line-height:1.55;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));color:var(--dsw-alias-label-secondary,#6b7280);}
.cv-pair{display:flex;gap:18px;align-items:flex-start;}
.cv-qr-wrap{flex:none;width:176px;}
.cv-qr{display:block;width:176px;height:176px;object-fit:contain;border-radius:10px;background:#f3efe4;padding:6px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));}
.cv-qr-empty{width:176px;height:176px;border-radius:10px;border:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.35));display:flex;align-items:center;justify-content:center;text-align:center;color:var(--dsw-alias-label-secondary,#6b7280);font-size:12px;padding:12px;}
.cv-pair-info{flex:1;min-width:0;}
.cv-pair-caption{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280);margin-bottom:4px;}
.cv-link{font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:11.5px;line-height:1.5;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16));border-radius:8px;padding:7px 9px;word-break:break-all;user-select:all;}
.cv-steps{margin:10px 0 0;padding-left:19px;color:var(--dsw-alias-label-secondary,#6b7280);font-size:12px;line-height:1.7;}
.cv-steps li{margin:1px 0;}
.cv-note{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280);line-height:1.6;margin-top:8px;}
.cv-warn{color:var(--dsw-alias-state-warn-primary,#b45309);}
.cv-provider{padding:12px 0 2px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16));margin-top:12px;}
.cv-provider:first-of-type{border-top:0;margin-top:4px;padding-top:2px;}
.cv-provider-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;}
.cv-provider-name{font-size:13px;font-weight:650;}
.cv-provider-desc{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280);}
.cv-tag{font-size:11px;line-height:1.4;padding:2px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));color:var(--dsw-alias-label-secondary,#6b7280);white-space:nowrap;}
.cv-tag.ok{color:var(--dsw-alias-state-success-primary,#15803d);}
.cv-tag.warn{color:var(--dsw-alias-state-warn-primary,#b45309);}
.cv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px 12px;}
.cv-span2{grid-column:1/-1;}
.cv-field{display:flex;flex-direction:column;gap:4px;min-width:0;}
.cv-field-label{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280);}
.cv-input{width:100%;height:32px;padding:0 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#111827);font:inherit;font-size:12.5px;outline:none;}
.cv-input:focus{border-color:var(--dsw-alias-brand-primary,#3b6ef1);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary,#3b6ef1) 18%,transparent);}
.cv-input:disabled{opacity:.6;}
.cv-input::placeholder{color:var(--dsw-alias-state-idle-primary,#9ca3af);opacity:.9;}
.cv-select{cursor:pointer;}
.cv-model-row{display:flex;gap:8px;align-items:center;}
.cv-model-row .cv-select{flex:1;min-width:0;}
.cv-btn-small{flex:none;padding:7px 11px;font-size:12px;}
.cv-model-msg{font-size:11px;line-height:1.5;margin-top:1px;color:var(--dsw-alias-label-secondary,#6b7280);word-break:break-word;}
.cv-model-msg.err{color:var(--dsw-alias-state-error-primary,#dc2626);}
.cv-model-msg.ok{color:var(--dsw-alias-state-success-primary,#15803d);}
.cv-clone{grid-column:1/-1;border:1px dashed var(--dsw-alias-border-l2,#d8dde6);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;}
.cv-clone-title{font-size:12px;font-weight:600;line-height:1.4;}
.cv-clone-desc{font-size:11px;line-height:1.6;color:var(--dsw-alias-label-secondary,#6b7280);}
.cv-clone-row{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap;}
.cv-clone-row > *{flex:1;min-width:150px;}
.cv-file{padding:6px 8px;height:auto;font-size:11px;line-height:1.4;}
.cv-mono{font-family:var(--dsw-font-family-mono,ui-monospace,Consolas,monospace);font-size:11.5px;}
.cv-foot{margin-top:12px;font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);line-height:1.6;word-break:break-all;}
@media (max-width:640px){
  .cv-status-grid{grid-template-columns:repeat(2,minmax(0,1fr));}
  .cv-pair{flex-direction:column;align-items:stretch;}
  .cv-qr-wrap{width:176px;}
  .cv-grid{grid-template-columns:1fr;}
  .cv-span2{grid-column:auto;}
}
`

    class Guard extends React.Component {
      constructor(props) { super(props); this.state = { err: null } }
      static getDerivedStateFromError(e) { return { err: String((e && e.message) || e) } }
      componentDidCatch(e) { try { console.error('[dsh-voice-panel] 设置页渲染失败', e) } catch {} }
      render() {
        if (this.state.err) {
          return h('div', { className: 'cv-root' },
            h('div', { className: 'cv-msg err' }, '「声伴」设置页渲染出错了：' + this.state.err))
        }
        return this.props.children
      }
    }

    function Dot({ tone }) { return h('span', { className: 'cv-dot ' + (tone || '') }) }

    function StatCard({ label, tone, value, sub }) {
      return h('div', { className: 'cv-stat' },
        h('div', { className: 'cv-stat-label' }, label),
        h('div', { className: 'cv-stat-value' }, h(Dot, { tone }), h('span', null, value)),
        sub ? h('div', { className: 'cv-stat-sub', title: sub }, sub) : null)
    }

    function Field({ label, value, onChange, placeholder, type, mono, disabled, wide, min, max, step, inputMode }) {
      return h('label', { className: 'cv-field' + (wide ? ' cv-span2' : '') },
        h('span', { className: 'cv-field-label' }, label),
        h('input', {
          className: 'cv-input' + (mono ? ' cv-mono' : ''),
          type: type || 'text',
          value: value || '',
          placeholder: placeholder || '',
          spellCheck: false,
          autoComplete: 'off',
          ...(inputMode ? { inputMode } : {}),
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(step !== undefined ? { step } : {}),
          disabled: !!disabled,
          onChange: (e) => onChange(e.target.value),
        }))
    }

    function ProviderBlock({ title, desc, ready, hasKey, tagText, children, last }) {
      return h('div', { className: 'cv-provider' },
        h('div', { className: 'cv-provider-head' },
          h('span', { className: 'cv-provider-name' }, title),
          desc ? h('span', { className: 'cv-provider-desc' }, desc) : null,
          h('span', { className: 'cv-tag ' + (ready ? 'ok' : 'warn') }, tagText || (ready ? '已就绪' : '待填')),
          !hasKey ? h('span', { className: 'cv-tag' }, 'Key 未填') : null),
        h('div', { className: 'cv-grid' }, children))
    }

    const EMPTY_FETCH = () => ({ loading: false, error: '', hint: '' })

    const CLONE_AUDIO_MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm' }

    function cloneAudioMime(file) {
      const t = String((file && file.type) || '').toLowerCase()
      if (/^audio\//.test(t)) return t === 'audio/mp3' ? 'audio/mpeg' : t
      const ext = String((file && file.name) || '').split('.').pop().toLowerCase()
      return CLONE_AUDIO_MIME[ext] || 'audio/mpeg'
    }

    async function fileToAudioDataUrl(file) {
      if (!file) throw new Error('请先选择参考音频文件')
      if (Number(file.size) > 10 * 1024 * 1024) throw new Error('音频不能超过 10MB，请剪成 8–10 秒的片段')
      let buf
      try {
        buf = new Uint8Array(await file.arrayBuffer())
      } catch (e) {
        throw new Error('读取音频文件失败：' + String((e && e.message) || e))
      }
      if (!buf.length) throw new Error('音频文件是空的')
      if (buf.length > 10 * 1024 * 1024) throw new Error('音频不能超过 10MB，请剪成 8–10 秒的片段')
      let bin = ''
      const chunk = 0x8000
      for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk))
      return 'data:' + cloneAudioMime(file) + ';base64,' + btoa(bin)
    }

    function ModelSelect({ label, value, onChange, options, meta, onFetch, disabled, canFetch }) {
      const list = Array.isArray(options) ? options : []
      const m = meta || EMPTY_FETCH()
      const hasValue = !!value
      const inList = list.includes(value)
      return h('div', { className: 'cv-field cv-span2' },
        h('span', { className: 'cv-field-label' }, label),
        h('div', { className: 'cv-model-row' },
          h('select', {
            className: 'cv-input cv-select cv-mono',
            value: value || '',
            disabled: !!disabled || (!list.length && !hasValue),
            onChange: (e) => onChange(e.target.value),
          },
            h('option', { value: '' }, list.length ? '请选择模型…' : '填好 Base URL 和 API Key 后，点右侧「获取模型」'),
            hasValue && !inList ? h('option', { value }, value + '（当前）') : null,
            list.map((id) => h('option', { key: id, value: id }, id))),
          h('button', {
            type: 'button',
            className: 'cv-btn cv-btn-small',
            disabled: !!disabled || m.loading || !canFetch,
            title: canFetch ? '从该平台的 /models 接口获取模型列表' : '先填 Base URL 和 API Key（已保存的 Key 可留空）',
            onClick: onFetch,
          }, m.loading ? '获取中…' : '获取模型')),
        m.error ? h('div', { className: 'cv-model-msg err' }, m.error) : (m.hint ? h('div', { className: 'cv-model-msg' }, m.hint) : null))
    }

    function Panel() {
      const [status, setStatus] = useState(null)
      const [statusErr, setStatusErr] = useState('')
      const [busy, setBusy] = useState('')
      const [actionMsg, setActionMsg] = useState(null)
      const [logOpen, setLogOpen] = useState(false)
      const [cfgMeta, setCfgMeta] = useState(null)
      const [cfgLoaded, setCfgLoaded] = useState(false)
      const [form, setForm] = useState(toForm(null))
      const [cfgMsg, setCfgMsg] = useState(null)
      const [models, setModels] = useState({ llm: [], asr: [], tts: [] })
      const [modelFetch, setModelFetch] = useState({ llm: EMPTY_FETCH(), asr: EMPTY_FETCH(), tts: EMPTY_FETCH() })
      const [cloneFile, setCloneFile] = useState(null)
      const [cloneName, setCloneName] = useState('')
      const [cloneText, setCloneText] = useState('')
      const [cloneBusy, setCloneBusy] = useState(false)
      const [cloneMsg, setCloneMsg] = useState(null)
      const aliveRef = useRef(true)
      const refreshStatusRef = useRef(null)
      const lastSavedVoiceRef = useRef('')

      const refreshStatus = useCallback(async () => {
        try {
          const j = await api('/status')
          if (!aliveRef.current) return
          setStatus(j)
          const remoteVoice = asStr(j && j.config && j.config.tts && j.config.tts.voice)
          if (remoteVoice !== lastSavedVoiceRef.current) {
            const prev = lastSavedVoiceRef.current
            lastSavedVoiceRef.current = remoteVoice
            setCfgMeta((m) => m ? Object.assign({}, m, { tts: Object.assign({}, m.tts, { voice: remoteVoice, ready: !!(m.tts && m.tts.baseUrl && m.tts.model && remoteVoice) }) }) : m)
            setForm((f) => {
              const cur = asStr(f && f.tts && f.tts.voice)
              if (cur === prev) return Object.assign({}, f, { tts: Object.assign({}, f.tts, { voice: remoteVoice }) })
              return f
            })
          }
          setStatusErr('')
        } catch (e) {
          if (aliveRef.current && !aliveRef.current) return
          if (aliveRef.current) setStatusErr(String((e && e.message) || e))
        }
      }, [])

      useEffect(() => {
        aliveRef.current = true
        refreshStatusRef.current = refreshStatus
        refreshStatus()
        const timer = setInterval(() => { if (!document.hidden) refreshStatus() }, 2500)
        return () => { aliveRef.current = false; clearInterval(timer); refreshStatusRef.current = null }
      }, [refreshStatus])

      const loadConfig = useCallback(async () => {
        setCfgMsg(null)
        try {
          const j = await api('/config')
          if (!aliveRef.current) return
          setCfgMeta(j.config)
          setForm(toForm(j.config))
          lastSavedVoiceRef.current = asStr(j.config && j.config.tts && j.config.tts.voice)
          setModels({ llm: [], asr: [], tts: [] })
          setModelFetch({ llm: EMPTY_FETCH(), asr: EMPTY_FETCH(), tts: EMPTY_FETCH() })
          setCfgLoaded(true)
        } catch (e) {
          if (!aliveRef.current) return
          setCfgMsg({ tone: 'err', text: '读取配置失败：' + String((e && e.message) || e) })
        }
      }, [])

      useEffect(() => { loadConfig() }, [loadConfig])

      const setField = (group, key) => (value) => {
        setForm((f) => Object.assign({}, f, { [group]: Object.assign({}, f[group], { [key]: value }) }))
        if (key === 'baseUrl' || key === 'apiKey') {
          setModels((m) => (m[group] && m[group].length ? Object.assign({}, m, { [group]: [] }) : m))
          setModelFetch((mf) => {
            const cur = mf[group] || EMPTY_FETCH()
            if (!cur.loading && !cur.error && !cur.hint) return mf
            return Object.assign({}, mf, { [group]: EMPTY_FETCH() })
          })
        }
      }

      async function fetchModels(group) {
        const f = form[group]
        const baseUrl = (f.baseUrl || '').trim()
        if (!baseUrl) {
          setModelFetch((mf) => Object.assign({}, mf, { [group]: { loading: false, error: '请先填 ' + group.toUpperCase() + ' 的 Base URL', hint: '' } }))
          return
        }
        const key = (f.apiKey || '').trim()
        const savedHasKey = !!(cfgMeta && cfgMeta[group] && cfgMeta[group].hasKey)
        if (!key && !savedHasKey) {
          setModelFetch((mf) => Object.assign({}, mf, { [group]: { loading: false, error: '请先填 ' + group.toUpperCase() + ' 的 API Key', hint: '' } }))
          return
        }
        setModelFetch((mf) => Object.assign({}, mf, { [group]: { loading: true, error: '', hint: '' } }))
        try {
          const j = await api('/models', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: group, baseUrl, apiKey: key }),
          })
          if (!aliveRef.current) return
          const list = Array.isArray(j.models) ? j.models : []
          setModels((m) => Object.assign({}, m, { [group]: list }))
          const extra = j.warning ? '；' + j.warning : ''
          setModelFetch((mf) => Object.assign({}, mf, { [group]: { loading: false, error: '', hint: '获取到 ' + list.length + ' 个模型' + (j.total && j.total !== j.count ? '（共 ' + j.total + ' 个，已筛选）' : '') + extra } }))
        } catch (e) {
          if (!aliveRef.current) return
          setModelFetch((mf) => Object.assign({}, mf, { [group]: { loading: false, error: String((e && e.message) || e), hint: '' } }))
        }
      }

      async function uploadVoiceClone() {
        if (cloneBusy) return
        if (!cloneFile) { setCloneMsg({ tone: 'err', text: '请先选择参考音频文件（mp3 / wav / m4a / flac / ogg / webm）' }); return }
        if (!cloneName.trim()) { setCloneMsg({ tone: 'err', text: '请给音色起个名字（只能用英文字母、数字、下划线和短横线）' }); return }
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(cloneName.trim())) { setCloneMsg({ tone: 'err', text: '音色名只能用英文字母、数字、下划线和短横线（最长 64 个字符，例如 columbina）；不能用中文、空格或其他符号' }); return }
        if (!cloneText.trim()) { setCloneMsg({ tone: 'err', text: '请填写参考音频里逐字对应的文字稿' }); return }
        if (!(cfgMeta && cfgMeta.tts && cfgMeta.tts.hasKey && cfgMeta.tts.baseUrl && cfgMeta.tts.model)) {
          setCloneMsg({ tone: 'err', text: '请先点「保存云端接口配置」保存 TTS 的 Base URL、模型和 API Key，再上传克隆' })
          return
        }
        setCloneBusy(true)
        setCloneMsg({ tone: 'info', text: '正在读取参考音频并上传到云端克隆，请稍等…' })
        try {
          const audioDataUrl = await fileToAudioDataUrl(cloneFile)
          if (!aliveRef.current) return
          const j = await api('/voice/upload', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ customName: cloneName.trim(), text: cloneText.trim(), filename: cloneFile.name || '', audioDataUrl }),
          })
          if (!aliveRef.current) return
          const uri = String(j.uri || '')
          if (!uri) throw new Error('接口没有返回音色 uri')
          setForm((f) => Object.assign({}, f, { tts: Object.assign({}, f.tts, { voice: uri }) }))
          setCfgMeta((m) => m ? Object.assign({}, m, { tts: Object.assign({}, m.tts, { voice: uri, ready: !!(m.tts && m.tts.baseUrl && m.tts.model && uri) }) }) : m)
          lastSavedVoiceRef.current = uri
          setCloneMsg({ tone: 'ok', text: '克隆成功，已自动保存到 voice：' + uri + '。下一轮语音自动使用这个音色；想换再上传一段新的即可。' })
          refreshStatus()
        } catch (e) {
          if (aliveRef.current) setCloneMsg({ tone: 'err', text: '克隆失败：' + String((e && e.message) || e) })
        } finally {
          if (aliveRef.current) setCloneBusy(false)
        }
      }

      async function onStart() {
        if (busy) return
        setBusy('start')
        setLogOpen(true)
        setActionMsg({ tone: 'info', text: '正在用 cmd 打开启动脚本…' })
        try {
          const j = await api('/start', { method: 'POST' })
          if (!aliveRef.current) return
          setActionMsg({ tone: 'ok', text: '已用 cmd 打开启动脚本，弹出一个新的命令窗口。服务会在那个窗口的前台启动并显示步骤和实时日志；关闭窗口即停止服务。' })
          setStatus((s) => (s ? Object.assign({}, s, { service: Object.assign({}, s.service, { launching: true }) }) : s))
          setTimeout(() => { if (aliveRef.current) refreshStatus() }, 1500)
          setTimeout(() => { if (aliveRef.current) refreshStatus() }, 4500)
          setTimeout(() => { if (aliveRef.current) refreshStatus() }, 9000)
        } catch (e) {
          if (aliveRef.current) setActionMsg({ tone: 'err', text: '打开启动控制台失败：' + String((e && e.message) || e) })
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function onStop() {
        if (busy) return
        let yes = false
        try { yes = window.confirm('停止声伴语音服务？\n\n会停掉前台控制台里的语音服务、SSH 隧道和本项目的残留进程；不会动 DSH、SnowLuma、QQ 或阿里云上的其它服务。') } catch {}
        if (!yes) return
        setBusy('stop')
        setActionMsg({ tone: 'info', text: '正在停止服务…' })
        try {
          const j = await api('/stop', { method: 'POST' })
          if (!aliveRef.current) return
          setActionMsg({ tone: 'ok', text: j.message || '服务已停止' })
          refreshStatus()
        } catch (e) {
          if (aliveRef.current) setActionMsg({ tone: 'err', text: '停止失败：' + String((e && e.message) || e) })
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function onRegenerate() {
        if (busy) return
        setBusy('pair')
        try {
          const j = await api('/pairing/regenerate', { method: 'POST' })
          if (!aliveRef.current) return
          setStatus((s) => (s ? Object.assign({}, s, { pairing: j.pairing }) : s))
          setActionMsg({ tone: 'ok', text: '配对二维码和链接已重新生成。' })
          refreshStatus()
        } catch (e) {
          if (aliveRef.current) setActionMsg({ tone: 'err', text: '重新生成失败：' + String((e && e.message) || e) })
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      async function onCopyLink() {
        const url = status && status.pairing && status.pairing.url
        if (!url) return
        try {
          await copyText(url)
          if (aliveRef.current) setActionMsg({ tone: 'ok', text: '配对链接已复制，发到手机浏览器打开即可。' })
        } catch (e) {
          if (aliveRef.current) setActionMsg({ tone: 'err', text: '复制失败：' + String((e && e.message) || e) })
        }
      }

      async function onSaveConfig() {
        if (busy) return
        setBusy('config')
        setCfgMsg({ tone: 'info', text: '正在保存到语音服务数据目录…' })
        try {
          const j = await api('/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(form),
          })
          if (!aliveRef.current) return
          setCfgMeta(j.config)
          setForm(toForm(j.config))
          setModels({ llm: [], asr: [], tts: [] })
          setModelFetch({ llm: EMPTY_FETCH(), asr: EMPTY_FETCH(), tts: EMPTY_FETCH() })
          setCfgMsg({ tone: 'ok', text: (j.message || '已保存；下一轮自动生效') + '。API Key 不会回显到页面；留空的 Key 保持原样。' })
          refreshStatus()
        } catch (e) {
          if (aliveRef.current) setCfgMsg({ tone: 'err', text: '保存失败：' + String((e && e.message) || e) })
        } finally {
          if (aliveRef.current) setBusy('')
        }
      }

      const svc = (status && status.service) || {}
      const cfg = (status && status.config) || null
      const readyCount = cfg ? [cfg.llm && cfg.llm.ready, cfg.asr && cfg.asr.ready, cfg.tts && cfg.tts.ready].filter(Boolean).length : 0
      const anyUp = !!(svc.local || svc.public || svc.console)
      const cloudTone = readyCount === 3 ? 'ok' : readyCount > 0 ? 'warn' : 'off'
      const cloudText = readyCount === 3 ? '3/3 已配置' : (readyCount > 0 ? readyCount + '/3 已配置' : '还没填')
      const cloudSub = cfg ? ['LLM ' + (cfg.llm.ready ? '✓' : '待填'), 'ASR ' + (cfg.asr.ready ? '✓' : '待填'), 'TTS ' + (cfg.tts.ready ? '✓' : '待填')].join(' · ') : ''
      const launching = !!(svc.launching || busy === 'start')
      const startLabel = busy === 'start' ? '正在打开 cmd 窗口…' : (launching ? '启动中…' : (svc.console ? '服务运行中（前台控制台）' : (anyUp ? '请先停止残留服务' : '启动语音服务')))
      const man = cfgMeta || (cfg ? Object.assign({}, cfg) : null)
      const saving = busy === 'config'
      const disabled = !cfgLoaded || !!saving || busy === 'start' || busy === 'stop' || busy === 'pair'
      const canFetch = (group) => {
        const f = form[group] || {}
        const hasKey = !!(f.apiKey && f.apiKey.trim()) || !!(man && man[group] && man[group].hasKey)
        return !!(f.baseUrl && f.baseUrl.trim()) && hasKey
      }

      return h(FRAGMENT, null,
        h('style', null, CSS),
        h('div', { className: 'cv-root', 'data-dsh-voice-panel': PANEL_VERSION },
          h('div', { className: 'cv-head' },
            h('div', { className: 'cv-mark', 'aria-hidden': 'true' },
              h('svg', { width: 22, height: 22, viewBox: '0 0 36 36' },
                h('path', { d: 'M23.6 6.2a13 13 0 1 0 6.2 20.1A11.2 11.2 0 0 1 23.6 6.2Z', fill: 'var(--dsw-alias-brand-primary,#cda65e)' }),
                h('circle', { cx: 27.2, cy: 10.4, r: 1.6, fill: 'var(--dsw-alias-brand-primary,#cda65e)' }))),
            h('div', null, h('h2', { className: 'cv-title' }, '声伴'))),

          statusErr ? h('div', { className: 'cv-msg err' }, '读取服务状态失败：' + statusErr) : null,
          status && status.configError ? h('div', { className: 'cv-msg warn' }, status.configError) : null,

          h('section', { className: 'cv-card' },
            h('div', { className: 'cv-section-head' },
              h('h3', null, '服务状态与启动'),
              h('span', { className: 'cv-muted' }, status ? ('状态更新于 ' + clockLabel(status.now)) : '读取状态中…')),
            h('div', { className: 'cv-status-grid' },
              h(StatCard, { label: '本机服务', tone: svc.local ? 'ok' : 'off', value: svc.local ? '运行中' : '未运行', sub: (status && status.localUrl) || 'http://127.0.0.1:8787' }),
              h(StatCard, { label: '公网入口', tone: svc.public ? 'ok' : 'off', value: svc.public ? '可访问' : '不可用', sub: (status && status.publicUrl) || '未配置' }),
              h(StatCard, { label: '运行方式', tone: svc.console ? 'ok' : anyUp ? 'warn' : 'off', value: svc.console ? '前台控制台' : anyUp ? '已在别处运行' : '未启动', sub: svc.console ? ('cmd pid ' + svc.consolePid) : '点击启动弹出窗口' }),
              h(StatCard, { label: '云端接口', tone: cloudTone, value: cloudText, sub: cloudSub || 'LLM / ASR / TTS' })),
            h('div', { className: 'cv-btn-row' },
              h('button', { type: 'button', className: 'cv-btn cv-btn-primary', disabled: !!busy || !status || launching || anyUp, onClick: onStart }, startLabel),
              h('button', { type: 'button', className: 'cv-btn cv-btn-danger', disabled: !!busy || !anyUp, onClick: onStop }, busy === 'stop' ? '停止中…' : '停止服务'),
              h('button', { type: 'button', className: 'cv-btn', disabled: !!busy, onClick: refreshStatus }, '刷新状态')),
            launching ? h('div', { className: 'cv-progress', role: 'progressbar', 'aria-label': '服务启动中' }, h('div', { className: 'cv-progress-bar' })) : null,
            launching ? h('div', { className: 'cv-msg' }, '正在启动，请查看弹出的 cmd 窗口…') : null,
            !launching && svc.partial ? h('div', { className: 'cv-msg warn' }, '服务状态不完整（本机 ' + (svc.local ? '✓' : '✗') + ' · 公网 ' + (svc.public ? '✓' : '✗') + ' · 控制台 ' + (svc.console ? '✓' : '✗') + '），请先停止再启动。') : null,
            status && status.sessionBinding ? (status.sessionBinding.enabled
              ? h('div', { className: 'cv-msg' }, 'DSH 会话：' + (status.sessionBinding.title || '专用语音会话'))
              : h('div', { className: 'cv-msg warn' }, 'DSH 会话桥未就绪')) : null,
            !status && !statusErr ? h('div', { className: 'cv-msg' }, '读取状态…') : null,
            actionMsg ? h('div', { className: 'cv-msg ' + (actionMsg.tone || '') }, actionMsg.text) : null,
            h('details', { className: 'cv-details', open: logOpen, onToggle: (e) => setLogOpen(!!e.currentTarget.open) },
              h('summary', null, '服务日志'),
              h('pre', { className: 'cv-pre' }, (status && status.logTail) || '暂无日志'))),

          h('section', { className: 'cv-card' },
            h('div', { className: 'cv-section-head' },
              h('h3', null, '手机扫码配对')),
            h('div', { className: 'cv-pair' },
              h('div', { className: 'cv-qr-wrap' },
                status && status.pairing && status.pairing.qrVersion
                  ? h('img', { className: 'cv-qr', src: API + '/qr.png?v=' + status.pairing.qrVersion, alt: '声伴配对二维码' })
                  : h('div', { className: 'cv-qr-empty' }, status ? '未生成二维码' : '读取中…')),
              h('div', { className: 'cv-pair-info' },
                h('div', { className: 'cv-pair-caption' }, '配对链接'),
                status && status.pairing && status.pairing.url
                  ? h('div', { className: 'cv-link' }, status.pairing.url)
                  : h('div', { className: 'cv-muted' }, '未配对'),
                h('div', { className: 'cv-btn-row' },
                  h('button', { type: 'button', className: 'cv-btn cv-btn-primary', disabled: !!busy || !(status && status.pairing && status.pairing.url), onClick: onCopyLink }, '复制配对链接'),
                  h('button', { type: 'button', className: 'cv-btn', disabled: !!busy, onClick: onRegenerate }, busy === 'pair' ? '生成中…' : '重新生成二维码')),
                h('div', { className: 'cv-note cv-warn' }, '配对链接含 token，请勿外传。')))),

          h('section', { className: 'cv-card' },
            h('div', { className: 'cv-section-head' },
              h('h3', null, '云端接口')),
            h(ProviderBlock, {
              title: 'LLM',
              ready: !!(man && man.llm && man.llm.ready), hasKey: !!(man && man.llm && man.llm.hasKey),
              tagText: (man && man.llm && man.llm.ready) ? '已就绪' : '待填',
            },
              h(Field, { label: 'Base URL', wide: true, value: form.llm.baseUrl, onChange: setField('llm', 'baseUrl'), placeholder: 'https://api.siliconflow.cn/v1', mono: true, disabled: disabled }),
              h(Field, { label: 'API Key', wide: true, type: 'password', value: form.llm.apiKey, onChange: setField('llm', 'apiKey'), placeholder: man && man.llm && man.llm.hasKey ? '已保存，留空不改' : '填 API Key', mono: true, disabled: disabled }),
              h(ModelSelect, { label: '模型', value: form.llm.model, onChange: setField('llm', 'model'), options: models.llm, meta: modelFetch.llm, onFetch: () => fetchModels('llm'), disabled: disabled, canFetch: canFetch('llm') })),
            h(ProviderBlock, {
              title: 'ASR',
              ready: !!(man && man.asr && man.asr.ready), hasKey: !!(man && man.asr && man.asr.hasKey),
              tagText: (man && man.asr && man.asr.ready) ? '已就绪' : '待填',
            },
              h(Field, { label: 'Base URL', wide: true, value: form.asr.baseUrl, onChange: setField('asr', 'baseUrl'), placeholder: 'https://api.siliconflow.cn/v1', mono: true, disabled: disabled }),
              h(Field, { label: 'API Key', wide: true, type: 'password', value: form.asr.apiKey, onChange: setField('asr', 'apiKey'), placeholder: man && man.asr && man.asr.hasKey ? '已保存，留空不改' : '填 API Key', mono: true, disabled: disabled }),
              h(ModelSelect, { label: '模型', value: form.asr.model, onChange: setField('asr', 'model'), options: models.asr, meta: modelFetch.asr, onFetch: () => fetchModels('asr'), disabled: disabled, canFetch: canFetch('asr') })),
            h(ProviderBlock, {
              title: 'TTS',
              ready: !!(man && man.tts && man.tts.ready), hasKey: !!(man && man.tts && man.tts.hasKey),
              tagText: (man && man.tts && man.tts.ready) ? '已就绪' : '待填',
            },
              h(Field, { label: 'Base URL', wide: true, value: form.tts.baseUrl, onChange: setField('tts', 'baseUrl'), placeholder: 'https://api.siliconflow.cn/v1', mono: true, disabled: disabled }),
              h(ModelSelect, { label: '模型', value: form.tts.model, onChange: setField('tts', 'model'), options: models.tts, meta: modelFetch.tts, onFetch: () => fetchModels('tts'), disabled: disabled, canFetch: canFetch('tts') }),
              h(Field, { label: '音色 voice', wide: true, value: form.tts.voice, onChange: setField('tts', 'voice'), placeholder: '例如 FunAudioLLM/CosyVoice2-0.5B:alex', mono: true, disabled: disabled }),
              h('label', { className: 'cv-field' },
                h('span', { className: 'cv-field-label' }, '音频格式'),
                h('select', { className: 'cv-input', value: form.tts.format || 'mp3', disabled: disabled, onChange: (e) => setField('tts', 'format')(e.target.value) },
                  ['mp3', 'wav', 'opus', 'pcm', 'flac', 'aac'].map((f) => h('option', { key: f, value: f }, f)))),
              h(Field, { label: '语速（0.25–4）', type: 'number', inputMode: 'decimal', min: 0.25, max: 4, step: 0.05, value: form.tts.speed, onChange: setField('tts', 'speed'), placeholder: '1.0', mono: true, disabled: disabled }),
              h(Field, { label: 'API Key', wide: true, type: 'password', value: form.tts.apiKey, onChange: setField('tts', 'apiKey'), placeholder: man && man.tts && man.tts.hasKey ? '已保存，留空不改' : '填 API Key', mono: true, disabled: disabled }),
              h('div', { className: 'cv-clone' },
                h('div', { className: 'cv-clone-title' }, '克隆音色'),
                h('div', { className: 'cv-clone-row' },
                  h('label', { className: 'cv-field' },
                    h('span', { className: 'cv-field-label' }, '参考音频'),
                    h('input', { className: 'cv-input cv-file', type: 'file', accept: '.mp3,.wav,.m4a,.flac,.ogg,.opus,.webm,audio/*', disabled: !!disabled || cloneBusy, onChange: (e) => setCloneFile((e.target.files && e.target.files[0]) ? e.target.files[0] : null) })),
                  h('label', { className: 'cv-field' },
                    h('span', { className: 'cv-field-label' }, '音色名'),
                    h('input', { className: 'cv-input', value: cloneName, placeholder: '英文/数字/_/-，如 my_voice', maxLength: 64, spellCheck: false, autoComplete: 'off', disabled: !!disabled || cloneBusy, onChange: (e) => setCloneName(e.target.value) }))),
                h('label', { className: 'cv-field' },
                  h('span', { className: 'cv-field-label' }, '文字稿'),
                  h('input', { className: 'cv-input', value: cloneText, placeholder: '与录音逐字对应的文字稿', spellCheck: false, autoComplete: 'off', disabled: !!disabled || cloneBusy, onChange: (e) => setCloneText(e.target.value) })),
                h('div', { className: 'cv-clone-row' },
                  h('button', { type: 'button', className: 'cv-btn cv-btn-small', disabled: !!disabled || cloneBusy || !cloneFile || !cloneName.trim() || !cloneText.trim() || !(man && man.tts && man.tts.hasKey && man.tts.baseUrl && man.tts.model), title: '上传参考音频并保存为当前音色', onClick: uploadVoiceClone }, cloneBusy ? '上传克隆中…' : '上传并克隆'),
                  cloneMsg ? h('span', { className: 'cv-model-msg' + (cloneMsg.tone === 'err' ? ' err' : cloneMsg.tone === 'ok' ? ' ok' : '') }, cloneMsg.text) : h('span', { className: 'cv-model-msg' }, '未上传')))),
            h('div', { className: 'cv-btn-row' },
              h('button', { type: 'button', className: 'cv-btn cv-btn-primary', disabled: disabled, onClick: onSaveConfig }, saving ? '保存中…' : '保存接口配置'),
              h('button', { type: 'button', className: 'cv-btn', disabled: !!busy || saving, onClick: loadConfig }, '重新读取')),
            cfgMsg ? h('div', { className: 'cv-msg ' + (cfgMsg.tone || '') }, cfgMsg.text) : null)))
    }

    function apply(ctx) {
      try {
        const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : null)
        if (!slots) return
        slots.inject('settings.section', function () {
          return slots.register(
            { name: 'settings.section', id: 'columbina-voice', order: 50, label: '声伴' },
            function () { return h(Guard, null, h(Panel)) },
          )
        })
      } catch (e) {
        try { console.warn('[dsh-voice-panel] 设置页注册失败', e) } catch {}
      }
    }

    return { inject: ['slots'], apply: apply }
  },
})
