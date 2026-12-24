// 哥伦比娅 · 远程语音连线前端（PWA，原生 ES 模块）
const $ = (id) => document.getElementById(id);

const qs = new URLSearchParams(location.search);
const hp = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
const hashToken = hp.get('t') || hp.get('token') || '';
const queryToken = qs.get('t') || qs.get('token') || '';
let token = hashToken || queryToken || localStorage.getItem('columbina_token') || '';
if (hashToken || queryToken) {
  localStorage.setItem('columbina_token', token);
  try { history.replaceState(null, '', location.pathname); } catch {}
}

const MAX_AUDIO_TURNS = 16;
const MAX_DOM_MESSAGES = 120;

const CLIENT_ID = (() => {
  try {
    let id = localStorage.getItem('columbina_client_id');
    if (!id) { id = 'c-' + Math.random().toString(36).slice(2, 10); localStorage.setItem('columbina_client_id', id); }
    return id;
  } catch { return 'c-anon'; }
})();

const S = {
  ws: null,
  authed: false,
  wantOnline: true,
  authDead: false,
  reconnectDelay: 1000,
  reconnectTimer: null,
  pingTimer: null,
  serverState: 'idle',
  serverConfig: null,
  historyLoaded: false,
  mode: 'info',
  msgEls: new Map(),
  audioSegments: new Map(),
  queue: [],
  playing: false,
  currentAudio: null,
  currentAudioUrl: '',
  callActive: false,
  callStarting: false,
  callAccepted: false,
  callStartedAt: 0,
  callTimerHandle: null,
  muted: false,
  capture: null,
  pttActive: false,
  pttReady: false,
  wakeLock: null,
  liveText: '',
  toastTimer: null,
  suppressAudio: false,
};

