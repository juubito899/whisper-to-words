// Whisper to Words — Midnight note.
// Speak → transcribe (any language) → tidy up with Claude → copy / read aloud / WhatsApp / email.
// No server: keys live only in this browser's localStorage.

const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  anthropicKey: '', elevenKey: '', googleKey: '',
  ttsEngine: 'google',          // google | eleven | phone
  googleVoice: 'en-IN-Chirp3-HD-Zephyr', // bright, friendly female
  model: 'claude-haiku-5-5',
  voiceId: 'cgSgspJ2msm6clMCkdW9', // Jessica: female, bright, warm
  sttEngine: 'google',          // google | scribe | phone
  googleLang: 'mr-IN',          // main spoken language for Google listening
  lang: 'en-AU',
  emailTo: '',
  llmOn: true,
  voiceOn: true,
  autoStart: true,     // start listening as soon as the app opens
  silenceSecs: '5',    // stop by itself after this many seconds of quiet ('0' = never)
};

// ---------- settings (v2 store; carries keys over from v1) ----------
function loadSettings() {
  try {
    const v2 = localStorage.getItem('w2w2');
    if (v2) return { ...DEFAULTS, ...JSON.parse(v2) };
    const v1 = JSON.parse(localStorage.getItem('w2w') || '{}');
    return { ...DEFAULTS, anthropicKey: v1.anthropicKey || '', elevenKey: v1.elevenKey || '', emailTo: v1.emailTo || '' };
  } catch { return { ...DEFAULTS }; }
}
let S = loadSettings();
// The old default was a male voice (George); move anyone still on it to the new female default.
if (S.voiceId === 'JBFqnCBsd6RMkjVDRZzb') S.voiceId = DEFAULTS.voiceId;
const save = () => { try { localStorage.setItem('w2w2', JSON.stringify(S)); } catch {} };

const TEXT_FIELDS = ['silenceSecs', 'anthropicKey', 'elevenKey', 'googleKey', 'ttsEngine', 'googleVoice', 'sttEngine', 'googleLang', 'lang', 'voiceId', 'model', 'emailTo'];
const BOOL_FIELDS = ['llmOn', 'voiceOn', 'autoStart'];
function fillForm() {
  TEXT_FIELDS.forEach((f) => { $(f).value = S[f] || ''; });
  BOOL_FIELDS.forEach((f) => { $(f).checked = !!S[f]; });
}
function readForm() {
  TEXT_FIELDS.forEach((f) => { S[f] = $(f).value.trim(); });
  BOOL_FIELDS.forEach((f) => { S[f] = $(f).checked; });
  if (!S.model) S.model = DEFAULTS.model;
  if (!S.voiceId) S.voiceId = DEFAULTS.voiceId;
  save();
}
// One-time switch of existing installs from ElevenLabs listening to Google listening.
if (!S.sttToGoogle) { S.sttEngine = 'google'; S.sttToGoogle = true; save(); }
// One-time switch on of hands-free mode (auto start, auto stop, auto read aloud) for existing installs.
if (!S.handsFree) { S.voiceOn = true; S.autoStart = true; S.silenceSecs = '5'; S.handsFree = true; save(); }
// Which listening engine to use: the chosen one if its key is there, else the next that works.
function sttMode() {
  const has = { google: !!S.googleKey, scribe: !!S.elevenKey, phone: true };
  return [S.sttEngine, 'google', 'scribe', 'phone'].find((e) => has[e]);
}

