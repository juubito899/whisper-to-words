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
  sttEngine: 'scribe',
  lang: 'en-AU',
  emailTo: '',
  llmOn: true,
  voiceOn: false,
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

const TEXT_FIELDS = ['anthropicKey', 'elevenKey', 'googleKey', 'ttsEngine', 'googleVoice', 'sttEngine', 'lang', 'voiceId', 'model', 'emailTo'];
const BOOL_FIELDS = ['llmOn', 'voiceOn'];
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
const useScribe = () => S.sttEngine === 'scribe' && S.elevenKey;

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
    hint(`<span class="t">${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}</span> · tap to finish`);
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
}
function scribeStop() {
  return new Promise((resolve, reject) => {
    rec.mr.onstop = async () => {
      rec.stream.getTracks().forEach((t) => t.stop());
      const type = rec.mr.mimeType || 'audio/webm';
      const blob = new Blob(rec.chunks, { type });
      try { resolve(await scribe(blob, type)); } catch (e) { reject(e); }
    };
    rec.mr.stop();
  });
}
function scribeCancel() { try { rec.mr.onstop = null; rec.mr.stop(); rec.stream.getTracks().forEach((t) => t.stop()); } catch {} }
async function scribe(blob, type) {
  const fd = new FormData();
  fd.append('model_id', 'scribe_v3');
  // no language_code: Scribe detects the language, so Marathi stays Marathi
  fd.append('tag_audio_events', 'false');
  fd.append('file', blob, type.includes('mp4') ? 'speech.m4a' : 'speech.webm');
  const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST', headers: { 'xi-api-key': S.elevenKey }, body: fd,
  });
  if (!res.ok) throw new Error('Listening service error ' + res.status + '. Check the ElevenLabs key in Settings.');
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
  r.onresult = (e) => { ph.session = Array.from(e.results).map((x) => x[0].transcript).join(' '); };
  r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'network') ph.want = false; };
  r.onend = () => {
    if (ph.session.trim()) ph.text = (ph.text + ' ' + ph.session.trim()).trim();
    ph.session = '';
    if (ph.want) { try { r.start(); return; } catch {} }
    if (ph.done) { const d = ph.done; ph.done = null; d(ph.text); }
  };
  ph.r = r; r.start();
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
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': S.anthropicKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: S.model, max_tokens: 1000, system, messages: [{ role: 'user', content }] }),
  });
  if (!res.ok) throw new Error('Tidy-up error ' + res.status + '. Check the Anthropic key in Settings.');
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
  setSpeaking(true); speechSynthesis.speak(u);
}
// Lists read better aloud without the "-" markers; each item becomes its own sentence.
const forSpeech = (t) => t.split('\n').map((l) => l.replace(/^\s*[-•*]\s+/, '').trim()).filter(Boolean)
  .map((l) => (/[.!?:,]$/.test(l) ? l : l + '.')).join(' ');
// Google Cloud Text-to-Speech. Tries the chosen voice, then safe fallbacks, remembering what worked.
const GOOGLE_FALLBACKS = ['en-US-Chirp3-HD-Zephyr', 'en-IN-Wavenet-A'];
let googleWorking = null;
async function googleTTS(text, voiceName) {
  const res = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize?key=' + encodeURIComponent(S.googleKey), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: voiceName.split('-').slice(0, 2).join('-'), name: voiceName },
      audioConfig: { audioEncoding: 'MP3' },
    }),
  });
  if (!res.ok) { const e = new Error('Google voice error ' + res.status); e.status = res.status; throw e; }
  const data = await res.json();
  if (!data.audioContent) throw new Error('Google voice returned no audio');
  return 'data:audio/mp3;base64,' + data.audioContent;
}
async function googleSpeak(text) {
  const tries = [googleWorking || S.googleVoice, ...GOOGLE_FALLBACKS].filter((v, i, a) => v && a.indexOf(v) === i);
  let last;
  for (const v of tries) {
    try { const src = await googleTTS(text, v); googleWorking = v; return src; }
    catch (e) { last = e; if (e.status && e.status !== 400 && e.status !== 404) break; } // only retry on an unknown voice
  }
  throw last;
}
async function elevenSpeak(text) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(S.voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': S.elevenKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
    // Multilingual v2 honours "style", which gives a warmer, happier read.
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.35, similarity_boost: 0.8, style: 0.5, use_speaker_boost: true },
    }),
  });
  if (!res.ok) throw new Error('ElevenLabs voice error ' + res.status);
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
  } catch { phoneVoice(text); }
}

// ---------- main flow ----------
async function begin() {
  stopSpeaking();
  try {
    if (useScribe()) await scribeStart(); else phoneStart();
  } catch (e) {
    const msg = e && e.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it for this site in Chrome settings.' : e.message;
    setState(adding ? 'result' : 'idle');
    if (!adding) hint(msg, true); else $('note').textContent = msg;
    adding = false;
    return;
  }
  keepAwake();
  setState('listening');
  startTimer();
}

async function finish() {
  stopTimer();
  setState('working');
  try {
    const heard = useScribe() ? await scribeStop() : await phoneStop();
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
    if (adding) { adding = false; setState('result'); $('note').textContent = e.message; }
    else { setState('idle'); hint(e.message, true); }
  } finally {
    releaseAwake();
  }
}

$('orbBtn').onclick = () => {
  if (state === 'idle') begin();
  else if (state === 'listening') finish();
};
$('addBtn').onclick = () => { adding = true; setState('listening'); begin(); };
$('clearBtn').onclick = () => { stopSpeaking(); $('text').value = ''; $('note').textContent = ''; adding = false; setState('idle'); };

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
  const out = [];
  if (S.anthropicKey) {
    try { await tidy('um so I I wanted to say hello'); out.push('Anthropic ✓'); } catch (e) { out.push('Anthropic ✗'); }
  } else out.push('Anthropic: no key');
  if (S.elevenKey) {
    try {
      // 1 s of silence as a WAV: checks the key can use Speech to Text
      const n = 16000, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
      const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
      v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      const fd = new FormData();
      fd.append('model_id', 'scribe_v3');
      fd.append('file', new Blob([b], { type: 'audio/wav' }), 'test.wav');
      const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': S.elevenKey }, body: fd });
      out.push(r.ok ? 'ElevenLabs ✓' : 'ElevenLabs ✗ ' + r.status + (r.status === 401 ? ' (key wrong or missing Speech to Text access)' : ''));
    } catch { out.push('ElevenLabs ✗'); }
  } else out.push('ElevenLabs: no key');
  if (S.googleKey) {
    try { await googleSpeak('Hi'); out.push('Google voice ✓' + (googleWorking !== S.googleVoice ? ' (using ' + googleWorking + ')' : '')); }
    catch (e) { out.push('Google voice ✗ ' + (e.status || '') + (e.status === 403 ? ' (enable the Text-to-Speech API, check the key restrictions)' : '')); }
  } else out.push('Google voice: no key');
  $('testResult').textContent = out.join(' · ');
};

// first run
setState('idle');
if (!S.anthropicKey && !S.elevenKey) hint('First time? Tap the settings icon, top right, to add your keys.');

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