function makeId() {
  try { return crypto.randomUUID(); } catch { return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
}

function wsSend(obj) {
  if (S.ws && S.ws.readyState === 1) {
    try { S.ws.send(JSON.stringify(obj)); return true; } catch { return false; }
  }
  return false;
}

function toast(msg, kind = '') {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.hidden = false;
  clearTimeout(S.toastTimer);
  S.toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
}

function showNotice(text, isErr = false) {
  const el = $('noticeBar');
  if (!el) return;
  el.textContent = text;
  el.className = 'notice' + (isErr ? ' err' : '');
  el.hidden = false;
}
function hideNotice() {
  const el = $('noticeBar');
  if (el) el.hidden = true;
}

function setBadge(kind, text) {
  const badge = $('connBadge');
  if (!badge) return;
  badge.className = 'badge ' + (kind === 'on' ? 'badge-on' : kind === 'warn' ? 'badge-warn' : kind === 'err' ? 'badge-err' : 'badge-off');
  $('connText').textContent = text;
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(path, { ...opts, headers, cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || body.message || ('HTTP ' + res.status));
  return body;
}

// ── 配置摘要显示 ─────────────────────────────
function applyServerConfig(cfg) {
  S.serverConfig = cfg;
  if (!cfg) return;
  const missing = [];
  if (!cfg.llm?.configured) missing.push('LLM（llm.baseUrl / llm.model）');
  if (!cfg.asr?.configured) missing.push('ASR（asr.baseUrl / asr.model）');
  if (!cfg.tts?.configured) missing.push('TTS（tts.baseUrl / tts.model / tts.voice）');
  const status = $('cfgStatus');
  if (status) {
    if (!missing.length) status.innerHTML = '<span style="color:var(--ok)">LLM · ASR · TTS 已就绪</span>';
    else status.innerHTML = '<span class="miss">待填：' + missing.map((m) => m.split('（')[0]).join(' · ') + '</span>';
  }
  if (missing.length && !S.authDead) {
    showNotice('云端接口还没填完整：' + missing.join('、') + '。在电脑端 F:\\dsh\\voice\\data\\config.json 填地址、模型和密钥，保存后下一轮自动生效。');
  } else if (!S.authDead) {
    hideNotice();
  }
  const input = $('textInput');
  if (input) input.placeholder = '和' + (cfg.name || '哥伦比娅') + '说点什么…';
  document.title = (cfg.name || '哥伦比娅') + ' · 语音连线';
  updateInfoStatus();
}

function updateInfoStatus() {
  const el = $('infoState');
  if (!el) return;
  let t = '信息模式';
  if (!S.authed) t = '未连接';
  else if (S.serverState === 'thinking') t = '在想…';
  else if (S.playing) t = '在说话…';
  el.textContent = t;
}

// ── 消息渲染 ─────────────────────────────────
function removeEmptyHint() {
  const hint = $('messages')?.querySelector('.empty-hint');
  if (hint) hint.remove();
}
function showEmptyHint() {
  const box = $('messages');
  if (!box) return;
  box.innerHTML = '<div class="empty-hint"><div class="big">哥伦比娅在听</div>发文字，或者切到通话拨过来。<br>按住说话可以把语音转成文字，改好再发。</div>';
}

function scrollBottom(force = false) {
  const box = $('messages');
  if (!box) return;
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (force || near) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}

function createMessage(id, role, text = '', meta = {}) {
  removeEmptyHint();
  const box = $('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + role;
  wrap.dataset.id = id || '';
  if (role === 'assistant') wrap.classList.add('streaming');
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;
  wrap.appendChild(bubble);
  const metaEl = document.createElement('div');
  metaEl.className = 'msg-meta';
  metaEl.textContent = role === 'assistant' ? '哥伦比娅' : '你';
  wrap.appendChild(metaEl);
  box.appendChild(wrap);
  const domMsgs = box.querySelectorAll('.msg');
  if (domMsgs.length > MAX_DOM_MESSAGES) {
    const old = domMsgs[0];
    const oldId = old.dataset.id;
    old.remove();
    if (oldId) {
      S.msgEls.delete(oldId);
      S.audioSegments.delete(oldId);
    }
  }
  const rec = { id, role, text, el: wrap, bubble, metaEl, replayBtn: null, errEl: null, streaming: role === 'assistant' && !meta.history };
  if (role === 'assistant' && !meta.history) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'replay-btn';
    btn.textContent = '▶ 重播';
    btn.hidden = true;
    btn.addEventListener('click', () => replayMessage(id));
    metaEl.appendChild(btn);
    rec.replayBtn = btn;
  }
  S.msgEls.set(id, rec);
  scrollBottom(true);
  return rec;
}

function addMessage(role, content, opts = {}) {
  const id = opts.id || makeId();
  if (S.msgEls.has(id)) {
    const rec = S.msgEls.get(id);
    rec.text = content;
    rec.bubble.textContent = content;
    return rec;
  }
  const rec = createMessage(id, role, content || '', opts);
  rec.streaming = false;
  rec.el.classList.remove('streaming');
  if (opts.mode === 'call') rec.el.dataset.mode = 'call';
  return rec;
}

function updateAssistantDelta(id, delta) {
  let rec = S.msgEls.get(id);
  if (!rec) rec = createMessage(id, 'assistant', '');
  if (rec.role !== 'assistant') return;
  rec.text += delta;
  rec.bubble.textContent = rec.text;
  rec.el.classList.add('streaming');
  if (S.serverState !== 'thinking') { S.serverState = 'thinking'; updateCallOrb(); }
  scrollBottom();
}

function finishAssistantMessage(id, fullText) {
  let rec = S.msgEls.get(id);
  if (!rec) rec = createMessage(id, 'assistant', fullText || '', { history: true });
  if (fullText !== undefined && fullText !== null && fullText !== '') {
    rec.text = fullText;
    rec.bubble.textContent = fullText;
  }
  rec.streaming = false;
  rec.el.classList.remove('streaming');
}

function appendErrorLine(id, message) {
  const rec = id ? S.msgEls.get(id) : null;
  if (rec) {
    if (!rec.errEl) {
      rec.errEl = document.createElement('div');
      rec.errEl.className = 'err-line';
      rec.el.appendChild(rec.errEl);
    }
    rec.errEl.textContent = '⚠️ ' + message;
  } else {
    const box = $('messages');
    const div = document.createElement('div');
    div.className = 'err-line';
    div.textContent = '⚠️ ' + message;
    box.appendChild(div);
    scrollBottom(true);
  }
}

async function loadHistory() {
  if (S.historyLoaded) return;
  try {
    const j = await api('/api/history');
    const box = $('messages');
    box.innerHTML = '';
    S.msgEls.clear();
    const list = Array.isArray(j.messages) ? j.messages : [];
    if (!list.length) { showEmptyHint(); S.historyLoaded = true; return; }
    const recent = list.slice(-MAX_DOM_MESSAGES);
    recent.forEach((m, i) => {
      if (m.role !== 'user' && m.role !== 'assistant') return;
      const id = 'h-' + i + '-' + (m.ts || '');
      const rec = createMessage(id, m.role, m.content, { history: true });
      rec.streaming = false;
      rec.el.classList.remove('streaming');
      if (m.mode === 'call') rec.el.dataset.mode = 'call';
    });
    S.historyLoaded = true;
    scrollBottom(true);
  } catch (e) {
    toast('读取历史失败：' + e.message, 'err');
  }
}

// ── 语音播放队列 ─────────────────────────────
function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function enqueueAudio(ev) {
  S.queue.push(ev);
  updateStopAudioBtn();
  if (!S.playing) playNextAudio();
}

function updateStopAudioBtn() {
  const btn = $('stopAudioBtn');
  if (btn) btn.disabled = !(S.playing || S.queue.length);
}

function updateCallOrb(overrideState) {
  const orb = $('orb');
  if (!orb) return;
  const st = overrideState || (!S.callActive ? 'idle' : S.playing ? 'speaking' : S.serverState === 'thinking' ? 'thinking' : S.serverState === 'speaking' ? 'speaking' : 'listening');
  orb.className = 'orb state-' + st;
}

function setCallStateText(text) {
  const el = $('callState');
  if (el) el.textContent = text;
}

function setCallSubtitle(text) {
  const el = $('callSubtitle');
  if (el) el.textContent = text || '';
}

function playNextAudio() {
  if (!S.queue.length) {
    S.playing = false;
    S.currentAudio = null;
    S.currentAudioUrl = '';
    updateStopAudioBtn();
    updateInfoStatus();
    updateCallOrb();
    updateCallStateFromServer();
    return;
  }
  const ev = S.queue.shift();
  let bytes;
  try { bytes = base64ToBytes(ev.data); } catch { return playNextAudio(); }
  const blob = new Blob([bytes], { type: ev.mime || 'audio/mpeg' });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  S.currentAudio = audio;
  S.currentAudioUrl = url;
  S.playing = true;
  updateStopAudioBtn();
  updateInfoStatus();
  if (S.callActive) {
    updateCallOrb('speaking');
    setCallStateText('正在说…');
    setCallSubtitle(ev.text || '');
  }
  const cleanup = () => {
    try { audio.onended = null; audio.onerror = null; } catch {}
    if (S.currentAudioUrl === url) { S.currentAudioUrl = ''; }
    if (S.currentAudio === audio) S.currentAudio = null;
    try { URL.revokeObjectURL(url); } catch {}
  };
  audio.onended = () => { cleanup(); playNextAudio(); };
  audio.onerror = () => { cleanup(); playNextAudio(); };
  audio.play().catch(() => {
    cleanup();
    // 浏览器拦截自动播放：把这句放回队头，等下一次触摸时继续
    S.queue.unshift(ev);
    S.playing = false;
    S.currentAudio = null;
    updateStopAudioBtn();
    updateInfoStatus();
    toast('浏览器拦住了语音播放，点一下屏幕再试');
  });
}

function stopPlayback() {
  S.queue = [];
  if (S.currentAudio) {
    const a = S.currentAudio;
    const u = S.currentAudioUrl;
    S.currentAudio = null;
    S.currentAudioUrl = '';
    try { a.onended = null; a.onerror = null; a.pause(); } catch {}
    try { URL.revokeObjectURL(u); } catch {}
  }
  S.playing = false;
  updateStopAudioBtn();
  updateInfoStatus();
  updateCallOrb();
}

function replayMessage(id) {
  const segs = S.audioSegments.get(id);
  if (!segs || !segs.length) return;
  stopPlayback();
  S.suppressAudio = false;
  for (const seg of segs.slice().sort((a, b) => a.seq - b.seq)) enqueueAudio(seg);
}

// ── 通话 UI ──────────────────────────────────
function updateCallButtons() {
  const on = S.callActive;
  const busy = S.callStarting;
  $('startCallBtn').disabled = on || busy;
  $('startCallBtn').textContent = busy ? '连接中…' : on ? '通话中' : '开始通话';
  $('endCallBtn').disabled = !on;
  $('muteBtn').disabled = !on;
  $('stopSpeakBtn').disabled = !on;
  updateMuteBtn();
}

function updateMuteBtn() {
  const btn = $('muteBtn');
  if (!btn) return;
  btn.textContent = S.muted ? '已静音' : '静音';
  btn.classList.toggle('recording', S.muted);
}

function updateCallStateFromServer() {
  if (!S.callActive) return;
  if (S.playing) {
    updateCallOrb('speaking');
    setCallStateText('正在说…');
  } else if (S.serverState === 'thinking') {
    updateCallOrb('thinking');
    setCallStateText('正在想…');
  } else if (S.serverState === 'listening') {
    updateCallOrb('listening');
    if (!S.callStarting && !$('callSubtitle').textContent) setCallStateText('在听，说话就好');
  }
}

function startCallTimer() {
  if (S.callTimerHandle) clearInterval(S.callTimerHandle);
  const el = $('callTimer');
  if (el) el.hidden = false;
  const tick = () => {
    if (!S.callStartedAt) return;
    const sec = Math.floor((Date.now() - S.callStartedAt) / 1000);
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    if (el) el.textContent = m + ':' + s;
  };
  tick();
  S.callTimerHandle = setInterval(tick, 1000);
}

function stopCallTimer() {
  if (S.callTimerHandle) { clearInterval(S.callTimerHandle); S.callTimerHandle = null; }
  const el = $('callTimer');
  if (el) { el.hidden = true; el.textContent = '00:00'; }
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    S.wakeLock = await navigator.wakeLock.request('screen');
    S.wakeLock.addEventListener?.('release', () => { S.wakeLock = null; });
  } catch {}
}
function releaseWakeLock() {
  try { S.wakeLock?.release(); } catch {}
  S.wakeLock = null;
}

function micErrorMessage(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return '没有麦克风权限，请在浏览器设置里允许麦克风';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return '没找到可用的麦克风';
  if (n === 'NotReadableError') return '麦克风被别的应用占着，或者系统拒绝了访问';
  return String(e?.message || e || '未知错误');
}

// ── 采集麦克风（通话连续流 / 按住说话） ─────
async function startCapture(purpose) {
  if (S.capture) { S.capture.purpose = purpose; return S.capture; }
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('需要 HTTPS 或 localhost 才能使用麦克风');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    video: false,
  });
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { stream.getTracks().forEach((t) => t.stop()); throw new Error('这个浏览器不支持音频采集'); }
  const ctx = new AC();
  try { if (ctx.state === 'suspended') await ctx.resume(); } catch {}
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(2048, 1, 1);
  const cap = { purpose, stream, ctx, source, proc, rsPos: 0 };
  proc.onaudioprocess = (e) => {
    if (S.capture !== cap) return;
    if (cap.purpose === 'call' && S.muted) return;
    if (cap.purpose === 'ptt' && !S.pttReady) return;
    if (!S.ws || S.ws.readyState !== 1 || !S.authed) return;
    const input = e.inputBuffer.getChannelData(0);
    const ratio = (ctx.sampleRate || 48000) / 16000;
    let pos = cap.rsPos;
    const out = [];
    while (pos < input.length) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const a = input[i] || 0;
      const b = input[Math.min(i + 1, input.length - 1)] || a;
      out.push(a + (b - a) * frac);
      pos += ratio;
    }
    cap.rsPos = pos - input.length;
    if (!out.length) return;
    const pcm = new Int16Array(out.length);
    for (let i = 0; i < out.length; i++) {
      let v = out[i];
      if (v > 1) v = 1; else if (v < -1) v = -1;
      pcm[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
    }
    try { S.ws.send(pcm.buffer); } catch {}
  };
  const silent = ctx.createGain();
  silent.gain.value = 0;
  source.connect(proc);
  proc.connect(silent);
  silent.connect(ctx.destination);
  S.capture = cap;
  return cap;
}