// ---------- API problems: plain-language diagnosis + warning banner ----------
class ApiError extends Error {
  constructor(service, kind, title, detail, status) { super(title + '. ' + detail); Object.assign(this, { service, kind, title, detail, status }); }
}
const HOME = { Anthropic: 'console.anthropic.com', ElevenLabs: 'elevenlabs.io', Google: 'console.cloud.google.com', 'Google listening': 'console.cloud.google.com' };
async function apiError(service, res) {
  let body = ''; try { body = await res.text(); } catch {}
  const b = body.toLowerCase(), st = res.status, home = HOME[service];
  const e = (kind, title, detail) => new ApiError(service, kind, title, detail, st);
  if (st >= 500 || st === 529) return e('outage', `${service} is down or overloaded`, 'This is on their side, not yours. Try again in a few minutes.');
  if (service === 'Anthropic') {
    if (/credit balance|insufficient|billing/.test(b)) return e('credits', 'Anthropic credits have run out', `Top up at ${home} → Billing. Messages can't be turned into English until then.`);
    if (st === 401) return e('key', 'Anthropic key is invalid or expired', `Make a new key at ${home} → API keys and paste it into Settings.`);
    if (st === 403) return e('key', 'Anthropic key is not allowed to do this', `Check the key's workspace and permissions at ${home}.`);
    if (st === 404 && /model/.test(b)) return e('setting', 'Tidy-up model name not recognised', 'Open Settings → More and set the model back to claude-haiku-5-5.');
    if (st === 429 && /spend|monthly|usage limit/.test(b)) return e('credits', 'Anthropic monthly spend limit reached', `Raise the limit at ${home} → Limits, or wait for next month.`);
    if (st === 429) return e('busy', 'Anthropic: too many requests', 'Wait a minute and try again.');
  }
  if (service === 'ElevenLabs') {
    if (st === 402 || /quota|credit|exceeds your|character limit|insufficient/.test(b)) return e('credits', 'ElevenLabs credits have run out', `This key or account has used its credits. Top up or raise the key's credit limit at ${home} → API keys.`);
    if (/missing_permission|permission/.test(b)) return e('key', 'ElevenLabs key is missing a permission', `At ${home} → API keys, give this key Speech to Text access (and Text to Speech if it reads aloud).`);
    if (st === 401 || /invalid_api_key|invalid api key/.test(b)) return e('key', 'ElevenLabs key is invalid or was deleted', `Make a new key at ${home} → API keys and paste it into Settings.`);
    if (st === 429) return e('busy', 'ElevenLabs: too many requests', 'Wait a minute and try again.');
  }
  if (service.startsWith('Google')) {
    const listen = service === 'Google listening', what = listen ? 'Google listening' : 'Google voice', api = listen ? 'Cloud Speech-to-Text API' : 'Cloud Text-to-Speech API';
    if (/expired/.test(b)) return e('key', 'Google key has expired', `Make a new key at ${home} → Credentials and paste it into Settings (Google key).`);
    if (/api key not valid|api_key_invalid/.test(b)) return e('key', 'Google key is invalid', `Check the key at ${home} → Credentials, or make a new one.`);
    if (/billing/.test(b)) return e('credits', 'Google Cloud billing is off', `The free trial may have ended or the card failed. Fix it at ${home} → Billing.`);
    if (/referer|referrer/.test(b)) return e('key', 'Google key is blocking this website', 'In the key\'s restrictions, allow https://juubito899.github.io/*');
    if (/service_disabled|has not been used|is disabled|api_key_service_blocked|blocked/.test(b)) return e('key', `${api.replace('Cloud ', '')} is not enabled for this key`, `At ${home}, enable "${api}" and allow it in the key's API restrictions.`);
    if (st === 429 || /quota/.test(b)) return e('credits', `${what} quota reached`, `The free or set quota is used up. Check ${home} → Quotas.`);
  }
  const snippet = body.replace(/\s+/g, ' ').slice(0, 140);
  return e('other', `${service} error ${st}`, snippet || 'Unexpected reply. Try again, then use Test keys in Settings.');
}
// fetch that turns "no connection" into a clear message too
async function net(service, url, opts) {
  try { return await fetch(url, opts); }
  catch { throw new ApiError(service, 'offline', 'No connection to ' + service, 'Check the phone has internet (Wi-Fi or mobile data), then try again.', 0); }
}

