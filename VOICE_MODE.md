# SHERZ real-time voice mode — install & test

## 1. Install (Command Prompt, project root)
```
npm i ws
node apply_voice_gateway.mjs
```
The script edits `server.js` and `brain/brain.js` (backups: `*.bak-voice`) and prints one line per step. Run it twice if unsure — it skips what is done.
Then restart the server. You should see `SHERZ server running…` and, when someone opens voice mode, `[voice] session … open`.

## 2. Environment (`.env`)
| Variable | Default | Meaning |
|---|---|---|
| `ELEVENLABS_API_KEY` | – | required (streaming speech-to-text, Scribe v2 Realtime) |
| `VOICE_VAD_SILENCE_S` | `0.7` | silence that ends a turn — lower = faster but may cut you off |
| `VOICE_TURN_GRACE_MS` | `150` | extra wait for a second commit before SHERZ answers |
| `VOICE_STT_LANG` | auto | force a language code (e.g. `uz`) for the bake-off |
| `VOICE_TTS` | `loopback` | `loopback` = SHERZ's own `/api/tts` voice · `elevenlabs` = streaming |
| `VOICE_TTS_VOICE_ID`, `VOICE_TTS_MODEL` | – / `eleven_flash_v2_5` | only for `VOICE_TTS=elevenlabs`. **Correction:** ElevenLabs' own language list shows Uzbek only for `eleven_v3`; `eleven_flash_v2_5` and multilingual v2 do not list it — so for Uzbek set `VOICE_TTS_MODEL=eleven_v3` (check its speed) |
| `SHERZ_VOICE_MODEL` | – | optional faster chat model used only for spoken turns |
| `VOICE_MAX_MIN` / `VOICE_IDLE_S` / `VOICE_MAX_SESSIONS` | `30` / `180` / `50` | cost guards |
| `VOICE_ALLOWED_ORIGINS` | – | extra allowed browser origins (comma separated) |

## 3. Try it
Open SHERZ → the **waveform button** left of the big mic → allow the microphone → talk. Add `?voicedebug` to the address to see the timings on the voice screen
(`felt` = end of your speech → first sound; `server`, `brain`, `voice` = where it went).

## 4. Measure (the numbers that decide the engine)
```
node tools/voice_bench.mjs --wav my_uzbek_sentence.wav --token <sherz_token> --url ws://localhost:3000/ws/voice --runs 5
```
`sherz_token` = DevTools → Application → Local Storage. WAV: 16-bit PCM (`ffmpeg -i in.m4a -ac 1 -ar 16000 out.wav`).

## Known limits of this build
- Not tested on a real phone or with a real ElevenLabs / OpenAI key from here — only with fakes (real browser + real sockets).
- Talk-over thresholds (`public/voice-mode.js`, top constants) need tuning on real devices; echo is handled by the browser's echo cancelling.
- Memory lookup while you are still speaking is planned, not built.
- Voice turns are saved as normal messages (no extra "voice" marker in the database yet; the chat shows a small mic mark while the session is open).
- Speech-to-speech engine (OpenAI Realtime / Gemini) is the next adapter, after the Uzbek bake-off.

## Speed patch (`node apply_voice_speed.mjs`)
Run once after the voice gateway patch. It (1) lets "Salam"/"privet"/etc. take the greeting fast path, (2) starts independent database reads together, (3) stops the emotion-log write from blocking the reply, (4) remembers user + conversation lookups between turns, (5) warms the database/conversation when the socket logs in.
Every spoken turn prints one server line, e.g. `[voice-timing] conversation 3ms | skills 12ms | flow-setup 40ms | safety 250ms | memory+context 400ms | model-first-word 600ms | TOTAL-to-first-word 1300ms`. The biggest number is where the wait is.

## Where the transcript goes
A voice session belongs to the thread it was launched from (Companion or a Work project); the title shows "Saving to …". If you switch threads meanwhile, bubbles are not drawn in the wrong thread; when the session ends the saved messages replace the live bubbles (or a toast says where it was saved).

## Colour aura and the message-bar mic
- **Aura:** the screen around the orb glows in SHERZ's mood — calm (blue), thoughtful (indigo), joyful (amber), empathetic (rose), energetic (orange). The mood is read in the browser from the words being spoken (and from the person's own words until SHERZ's first sentence arrives), in English, Uzbek and Russian; colours melt into each other and the light breathes with the voice. Word lists live in `public/voice-mode.js` (`MOOD_WORDS`) and are easy to extend. This is a light word-based reading, not emotion detection.
- **Message-bar mic:** the classic mic stays in the message bar (tap → record → transcribed → sent as a normal message). The orb (top-left logo) is the live-voice control.
- Install: `node apply_voice_aura.mjs` (edits `public/sherz-modern.css` only), replace `public/voice-mode.js`, hard-refresh.