function stopCapture() {
  const cap = S.capture;
  S.capture = null;
  if (!cap) return;
  try { cap.proc.onaudioprocess = null; cap.proc.disconnect(); } catch {}
  try { cap.source.disconnect(); } catch {}
  try { cap.stream.getTracks().forEach((t) => t.stop()); } catch {}
  try { cap.ctx.close(); } catch {}
}

function resetPttBtn() {
  const btn = $('pttBtn');
  if (!btn) return;
  btn.classList.remove('recording');
  btn.textContent = '按住说话';
}
function resetCallUI() {
  stopPlayback();
  stopCallTimer();
  releaseWakeLock();
  S.callActive = false;
  S.callStarting = false;
  S.callAccepted = false;
  S.muted = false;
  updateCallButtons();
  updateCallOrb('idle');
  setCallStateText('还没有开始通话');
  setCallSubtitle('');
  $('callTranscript') && ($('callTranscript').textContent = '');
  if ($('micMeter')) $('micMeter').style.width = '0%';
}

async function startCall() {
  if (S.callActive || S.callStarting) return;
  if (!S.authed) { toast('还没连上服务器，稍等一下', 'err'); return; }
  S.callStarting = true;
  updateCallButtons();
  try {
    S.muted = false;
    S.callStartedAt = Date.now();
    S.serverState = 'listening';
    await startCapture('call');
    S.callActive = true;
    if (!wsSend({ type: 'call_start' })) throw new Error('连接断了，正在重连');
    startCallTimer();
    requestWakeLock();
    setCallStateText('在听，说话就好');
    setCallSubtitle('');
    setCallTranscript('');
    updateCallButtons();
    updateCallOrb('listening');
    if (S.serverConfig && !S.serverConfig.asr?.configured) toast('ASR 还没配置：请先在电脑端填 asr 地址和模型', 'err');
    else if (S.serverConfig && !S.serverConfig.tts?.configured) toast('TTS 还没配置：能听但念不出来', 'err');
  } catch (e) {
    S.callStarting = false;
    S.callActive = false;
    stopCapture();
    S.callStartedAt = 0;
    stopCallTimer();
    resetCallUI();
    toast('麦克风打不开：' + micErrorMessage(e), 'err');
  }
}