// Problems are remembered until that service works again, so the warning survives a restart.
let problems = {};
try { problems = JSON.parse(localStorage.getItem('w2wProblems') || '{}'); } catch {}
const saveProblems = () => { try { localStorage.setItem('w2wProblems', JSON.stringify(problems)); } catch {} };
function showAlert() {
  const list = Object.values(problems).filter((p) => !p.dismissed).sort((a, b) => b.at - a.at);
  const box = $('alert');
  if (!list.length) { box.hidden = true; return; }
  const p = list[0];
  $('alertTitle').textContent = p.title;
  $('alertDetail').textContent = p.detail + (list.length > 1 ? ` (+${list.length - 1} more problem${list.length > 2 ? 's' : ''}: see Test keys in Settings)` : '');
  box.dataset.kind = p.kind;
  box.hidden = false;
}
function report(err, extra) {
  if (!(err instanceof ApiError)) return;
  problems[err.service] = { service: err.service, kind: err.kind, title: err.title, detail: err.detail + (extra || ''), at: Date.now() };
  saveProblems(); showAlert();
}
function cleared(service) { if (problems[service]) { delete problems[service]; saveProblems(); showAlert(); } }

// ---------- view state ----------
const app = $('app');
let state = 'idle';      // idle | listening | working | result
let adding = false;      // true when recording more for the current message
let timer = null, t0 = 0;

const H = {
  idle: 'What would you like to say?',
  listening: "I'm listening.",
  adding: 'Go on, I’m listening.',
  working: 'One moment.',
};
function hint(html, err) { $('hint').innerHTML = html; $('hint').classList.toggle('err', !!err); }
function setState(next) {
  state = next;
  app.dataset.state = next;
  const showResult = next === 'result';
  $('talk').hidden = showResult;
  $('result').hidden = !showResult;
  if (next === 'idle') { $('headline').textContent = H.idle; hint('Tap the orb, then speak'); }
  if (next === 'listening') { $('headline').textContent = adding ? H.adding : H.listening; }
  if (next === 'working') { $('headline').textContent = H.working; hint(S.llmOn ? 'Tidying up your words' : 'Writing it down'); }
  $('orbBtn').setAttribute('aria-label', next === 'listening' ? 'Finish recording' : 'Start recording');
}
function startTimer() {
  t0 = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - t0) / 1000);
    const limit = Number(S.silenceSecs) || 0, quiet = (Date.now() - vad.last) / 1000;
    const tail = limit && quiet >= 2 && limit - quiet > 0 ? `finishing in ${Math.ceil(limit - quiet)}…` : 'tap to finish';
    hint(`<span class="t">${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}</span> · ${tail}`);
  };
  tick(); timer = setInterval(tick, 500);
}
function stopTimer() { clearInterval(timer); timer = null; }

// ---------- keep the screen on while recording ----------
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
function releaseAwake() { try { wakeLock && wakeLock.release(); } catch {} wakeLock = null; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (state === 'listening' || state === 'working')) keepAwake();
});

// ---------- start/stop cues: a soft chime, a light ripple and a short buzz ----------
let cueCtx = null;
function chime(up) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    cueCtx = cueCtx || new AC();
    if (cueCtx.state === 'suspended') cueCtx.resume();
    const notes = up ? [659.25, 987.77] : [880, 587.33]; // E5→B5 rising to start, A5→D5 falling to stop
    const t0 = cueCtx.currentTime + 0.02;
    notes.forEach((f, i) => {
      const o = cueCtx.createOscillator(), g = cueCtx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = t0 + i * 0.11;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
      o.connect(g); g.connect(cueCtx.destination);
      o.start(t); o.stop(t + 0.34);
    });
  } catch {}
}
function ping() {
  const w = $('orbBtn');
  w.classList.remove('ping'); void w.offsetWidth; w.classList.add('ping');
  setTimeout(() => w.classList.remove('ping'), 1300);
}
function cueStart() { chime(true); ping(); try { navigator.vibrate && navigator.vibrate(40); } catch {} }
function cueStop() { chime(false); try { navigator.vibrate && navigator.vibrate([30, 60, 30]); } catch {} }