## End-of-speech (finished vs pausing) and latency numbers
- The speech engine now cuts a turn after 0.5 s of silence (was 0.7 s; `VOICE_VAD_SILENCE_S`). lib/voice/endpoint.js then reads the words: a sentence that ends on "and / but / lekin / va / uchun / и / ну", a comma, "…" or a filler ("umm", "ээ") waits `VOICE_HOLD_INCOMPLETE_MS` (default 1400 ms) for the rest; a short unclear fragment waits `VOICE_HOLD_UNCERTAIN_MS` (450 ms); a clear question or statement waits 0. If the person starts talking again during the wait, it holds until the next commit and ONE turn is answered with both parts. `VOICE_SMART_ENDPOINT=0` restores the old fixed behaviour.
- Numbers: open voice with `?voicedebug=1` (or however DEBUG is switched on) to see `felt` (browser: end of speech → first sound), `server`, `waited-for-more`, `brain`, `voice` per turn. The server log prints "felt latency over the last N turns: median …, slowest-10% …" every 10 turns; `turn_metrics` now carries `holdMs` and `endpointKind`.
- Reading the numbers: felt ≈ 0.5 s cut-off + hold + brain first word + voice first byte. The cut-off and hold are what this change tunes; brain and voice time are separate work.

## The person's own words (names, places, brands) — speech accuracy
Two layers, both fed by the same word list (`getVocab(userId)` → the names/places/brands in the person's memory; in server.js that is the existing `sttVocab`):
1. **Before:** the words are sent to the speech engine as `keyterms` ("the model is biased towards them"), together with "SHERZ". If an engine version refuses the parameter, the session is opened again without it (audio replayed) — never a lost voice.
2. **After:** every transcript is checked against the list by SOUND (Uzbek / Russian / English spellings fold together: Sherzod = Sherzot = Шерзод, Samarqand = Samarkand), so "Sherzot", "Dilnoz a", "sher zod", "Samarkandda" become Sherzod, Dilnoza, Sherzod, Samarqandda (endings are kept). Safe by design: an exact word is never touched, short lowercase words are never rewritten (rang ≠ Rano), the script is never switched, and "SHERZ" itself is not used for rewriting ("shersiz" stays).
Switch off: `VOICE_PERSONAL_WORDS=0`.
Wiring (one edit in server.js, only if it is not there yet): in the `attachVoiceGateway(voiceHttpServer, { … })` call add `getVocab: typeof sttVocab === 'function' ? sttVocab : undefined`.

## Reply guard (last line of defence before a sentence is spoken)
`lib/voice/text.js → createReplyGuard`, used by the pipeline engine for every sentence before it reaches the voice. It drops (1) a sentence in a different language than the person is speaking (a clear English sentence → the whole reply stays English; the chosen voice language otherwise; not judged when they ask for another language, mix languages themselves, or when recognition writes Uzbek as Russian words) and (2) robotic disclaimer openers ("I don't have a body / personal life", "as an AI", "I'm your digital buddy" and the Uzbek / Russian equivalents) unless they actually asked about it. Dropped sentences are logged: `[voice] guard dropped a sentence (…)`. If it would drop everything, the reply is still spoken (never silence). `VOICE_REPLY_GUARD=0` turns it off.

## Speech output: streaming and the ElevenLabs circuit breaker
- `/api/tts` (services/tts.js): a 402 / 401 / 403 from ElevenLabs pauses ElevenLabs for `TTS_EL_COOLDOWN_MS` (default 10 min); 5xx, timeouts (`ELEVENLABS_TIMEOUT_MS`, default 6000) and network errors pause it for `TTS_EL_SOFT_COOLDOWN_MS` (default 30 s). During the pause every request goes straight to OpenAI; after it, ONE request tries ElevenLabs again. `GET /api/tts/health` shows `paused`. OpenAI audio is streamed to the client as it arrives.
- Live voice (`lib/voice/tts.js`): the default still calls `/api/tts` per sentence and waits for the whole file. For the fast path set in `.env`:
  `VOICE_TTS=openai` — raw PCM streamed from OpenAI (`OPENAI_TTS_MODEL`, `OPENAI_TTS_VOICE` as for /api/tts); first sound after about 0.3–0.6 s.
  `VOICE_TTS=elevenlabs` (+ `VOICE_TTS_VOICE_ID`) — ElevenLabs streaming, now with an automatic OpenAI backup when `OPENAI_API_KEY` is set. Use it only on a plan that has the voice; check Uzbek quality first.
- `ELEVENLABS_BASE_URL` / `OPENAI_BASE_URL` override the API addresses (tests, proxies).

## Latency, backend side (apply_week2.mjs)
- `runBrainFlow` (server.js): the "does this person's user row exist" check no longer blocks before the history read; it runs in parallel and is remembered per person after the first success.
- Voice turns only: the memory search gets a time budget `VOICE_MEMORY_BUDGET_MS` (default 700 ms; `0` = wait as long as it takes). If it is slower, the reply starts without those memories (they are still used on later turns); the saved profile summary is cached for 5 minutes per person. Text chat is unchanged.
- Reading the log: `[voice-timing] … flow-setup … memory+context … model-first-word …`. On a laptop far from the database (e.g. Tashkent → a London Neon database) every database round trip costs several hundred ms, so these numbers look worse than on a server in the same region as the database. Measure on the real host before judging.
