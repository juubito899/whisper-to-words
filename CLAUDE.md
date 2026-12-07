# Whisper to Words

Full handover: https://claude.ai/artifact/GPHnNgvYuuGbHJogSZ5A5P

- Static web app for Yash's mum: tap orb → record → Google Cloud Speech-to-Text (v1p1beta1 recognize, mr-IN + en-IN/hi-IN alternatives, audio decoded to 16 kHz PCM in 55 s chunks; ElevenLabs Scribe v3 and phone dictation as options) → Claude Haiku tidy-up (always outputs English, structured as sentences or lists) → hands-free by default: listening starts when the app opens (chime + ripple), stops after 5 s of quiet (VAD in app.js) or a tap, then reads aloud automatically → WhatsApp / email / read aloud (Google Cloud TTS Chirp 3 HD by default, ElevenLabs or phone voice as options) / copy.
- Live at https://juubito899.github.io/whisper-to-words/ (GitHub Pages from `main`). Push to `main` to deploy.
- No server. API keys live only in the phone's localStorage (`w2w2`); never put keys in code.
- Design: Midnight Note (dark aubergine, marbled orb `img/orb.webp`, Instrument Serif + Sora). Keep it light: no backdrop blur, motion only while listening/working.
- On every push: bump `CACHE` in `sw.js` and set `BUILD` in `app.js` to the current UTC time (ISO). The top-left label shows BUILD; if GitHub's pushed_at is newer it becomes "New version ready · tap to update".
- Pull before editing: Yash sometimes uploads via the GitHub website.