// ---------- silence detection: stop by itself after a few quiet seconds ----------
// Measures loudness 10 times a second against a running noise floor, so it works for whispers too.
const vad = { ctx: null, an: null, buf: null, iv: null, last: 0, heard: false, floor: null, quietUntil: 0 };
function vadStart(stream) {
  vad.last = Date.now(); vad.heard = false; vad.floor = null; vad.an = null;
  vad.quietUntil = Date.now() + 700; // ignore the start chime
  if (stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      vad.ctx = new AC();
      vad.an = vad.ctx.createAnalyser(); vad.an.fftSize = 1024;
      vad.ctx.createMediaStreamSource(stream).connect(vad.an);
      vad.buf = new Float32Array(vad.an.fftSize);
    } catch { vad.an = null; }
  }
  clearInterval(vad.iv);
  vad.iv = setInterval(vadTick, 100);
}
function vadVoice() { if (Date.now() < vad.quietUntil) return; vad.last = Date.now(); vad.heard = true; }
function vadTick() {
  if (state !== 'listening') return;
  if (vad.an && Date.now() > vad.quietUntil) {
    vad.an.getFloatTimeDomainData(vad.buf);
    let sum = 0; for (let i = 0; i < vad.buf.length; i++) sum += vad.buf[i] * vad.buf[i];
    const rms = Math.sqrt(sum / vad.buf.length);
    if (vad.floor === null || rms < vad.floor) vad.floor = rms;
    if (rms > Math.max(vad.floor * 2.5, vad.floor + 0.004)) vadVoice();
    else vad.floor = vad.floor * 0.97 + rms * 0.03; // the floor follows the room slowly
  }
  const limit = Number(S.silenceSecs) || 0;
  if (limit && (Date.now() - vad.last) / 1000 >= limit) finish(true);
}
function vadStop() {
  clearInterval(vad.iv); vad.iv = null;
  try { vad.ctx && vad.ctx.close(); } catch {}
  vad.ctx = null; vad.an = null;
}

// ---------- dictation A: ElevenLabs Scribe (any language, auto-detected) ----------
const rec = { mr: null, chunks: [], stream: null };
async function scribeStart() {
  rec.stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  rec.chunks = [];
  rec.mr = new MediaRecorder(rec.stream, mime ? { mimeType: mime } : undefined);
  rec.mr.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.mr.start(1000);
  vadStart(rec.stream);
}
function scribeStop(transcribe = scribe) {
  return new Promise((resolve, reject) => {
    rec.mr.onstop = async () => {
      rec.stream.getTracks().forEach((t) => t.stop());
      const type = rec.mr.mimeType || 'audio/webm';
      const blob = new Blob(rec.chunks, { type });
      try { resolve(await transcribe(blob, type)); } catch (e) { reject(e); }
    };
    rec.mr.stop();
  });
}

// ---------- dictation B: Google Cloud Speech-to-Text (same Google key as the voice) ----------
// Audio is decoded on the phone to 16 kHz mono PCM (works for Chrome's webm and Safari's mp4),
// then sent in pieces of up to 55 s, because the quick "recognize" call takes at most 60 s.
async function toPcm16k(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let buf;
  try { buf = await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { try { ctx.close(); } catch {} }
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buf.duration * 16000)), 16000);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const f = (await off.startRendering()).getChannelData(0);
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) { const x = Math.max(-1, Math.min(1, f[i])); pcm[i] = x < 0 ? x * 0x8000 : x * 0x7fff; }
  return pcm;
}
function b64(int16) {
  const u8 = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
const G_LANGS = ['mr-IN', 'en-IN', 'hi-IN'];
async function googleRecognize(pcm) {
  const primary = S.googleLang || 'mr-IN';
  const res = await net('Google listening', 'https://speech.googleapis.com/v1p1beta1/speech:recognize?key=' + encodeURIComponent(S.googleKey), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      config: {
        encoding: 'LINEAR16', sampleRateHertz: 16000, audioChannelCount: 1,
        languageCode: primary,
        alternativeLanguageCodes: G_LANGS.filter((l) => l !== primary), // lets Google switch between Marathi, English, Hindi
        enableAutomaticPunctuation: true,
      },
      audio: { content: b64(pcm) },
    }),
  });
  if (!res.ok) throw await apiError('Google listening', res);
  cleared('Google listening');
  const data = await res.json();
  return (data.results || []).map((r) => (r.alternatives && r.alternatives[0] ? r.alternatives[0].transcript : '')).join(' ').trim();
}
async function googleListen(blob) {
  let pcm;
  try { pcm = await toPcm16k(blob); }
  catch { throw new Error("Couldn't read the recording on this phone. Try again, or switch Listening in Settings."); }
  const step = 55 * 16000, parts = [];
  for (let i = 0; i < pcm.length; i += step) parts.push(await googleRecognize(pcm.subarray(i, i + step)));
  return parts.filter(Boolean).join(' ').trim();
}
function scribeCancel() { try { rec.mr.onstop = null; rec.mr.stop(); rec.stream.getTracks().forEach((t) => t.stop()); } catch {} }
async function scribe(blob, type) {
  const fd = new FormData();
  fd.append('model_id', 'scribe_v3');
  // no language_code: Scribe detects the language, so Marathi stays Marathi
  fd.append('tag_audio_events', 'false');
  fd.append('file', blob, type.includes('mp4') ? 'speech.m4a' : 'speech.webm');
  const res = await net('ElevenLabs', 'https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST', headers: { 'xi-api-key': S.elevenKey }, body: fd,
  });
  if (!res.ok) throw await apiError('ElevenLabs', res);
  cleared('ElevenLabs');
  const data = await res.json();
  return (data.text || '').trim();
}

