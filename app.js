// Whisper to Words — speak, clean up with an LLM, then copy / speak / send.
// Keys live only in this browser's localStorage. No server.

const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  anthropicKey: '',
  model: 'claude-haiku-5-5',
  elevenKey: '',
  voiceId: 'JBFqnCBsd6RMkjVDRZzb',
  sttEngine: 'phone',
  lang: 'en-AU',
  emailTo: '',
  llmOn: true,
  voiceOn: false,
};

// ---------- settings ----------
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('w2w') || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  try { localStorage.setItem('w2w', JSON.stringify(S)); } catch { /* private mode */ }
}
let S = loadSettings();

const FIELDS = ['anthropicKey', 'model', 'elevenKey', 'voiceId', 'sttEngine', 'lang', 'emailTo'];
function fillSettingsForm() { FIELDS.forEach((f) => { $(f).value = S[f] || ''; }); }
function readSettingsForm() {
  FIELDS.forEach((f) => { S[f] = $(f).value.trim(); });
  if (!S.model) S.model = DEFAULTS.model;
  if (!S.voiceId) S.voiceId = DEFAULTS.voiceId;
  saveSettings();
}

// ---------- UI state ----------
const startBtn = $('startBtn');
let state = 'idle'; // idle | recording | processing

function setStatus(msg) { $('status').textContent = msg; }
function setState(next) {
  state = next;
  startBtn.classList.toggle('recording', next === 'recording');
  startBtn.classList.toggle('busy', next === 'processing');
  startBtn.disabled = next === 'processing';
  $('startLabel').textContent = next === 'recording' ? 'Stop' : next === 'processing' ? 'Working…' : 'Start';
  startBtn.setAttribute('aria-label', next === 'recording' ? 'Stop recording' : 'Start recording');
}

// ---------- dictation: phone (Web Speech API) ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const phone = { rec: null, want: false, text: '', session: '', done: null };

function phoneStart() {
  if (!SR) throw new Error('This browser has no built-in dictation. Use Chrome, or switch Dictation to ElevenLabs Scribe in Settings.');
  phone.text = ''; phone.session = ''; phone.want = true;
  const rec = new SR();
  rec.lang = S.lang;
  // One utterance per session, restarted until Stop. Avoids Android Chrome's
  // duplicated-text bug with continuous mode.
  rec.continuous = false;
  rec.interimResults = true;
  rec.onresult = (e) => {
    phone.session = Array.from(e.results).map((r) => r[0].transcript).join(' ');
    setStatus((phone.text + ' ' + phone.session).trim() || 'Listening…');
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      phone.want = false;
      setStatus('Microphone blocked. Allow mic access for this site in Chrome settings.');
    } else if (e.error === 'network') {
      phone.want = false;
      setStatus('Dictation needs internet. Check the connection.');
    }
    // 'no-speech' and 'aborted' just fall through to onend → restart
  };
  rec.onend = () => {
    if (phone.session.trim()) phone.text = (phone.text + ' ' + phone.session.trim()).trim();
    phone.session = '';
    if (phone.want) {
      try { rec.start(); return; } catch { /* fall through */ }
    }
    if (phone.done) { const d = phone.done; phone.done = null; d(phone.text); }
  };
  phone.rec = rec;
  rec.start();
}
function phoneStop() {
  return new Promise((resolve) => {
    phone.want = false;
    phone.done = resolve;
    try { phone.rec.stop(); } catch { resolve(phone.text); }
    setTimeout(() => { if (phone.done) { phone.done = null; resolve(phone.text); } }, 2500);
  });
}

// ---------- dictation: ElevenLabs Scribe (record, then upload) ----------
const scribe = { rec: null, chunks: [], stream: null };

async function scribeStart() {
  if (!S.elevenKey) throw new Error('Add your ElevenLabs key in Settings to use Scribe.');
  scribe.stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  scribe.chunks = [];
  scribe.rec = new MediaRecorder(scribe.stream, mime ? { mimeType: mime } : undefined);
  scribe.rec.ondataavailable = (e) => { if (e.data.size) scribe.chunks.push(e.data); };
  scribe.rec.start();
  setStatus('Recording… press Stop when done.');
}
function scribeStop() {
  return new Promise((resolve, reject) => {
    scribe.rec.onstop = async () => {
      scribe.stream.getTracks().forEach((t) => t.stop());
      const type = scribe.rec.mimeType || 'audio/webm';
      const blob = new Blob(scribe.chunks, { type });
      try { resolve(await scribeTranscribe(blob, type)); } catch (err) { reject(err); }
    };
    scribe.rec.stop();
  });
}
async function scribeTranscribe(blob, type) {
  setStatus('Transcribing…');
  const fd = new FormData();
  fd.append('model_id', 'scribe_v1');
  fd.append('language_code', S.lang.split('-')[0]);
  fd.append('file', blob, type.includes('mp4') ? 'speech.m4a' : 'speech.webm');
  const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST', headers: { 'xi-api-key': S.elevenKey }, body: fd,
  });
  if (!res.ok) throw new Error('Scribe error ' + res.status + ': ' + (await res.text()).slice(0, 160));
  const data = await res.json();
  return (data.text || '').trim();
}

// ---------- LLM cleanup (Anthropic, called straight from the browser) ----------
const CLEANUP_PROMPT = `You turn rough dictated speech into a clear message the speaker can send or have read aloud.
The speaker may have a speech difficulty, so the dictation can contain misheard words, repeats, fillers and broken sentences.
Rules:
- Keep the speaker's meaning, voice and first person. Do not add facts, greetings or sign-offs they did not say.
- Fix misheard words when the intended word is clear from context. Remove fillers and repeats.
- Short input → one or two plain sentences. Longer input with several points → short sentences or a simple list with "-" bullets.
- Reply in the same language as the dictation.
- Output only the cleaned message. No preamble, no quotes, no markdown headings.`;