function endCall(sendStop = true) {
  if (sendStop && S.ws && S.ws.readyState === 1) wsSend({ type: 'call_stop' });
  stopCapture();
  S.callStartedAt = 0;
  resetCallUI();
}

function setCallTranscript(text) {
  const el = $('callTranscript');
  if (el) el.textContent = text ? ('你：' + text) : '';
}

// ── 模式切换 ─────────────────────────────────
function setMode(mode) {
  if (mode === 'info' && S.callActive) endCall(true);
  S.mode = mode;
  document.body.dataset.mode = mode;
  $('panelInfo').hidden = mode !== 'info';
  $('panelCall').hidden = mode !== 'call';
  $('modeInfoBtn').classList.toggle('active', mode === 'info');
  $('modeCallBtn').classList.toggle('active', mode === 'call');
  if (mode === 'call') updateCallOrb();
  else updateInfoStatus();
}

// ── WebSocket ────────────────────────────────
function wsUrl() {
  return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
}

async function connectWs() {
  if (S.authDead) return;
  if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
  if (!token) {
    setBadge('err', '未配对');
    showNotice('缺少配对码：请用扫描二维码得到的链接打开，或回到电脑端运行 npm run pair 重新生成。', true);
    return;
  }
  setBadge('warn', S.ws ? '重连中…' : '连接中…');
  const ws = new WebSocket(wsUrl());
  S.ws = ws;
  let opened = false;
  ws.onopen = () => {
    opened = true;
    ws.send(JSON.stringify({ type: 'hello', token, clientId: CLIENT_ID, mode: S.callActive ? 'call' : 'info' }));
    if (S.pingTimer) clearInterval(S.pingTimer);
    S.pingTimer = setInterval(() => {
      if (S.ws === ws && ws.readyState === 1) wsSend({ type: 'ping', t: Date.now() });
    }, 20000);
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return;
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    handleEvent(m);
  };
  ws.onerror = () => {};
  ws.onclose = () => {
    if (S.ws === ws) { S.ws = null; S.authed = false; }
    S.historyLoaded = false;
    if (S.pingTimer) { clearInterval(S.pingTimer); S.pingTimer = null; }
    if (S.authDead || !S.wantOnline) { updateInfoStatus(); return; }
    if (opened) S.reconnectDelay = 1000;
    setBadge('warn', '重连中…');
    updateInfoStatus();
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  clearTimeout(S.reconnectTimer);
  const delay = S.reconnectDelay;
  S.reconnectDelay = Math.min(15000, Math.round(S.reconnectDelay * 1.6));
  S.reconnectTimer = setTimeout(() => { void connectWs(); }, delay);
}

async function handleEvent(m) {
  switch (m.type) {
    case 'hello_ok': {
      S.authed = true;
      S.reconnectDelay = 1000;
      S.authDead = false;
      setBadge('on', '已连接');
      applyServerConfig(m.config);
      $('sendBtn').disabled = false;
      await loadHistory();
      updateInfoStatus();
      if (S.callActive) {
        // 录音流在重连后可能已停，重新拉起并恢复通话
        try { if (!S.capture) await startCapture('call'); } catch (e) { toast('重连后麦克风打不开：' + micErrorMessage(e), 'err'); }
        S.serverState = 'listening';
        S.callStarting = false;
        wsSend({ type: 'call_start' });
        updateCallButtons();
      } else {
        updateCallButtons();
      }
      break;
    }
    case 'auth_error': {
      S.authDead = true;
      S.wantOnline = false;
      setBadge('err', '配对失败');
      showNotice('配对失败：' + (m.message || '配对码无效') + '。请用电脑端重新生成的二维码链接打开。', true);
      break;
    }
    case 'state': {
      S.serverState = m.state || 'idle';
      updateInfoStatus();
      if (S.callActive) {
        updateCallOrb();
        if (m.state === 'thinking') { setCallStateText('正在想…'); }
        else if (m.state === 'listening' && !S.playing) {
          updateCallOrb('listening');
          if (!S.callStarting) setCallStateText('在听，说话就好');
        }
      }
      break;
    }
    case 'user_message': {
      S.suppressAudio = false;
      addMessage('user', m.text, { id: m.id || makeId(), mode: m.mode });
      S.liveText = '';
      if (m.mode === 'call') setCallSubtitle('');
      break;
    }
    case 'asr_final': {
      if (m.empty) {
        setCallStateText('没听清，再说一次');
        updateCallOrb('listening');
      } else {
        setCallTranscript(m.text);
      }
      break;
    }
    case 'assistant_delta': {
      updateAssistantDelta(m.id, m.delta || '');
      if (S.callActive) {
        S.liveText += m.delta || '';
        if (!S.playing) {
          setCallSubtitle(S.liveText);
          updateCallOrb('thinking');
          setCallStateText('正在想…');
        }
      }
      break;
    }
    case 'assistant_done': {
      finishAssistantMessage(m.id, m.text || '');
      if (S.callActive && m.text) { S.liveText = m.text; if (!S.playing) setCallSubtitle(m.text); }
      break;
    }
    case 'audio': {
      if (S.suppressAudio) break;
      const seg = { id: m.id, seq: m.seq || 0, text: m.text || '', mime: m.mime || 'audio/mpeg', data: m.data };
      if (!S.audioSegments.has(m.id)) S.audioSegments.set(m.id, []);
      S.audioSegments.get(m.id).push(seg);
      if (S.audioSegments.size > MAX_AUDIO_TURNS) {
        const oldest = S.audioSegments.keys().next().value;
        if (oldest !== m.id) {
          S.audioSegments.delete(oldest);
          const oldRec = S.msgEls.get(oldest);
          if (oldRec?.replayBtn) oldRec.replayBtn.hidden = true;
        }
      }
      const rec = S.msgEls.get(m.id);
      if (rec?.replayBtn) rec.replayBtn.hidden = false;
      enqueueAudio(seg);
      break;
    }
    case 'tts_error': {
      toast('语音合成失败：' + (m.message || '未知错误'), 'err');
      appendErrorLine(m.id, '语音合成失败：' + (m.message || ''));
      break;
    }
    case 'reply_end': {
      S.suppressAudio = false;
      S.liveText = '';
      if (S.callActive) { updateCallOrb(); updateCallStateFromServer(); }
      updateInfoStatus();
      break;
    }
    case 'interrupted': {
      S.suppressAudio = false;
      stopPlayback();
      S.liveText = '';
      if (S.callActive) {
        updateCallOrb('listening');
        setCallStateText(m.reason === 'barge-in' ? '在听你说…' : '在听，说话就好');
        setCallSubtitle('');
      }
      break;
    }
    case 'call_started': {
      if (!S.callActive) break;
      S.callStarting = false;
      S.callAccepted = true;
      if (!S.callStartedAt) S.callStartedAt = Date.now();
      if (!S.callTimerHandle) startCallTimer();
      if (S.serverConfig) applyServerConfig(m.config || S.serverConfig);
      updateCallButtons();
      updateCallOrb('listening');
      setCallStateText('在听，说话就好');
      break;
    }
    case 'call_stopped': {
      stopCapture();
      S.callStartedAt = 0;
      resetCallUI();
      break;
    }
    case 'vad': {
      if (!S.callActive) break;
      if (m.event === 'speech_start') {
        // 用户的嘴已经开始动：停掉还没播完的语音
        if (S.playing || S.queue.length) stopPlayback();
        updateCallOrb('listening');
        setCallStateText('在听你说…');
      } else if (m.event === 'speech_end') {
        updateCallOrb('thinking');
        setCallStateText('正在想…');
      }
      break;
    }
    case 'mic_level': {
      const bar = $('micMeter');
      if (bar) bar.style.width = Math.min(100, Math.max(2, Math.round((m.level || 0) * 100))) + '%';
      break;
    }
    case 'notice': {
      toast(m.message || '', m.scope === 'call' ? 'err' : '');
      break;
    }
    case 'error': {
      const msg = m.message || '出错了';
      toast('⚠️ ' + msg, 'err');
      if (m.scope === 'call') {
        if (S.callActive) { updateCallOrb('error'); setCallStateText('出了点问题'); if (!S.playing) setCallSubtitle(msg); }
        appendErrorLine(null, msg);
      } else {
        appendErrorLine(null, msg);
      }
      break;
    }
    case 'history_reset': {
      $('messages').innerHTML = '';
      S.msgEls.clear();
      S.audioSegments.clear();
      stopPlayback();
      showEmptyHint();
      toast('对话已清空', 'ok');
      break;
    }
    case 'ptt_text': {
      resetPttBtn();
      if (m.error) { toast('听写失败：' + m.error, 'err'); break; }
      if (m.text) {
        const input = $('textInput');
        input.value = m.text;
        input.focus();
        toast('听写好了，改一改再发', 'ok');
      } else {
        toast('没听清，再说一次');
      }
      break;
    }
    case 'status': {
      if (m.config) applyServerConfig(m.config);
      break;
    }
    default:
      break;
  }
}

// ── 信息模式操作 ─────────────────────────────
function submitChat() {
  const input = $('textInput');
  const text = (input.value || '').trim();
  if (!text) return;
  if (!S.authed) { toast('还没连上服务器，稍等一下', 'err'); return; }
  if (S.callActive) { toast('正在通话中，切到信息模式再发文字', 'err'); return; }
  stopPlayback();
  S.suppressAudio = false;
  if (!wsSend({ type: 'chat', id: makeId(), text, speak: $('speakToggle').checked })) {
    toast('发送失败，连接断了', 'err');
    return;
  }
  input.value = '';
  input.focus();
}

async function pttStart(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  if (S.pttActive) return;
  if (!S.authed) { toast('还没连上服务器，稍等一下', 'err'); return; }
  if (S.callActive) { toast('正在通话中，不用按住说话', 'err'); return; }
  const btn = $('pttBtn');
  S.pttActive = true;
  S.pttReady = false;
  btn.classList.add('recording');
  btn.textContent = '松开识别…';
  try { btn.setPointerCapture?.(e.pointerId); } catch {}
  try {
    await startCapture('ptt');
    if (!S.pttActive) { stopCapture(); return; }
    wsSend({ type: 'ptt_start' });
    S.pttReady = true;
  } catch (err) {
    S.pttActive = false;
    S.pttReady = false;
    resetPttBtn();
    stopCapture();
    toast('麦克风打不开：' + micErrorMessage(err), 'err');
  }
}

function pttEnd(e) {
  if (!S.pttActive) return;
  if (e) e.preventDefault();
  S.pttActive = false;
  S.pttReady = false;
  resetPttBtn();
  wsSend({ type: 'ptt_end' });
  stopCapture();
  $('pttBtn').textContent = '识别中…';
  setTimeout(() => { if (!S.pttActive) resetPttBtn(); }, 5000);
}

async function clearConversation() {
  if (!confirm('清空这段对话？')) return;
  try {
    await api('/api/reset', { method: 'POST' });
  } catch (e) {
    toast('清空失败：' + e.message, 'err');
  }
}

function bindUI() {
  $('modeInfoBtn').addEventListener('click', () => setMode('info'));
  $('modeCallBtn').addEventListener('click', () => setMode('call'));
  $('clearBtn').addEventListener('click', clearConversation);
  $('chatForm').addEventListener('submit', (e) => { e.preventDefault(); submitChat(); });
  $('stopAudioBtn').addEventListener('click', () => {
    stopPlayback();
    S.suppressAudio = true;
    wsSend({ type: 'interrupt' });
    if (S.callActive) setCallSubtitle('');
  });
  $('speakToggle').addEventListener('change', () => { S.speakInfo = $('speakToggle').checked; });

  const ptt = $('pttBtn');
  ptt.addEventListener('pointerdown', pttStart);
  ptt.addEventListener('pointerup', pttEnd);
  ptt.addEventListener('pointercancel', pttEnd);
  ptt.addEventListener('lostpointercapture', (e) => { if (S.pttActive) pttEnd(e); });
  ptt.addEventListener('contextmenu', (e) => e.preventDefault());

  $('startCallBtn').addEventListener('click', startCall);
  $('endCallBtn').addEventListener('click', () => endCall(true));
  $('muteBtn').addEventListener('click', () => {
    if (!S.callActive) return;
    S.muted = !S.muted;
    if (S.capture?.stream) {
      for (const t of S.capture.stream.getAudioTracks()) t.enabled = !S.muted;
    }
    updateMuteBtn();
  });
  $('stopSpeakBtn').addEventListener('click', () => {
    stopPlayback();
    S.suppressAudio = true;
    wsSend({ type: 'interrupt' });
    if (S.callActive) { setCallStateText('在听，说话就好'); setCallSubtitle(''); updateCallOrb('listening'); }
  });

  document.addEventListener('pointerdown', () => {
    if (S.queue.length && !S.playing) playNextAudio();
  }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.callActive) void requestWakeLock();
  });
  window.addEventListener('online', () => { if (!S.authed) scheduleReconnect(); });
  window.addEventListener('beforeunload', () => {
    if (S.callActive) { try { wsSend({ type: 'call_stop' }); } catch {} }
  });
}

async function init() {
  bindUI();
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
  }
  if (!token) {
    setBadge('err', '未配对');
    showNotice('缺少配对码：请用扫描二维码得到的链接打开，或回到电脑端运行 npm run pair 重新生成。', true);
    $('sendBtn').disabled = true;
    $('startCallBtn').disabled = true;
    return;
  }
  showEmptyHint();
  setMode('info');
  try {
    const h = await fetch('/api/health', { cache: 'no-store' });
    if (!h.ok) throw new Error('HTTP ' + h.status);
  } catch (e) {
    setBadge('err', '服务不在线');
    showNotice('连不上语音服务，请确认电脑端服务已启动。', true);
    return;
  }
  void connectWs();
}

init();