// ---------- dictation B: the phone's own (one language) ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const ph = { r: null, want: false, text: '', session: '', done: null };
function phoneStart() {
  if (!SR) throw new Error("This browser can't do dictation. Add an ElevenLabs key in Settings.");
  ph.text = ''; ph.session = ''; ph.want = true;
  const r = new SR();
  r.lang = S.lang; r.continuous = false; r.interimResults = true;
  r.onresult = (e) => { ph.session = Array.from(e.results).map((x) => x[0].transcript).join(' '); vadVoice(); };
  r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'network') ph.want = false; };
  r.onend = () => {
    if (ph.session.trim()) ph.text = (ph.text + ' ' + ph.session.trim()).trim();
    ph.session = '';
    if (ph.want) { try { r.start(); return; } catch {} }
    if (ph.done) { const d = ph.done; ph.done = null; d(ph.text); }
  };
  ph.r = r; r.start();
  vadStart(null);
}
function phoneStop() {
  return new Promise((resolve) => {
    ph.want = false; ph.done = resolve;
    try { ph.r.stop(); } catch { resolve(ph.text); }
    setTimeout(() => { if (ph.done) { ph.done = null; resolve(ph.text); } }, 2500);
  });
}

// ---------- tidy up with Claude ----------
const PROMPT = `You turn rough dictated speech into a clear, well-structured English message the speaker can send or have read aloud.
The speaker may have a speech difficulty, so the dictation can contain misheard words, repeats, fillers and broken sentences.
The speaker speaks Marathi, English, or a mix of both (sometimes Hindi too).

Language:
- Always write the final message in natural, plain English, even if every word was spoken in Marathi or Hindi.
- Translate the meaning faithfully. Never drop a part because it was not in English.
- Names of people, places, foods and relationship words with no good English equivalent (for example "Aai", "Baba", "Tai", "puja") may stay as they are, written in Latin letters. Never output Devanagari script.

Content:
- Keep the speaker's meaning, voice and first person. Do not add facts, greetings or sign-offs they did not say.
- Fix clearly misheard words from context. Remove fillers and repeats.
- If you are given an existing message plus more dictation, merge them into one message.

Structure (decide fresh for every message, pick whatever reads most clearly):
- One idea: one or two plain sentences, no list.
- Several separate points, items or requests: a short intro line if useful, then "- " bullet points.
- Steps, an order of events or a ranked list: a numbered list ("1. ", "2. ").
- A longer message with distinct parts: short paragraphs separated by a blank line.
- Use plain text only: no bold, no headings, no markdown symbols other than "- " and "1. ".

Output only the message. No preamble, no quotes, no notes about translation.`;

// Used when Tidy up is off: a literal translation only, so the result is still English.
const TRANSLATE_PROMPT = `Translate the user's dictated text into plain English, as literally as possible.
It may be Marathi, Hindi, English or a mix. Keep English parts exactly as they are.
Do not tidy, reorder, summarise or add anything. Never output Devanagari script.
Output only the translation.`;