async function cleanUp(raw) {
  if (!S.anthropicKey) throw new Error('Add your Anthropic key in Settings, or turn off "LLM active".');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': S.anthropicKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: S.model,
      max_tokens: 600,
      system: CLEANUP_PROMPT,
      messages: [{ role: 'user', content: raw }],
    }),
  });
  if (!res.ok) throw new Error('Cleanup error ' + res.status + ': ' + (await res.text()).slice(0, 160));
  const data = await res.json();
  return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

// ---------- text to speech ----------
let audio = null;
function setSpeaking(on) { $('speakLabel').textContent = on ? 'Stop' : 'Speak out'; }

function stopSpeaking() {
  if (audio) { audio.pause(); audio = null; }
  if (window.speechSynthesis) speechSynthesis.cancel();
  setSpeaking(false);
}
function speakWithPhone(text) {
  if (!window.speechSynthesis) throw new Error('No voice available on this browser.');
  const u = new SpeechSynthesisUtterance(text);
  u.lang = S.lang;
  u.onend = () => setSpeaking(false);
  setSpeaking(true);
  speechSynthesis.speak(u);
}
async function speak(text) {
  stopSpeaking();
  if (!text) return;
  if (!S.elevenKey) { speakWithPhone(text); return; }
  setSpeaking(true);
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(S.voiceId)}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': S.elevenKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5' }),
    });
    if (!res.ok) throw new Error('Voice error ' + res.status);
    const url = URL.createObjectURL(await res.blob());
    audio = new Audio(url);
    audio.onended = () => { setSpeaking(false); URL.revokeObjectURL(url); };
    await audio.play();
  } catch (err) {
    setStatus(err.message + ' — using the phone voice instead.');
    speakWithPhone(text);
  }
}

// ---------- main flow ----------
async function onStart() {
  if (state === 'processing') return;
  if (state === 'idle') {
    stopSpeaking();
    try {
      if (S.sttEngine === 'scribe') await scribeStart();
      else { phoneStart(); setStatus('Listening… press Stop when done.'); }
      setState('recording');
    } catch (err) { setStatus(err.message); }
    return;
  }
  // recording → stop
  setState('processing');
  try {
    const raw = S.sttEngine === 'scribe' ? await scribeStop() : await phoneStop();
    $('raw').textContent = raw;
    $('rawWrap').hidden = !raw;
    if (!raw) { setStatus("Didn't catch anything. Try again, closer to the phone."); return; }

    let out = raw;
    if (S.llmOn) { setStatus('Cleaning up…'); out = await cleanUp(raw); }
    $('text').value = out;
    setStatus('Ready. Edit if needed, then copy, speak or send.');
    if (S.voiceOn) speak(out);
  } catch (err) {
    setStatus(err.message);
  } finally {
    setState('idle');
  }
}

// ---------- actions ----------
async function copyText() {
  const t = $('text').value;
  if (!t) return;
  try { await navigator.clipboard.writeText(t); }
  catch { $('text').select(); document.execCommand('copy'); }
  $('copyBtn').classList.add('done');
  setStatus('Copied.');
  setTimeout(() => $('copyBtn').classList.remove('done'), 1500);
}
function sendWhatsApp() {
  const t = $('text').value; if (!t) return;
  window.location.href = 'https://wa.me/?text=' + encodeURIComponent(t);
}
function sendEmail() {
  const t = $('text').value; if (!t) return;
  const subject = t.split('\n')[0].split(/\s+/).slice(0, 8).join(' ');
  window.location.href = `mailto:${encodeURIComponent(S.emailTo || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(t)}`;
}

async function testKeys() {
  readSettingsForm();
  const out = [];
  if (S.anthropicKey) {
    try { await cleanUp('um so i i wanted to say hello'); out.push('Anthropic ✓'); }
    catch (e) { out.push('Anthropic ✗ ' + e.message); }
  } else out.push('Anthropic: no key');
  if (S.elevenKey) {
    try {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(S.voiceId)}`, {
        method: 'POST',
        headers: { 'xi-api-key': S.elevenKey, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Hi', model_id: 'eleven_flash_v2_5' }),
      });
      out.push(r.ok ? 'ElevenLabs ✓' : 'ElevenLabs ✗ ' + r.status + ' ' + (await r.text()).slice(0, 120));
    } catch (e) { out.push('ElevenLabs ✗ ' + e.message); }
  } else out.push('ElevenLabs: no key (phone voice will be used)');
  $('testResult').textContent = out.join(' · ');
}

// ---------- wire up ----------
$('llmToggle').checked = S.llmOn;
$('voiceToggle').checked = S.voiceOn;
$('llmToggle').onchange = (e) => { S.llmOn = e.target.checked; saveSettings(); };
$('voiceToggle').onchange = (e) => { S.voiceOn = e.target.checked; saveSettings(); };
startBtn.onclick = onStart;
$('copyBtn').onclick = copyText;
$('waBtn').onclick = sendWhatsApp;
$('emailBtn').onclick = sendEmail;
$('speakBtn').onclick = () => ($('speakLabel').textContent === 'Stop' ? stopSpeaking() : speak($('text').value));
$('settingsBtn').onclick = () => { fillSettingsForm(); $('testResult').textContent = ''; $('settings').showModal(); };
$('saveBtn').onclick = () => readSettingsForm();
$('testBtn').onclick = testKeys;

if (!S.anthropicKey && !S.elevenKey) setStatus('First time? Tap ⚙ to add your keys. Then press Start.');

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