async function tidy(content, system = PROMPT) {
  if (!S.anthropicKey) throw new Error('Add your Anthropic key in Settings so messages can be turned into English.');
  const res = await net('Anthropic', 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': S.anthropicKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: S.model, max_tokens: 1000, system, messages: [{ role: 'user', content }] }),
  });
  if (!res.ok) throw await apiError('Anthropic', res);
  cleared('Anthropic');
  const data = await res.json();
  return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

// ---------- read aloud ----------
let audio = null;
const DEV = /[ऀ-ॿ]/;
function setSpeaking(on) { $('speakLabel').textContent = on ? 'Stop reading' : 'Read aloud'; }
function stopSpeaking() {
  if (audio) { audio.pause(); audio = null; }
  if (window.speechSynthesis) speechSynthesis.cancel();
  setSpeaking(false);
}
// Phone's built-in voice: prefer a female English voice, a little brighter than default.
const FEMALE = /female|woman|samantha|karen|moira|tessa|veena|zira|aria|jenny|libby|natasha|sonia|hazel|susan|serena|fiona|victoria|allison|ava|-x-(?:sfg|tpc|iol|cxx|ene|end)|#female/i;
function pickVoice() {
  const all = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
  const en = all.filter((v) => /^en[-_]/i.test(v.lang));
  const pref = (l) => en.filter((v) => v.lang.replace('_', '-').toLowerCase() === l.toLowerCase());
  for (const pool of [pref('en-IN'), pref(S.lang.startsWith('en') ? S.lang : 'en-AU'), pref('en-GB'), pref('en-US'), en]) {
    const f = pool.find((v) => FEMALE.test(v.name + ' ' + v.voiceURI));
    if (f) return f;
  }
  return null;
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => {};
function phoneVoice(text) {
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-IN';
  u.pitch = 1.15; u.rate = 1.0; // a touch higher and lighter sounds happier
  u.onend = () => setSpeaking(false);
  u.onerror = (e) => { setSpeaking(false); if (e.error === 'not-allowed') tapToHear(); };
  setSpeaking(true); speechSynthesis.speak(u);
}
function tapToHear() { $('note').textContent = 'Tap "Read aloud" to hear it.'; }
// Lists read better aloud without the "-" markers; each item becomes its own sentence.
const forSpeech = (t) => t.split('\n').map((l) => l.replace(/^\s*[-•*]\s+/, '').trim()).filter(Boolean)
  .map((l) => (/[.!?:,]$/.test(l) ? l : l + '.')).join(' ');
// Google Cloud Text-to-Speech. Tries the chosen voice, then safe fallbacks, remembering what worked.
const GOOGLE_FALLBACKS = ['en-US-Chirp3-HD-Zephyr', 'en-IN-Wavenet-A'];
let googleWorking = null;
async function googleTTS(text, voiceName) {
  const res = await net('Google', 'https://texttospeech.googleapis.com/v1/text:synthesize?key=' + encodeURIComponent(S.googleKey), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: voiceName.split('-').slice(0, 2).join('-'), name: voiceName },
      audioConfig: { audioEncoding: 'MP3' },
    }),
  });
  if (!res.ok) throw await apiError('Google', res);
  cleared('Google');
  const data = await res.json();
  if (!data.audioContent) throw new Error('Google voice returned no audio');
  return 'data:audio/mp3;base64,' + data.audioContent;
}
async function googleSpeak(text) {
  const tries = [googleWorking || S.googleVoice, ...GOOGLE_FALLBACKS].filter((v, i, a) => v && a.indexOf(v) === i);
  let last;
  for (const v of tries) {
    try { const src = await googleTTS(text, v); googleWorking = v; return src; }
    catch (e) { last = e; if (!(e.kind === 'other' && (e.status === 400 || e.status === 404))) break; } // only retry on an unknown voice
  }
  throw last;
}
async function elevenSpeak(text) {
  const res = await net('ElevenLabs', `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(S.voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': S.elevenKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
    // Multilingual v2 honours "style", which gives a warmer, happier read.
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.35, similarity_boost: 0.8, style: 0.5, use_speaker_boost: true },
    }),
  });
  if (!res.ok) throw await apiError('ElevenLabs', res);
  cleared('ElevenLabs');
  return URL.createObjectURL(await res.blob());
}
async function speak(text) {
  stopSpeaking();
  if (!text) return;
  text = forSpeech(text);
  const has = { google: !!S.googleKey, eleven: !!S.elevenKey, phone: true };
  const engine = [S.ttsEngine, 'google', 'eleven', 'phone'].find((e) => has[e]);
  if (engine === 'phone') return phoneVoice(text);
  setSpeaking(true);
  try {
    const src = engine === 'google' ? await googleSpeak(text) : await elevenSpeak(text);
    audio = new Audio(src);
    audio.onended = () => { setSpeaking(false); if (src.startsWith('blob:')) URL.revokeObjectURL(src); audio = null; };
    await audio.play();
  } catch (e) {
    if (e && e.name === 'NotAllowedError') { setSpeaking(false); audio = null; return tapToHear(); } // phone blocked sound without a tap
    report(e, " Reading with the phone's own voice for now."); phoneVoice(text);
  }
}

// ---------- main flow ----------
async function begin() {
  stopSpeaking();
  try {
    if (sttMode() === 'phone') phoneStart(); else await scribeStart();
  } catch (e) {
    const msg = e && e.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it for this site in Chrome settings.' : e.message;
    setState(adding ? 'result' : 'idle');
    if (!adding) hint(msg, true); else $('note').textContent = msg;
    adding = false;
    return;
  }
  keepAwake();
  setState('listening');
  cueStart();
  startTimer();
}

async function finish(auto = false) {
  if (state !== 'listening') return;
  stopTimer();
  cueStop();
  const heardAny = vad.heard;
  vadStop();
  // Stopped by silence and nothing was said at all: don't send empty audio anywhere.
  if (auto && !heardAny) {
    if (sttMode() === 'phone') { ph.want = false; try { ph.r.abort(); } catch {} } else scribeCancel();
    releaseAwake();
    if (adding) { adding = false; setState('result'); $('note').textContent = "Didn't hear anything. Tap Add more to try again."; }
    else { setState('idle'); hint("Didn't hear anything. Tap the orb to try again."); }
    return;
  }
  setState('working');
  try {
    const mode = sttMode();
    const heard = mode === 'google' ? await scribeStop(googleListen) : mode === 'scribe' ? await scribeStop() : await phoneStop();
    if (!heard) {
      releaseAwake();
      if (adding) { adding = false; setState('result'); $('note').textContent = "Didn't catch anything that time."; return; }
      setState('idle'); hint("Didn't catch that. Try again, a little closer.", true); return;
    }
    const prev = adding ? $('text').value.trim() : '';
    let out;
    if (S.llmOn) {
      out = await tidy(prev ? `Existing message:\n${prev}\n\nMore dictation to add:\n${heard}` : heard);
    } else {
      // Tidy up off: show what was heard, but still in English
      const raw = DEV.test(heard) ? await tidy(heard, TRANSLATE_PROMPT) : heard;
      out = prev ? prev + ' ' + raw : raw;
    }
    $('text').value = out;
    $('note').textContent = DEV.test(heard) ? 'Translated into English' : '';
    adding = false;
    setState('result');
    if (S.voiceOn) speak(out);
  } catch (e) {
    const short = e instanceof ApiError ? e.title + '. See the warning above.' : e.message;
    report(e);
    if (adding) { adding = false; setState('result'); $('note').textContent = short; }
    else { setState('idle'); hint(short, true); }
  } finally {
    releaseAwake();
  }
}

$('orbBtn').onclick = () => {
  if (state === 'idle') begin();
  else if (state === 'listening') finish(false);
};
$('addBtn').onclick = () => { adding = true; setState('listening'); begin(); };
$('clearBtn').onclick = () => { stopSpeaking(); $('text').value = ''; $('note').textContent = ''; adding = false; setState('idle'); autoListen(); };

// ---------- hands-free: start listening as soon as the app opens ----------
const hasKeys = () => !!(S.googleKey || S.elevenKey);
function autoListen() {
  if (!S.autoStart || state !== 'idle' || !hasKeys() || $('settings').open) return;
  begin();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') autoListen(); // reopening the app from the home screen
});

// ---------- actions ----------
const msg = () => $('text').value.trim();
$('waBtn').onclick = () => { if (msg()) location.href = 'https://wa.me/?text=' + encodeURIComponent(msg()); };
$('emailBtn').onclick = () => {
  if (!msg()) return;
  const subject = msg().split('\n')[0].split(/\s+/).slice(0, 8).join(' ');
  location.href = `mailto:${encodeURIComponent(S.emailTo || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(msg())}`;
};
$('speakBtn').onclick = () => (audio || (window.speechSynthesis && speechSynthesis.speaking) ? stopSpeaking() : speak(msg()));
$('copyBtn').onclick = async () => {
  if (!msg()) return;
  try { await navigator.clipboard.writeText(msg()); } catch { $('text').select(); document.execCommand('copy'); }
  $('copyLabel').textContent = 'Copied';
  setTimeout(() => { $('copyLabel').textContent = 'Copy'; }, 1500);
};

// ---------- settings ----------
$('settingsBtn').onclick = () => { fillForm(); $('testResult').textContent = ''; $('settings').showModal(); };
$('saveBtn').onclick = () => readForm();
$('testBtn').onclick = async () => {
  readForm();
  const box = $('testResult');
  box.textContent = 'Checking…';
  const lines = [];
  const check = async (name, has, fn) => {
    if (!has) { lines.push(`– ${name}: no key added`); return; }
    try { const note = await fn(); lines.push(`✓ ${name}: working${note ? ' ' + note : ''}`); }
    catch (e) { report(e); lines.push(`✗ ${name}: ${e instanceof ApiError ? e.title + '. ' + e.detail : e.message}`); }
  };
  await check('Anthropic (English tidy-up)', S.anthropicKey, async () => { await tidy('um so I I wanted to say hello'); });
  await check('ElevenLabs (backup listening)', S.elevenKey, async () => {
    // 1 s of silence as a WAV: checks the key can use Speech to Text and has credit
    const n = 16000, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    await scribe(new Blob([buf], { type: 'audio/wav' }), 'audio/wav');
  });
  await check('Google (listening)', S.googleKey, async () => { await googleRecognize(new Int16Array(16000)); });
  await check('Google (read aloud)', S.googleKey, async () => {
    await googleSpeak('Hi');
    return googleWorking !== S.googleVoice ? `(using ${googleWorking})` : '';
  });
  box.textContent = lines.join('\n');
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};

// ---------- last updated (time of the last push to GitHub) ----------
// BUILD = when this version was pushed (stamped at each push). The label shows the version that is
// actually running; if GitHub has something newer, it turns into a tap-to-update link.
const BUILD = '2026-12-07T01:36:51Z';
const fmtTime = (iso) => new Date(iso).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
$('updated').textContent = 'Updated ' + fmtTime(BUILD);
async function hardUpdate() {
  $('updated').textContent = 'Updating…';
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.update()));
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {}
  location.reload();
}
fetch('https://api.github.com/repos/juubito899/whisper-to-words', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => {
    if (!j || !j.pushed_at) return;
    if (Date.parse(j.pushed_at) - Date.parse(BUILD) > 3 * 60 * 1000) {
      const u = $('updated');
      u.textContent = 'New version ready · tap to update';
      u.classList.add('stale');
      u.onclick = hardUpdate;
    }
  })
  .catch(() => {});

$('alertSettings').onclick = () => $('settingsBtn').click();
$('alertClose').onclick = () => { Object.values(problems).forEach((p) => { p.dismissed = true; }); saveProblems(); showAlert(); };

// first run
showAlert();
setState('idle');
if (!hasKeys() && !S.anthropicKey) hint('First time? Tap the settings icon, top right, to add your keys.');
else autoListen();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); }); })
    .catch(() => {});
  // When a new version takes over, reload once so its code runs (but never mid-recording).
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    if (state === 'idle' || state === 'result') { reloaded = true; location.reload(); }
    else { const u = $('updated'); u.textContent = 'New version ready · tap to update'; u.classList.add('stale'); u.onclick = hardUpdate; }
  });
}
