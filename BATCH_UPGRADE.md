# Batch upgrade — database warm-up, memory cache, self-healing guard, tone

Apply: unzip over the project → `node apply_batch.mjs --dry` → `node apply_batch.mjs` → do the printed MANUAL blocks → restart → `node --test tests/batch.test.mjs`.
Afterwards delete `apply_batch.mjs` and the `.bak-batch` files.

## 1. Neon pool + warm-up — `lib/db/warm.js`
- `prismaOptions()` gives `new PrismaClient(...)` the **pooled** Neon host (`-pooler`) with `pgbouncer=true&connection_limit=10&pool_timeout=10&connect_timeout=15`. It is applied in code at run time only, so `prisma db push` / migrations keep using your normal `DATABASE_URL`.
- `startWarmup(prisma)`: pings (2 parallel connections) at boot and every ~4 min (Neon sleeps after 5), logs `[db-warm] compute was asleep (… ms)` when it had to wake it, never throws, never keeps the process alive. `warmNow()` pings on connect.
- Cost note: a compute that never sleeps uses compute hours. `DB_WARM_ACTIVE=7-24` pings only in those local hours (Tashkent, `DB_WARM_TZ_OFFSET=5`).
- Physics note: Tashkent ↔ London is ~120–150 ms per round trip, so a *database* query from your laptop cannot be < 50 ms. Sub-50 ms is reached by (a) running the server in the same region as the database, (b) the memory cache below, which removes the database from the voice path.

## 2. Self-healing guard — `lib/voice/heal.js` + `tests/probe.matrix.mjs`
- Runs on every sentence after the existing guard, before text-to-speech (wired into `lib/voice/engines/pipeline.js` by `apply_batch.mjs`; `VOICE_HEAL=0` turns it off; in the pipeline it repairs disclaimers and identity only — language stays with the existing guard, which sees what the person actually spoke). Removes disclaimer clauses (keeps the rest), fixes wrong self-names/labels to SHERZ ("Yes, I'm ChatGPT" → "No, I'm SHERZ"), drops "I don't remember you" when memory exists, and re-speaks a wrong-language sentence through an optional `translate()` (700 ms limit) or drops it. Honest answers ("No, I'm SHERZ, an AI") are untouched.
- Probe matrix: 54 cases (18 × EN/UZ/RU): identity, favourites, language lock, disclaimers, memory recall, tone. Offline (`node --test tests/batch.test.mjs`): each case checks the judge flags the bad reply, accepts the good one, and the healed output is clean. Live: `OPENAI_API_KEY=… node scripts/probe-live.mjs` runs the same prompts through SHERZ's real persona prompts and the same judge (`--lang uz`, `--group memory`, `--min 0.95`).
- Limit: the offline run proves the repair logic, not the model; the live run measures the model. Run it before every release.

## 3. Hybrid memory — `lib/memory/hybridCache.js`, `lib/memory/voiceContext.js`
- LRU + TTL (60 s fresh, 30 min stale-while-revalidate) + single-flight. Voice turns wait **at most `VOICE_MEMORY_CEILING_MS` (default 200)**; on a slow database they get the last known facts/summary for that person (relevance kept) and the real result lands in the cache for the next turn.
- `apply_batch.mjs` wires it with no change to your loaders (`serveEarly` wraps the lookups already running). `loadVoiceContext` (full loaders + question-based ranking) and `prewarmUser` (load before the first question) are there for the next step.
- Limit: the very first turn after a server restart has nothing cached, so it can lack memory; `prewarmUser` on socket open removes that.

## 4. Emotion + tone — `brain/tone.js`
- `apply_batch.mjs` wires it: `buildFullSystemContext` now appends the tone block to the system prompt and also returns `tonePlan` (style, length cap, TTS speed). Calm text chats get no instruction at all, so long answers and code are never capped; Work mode is skipped.
- Mood from words (EN/UZ/RU lexicons), caps, punctuation, emoji and speaking speed; smoothed across turns so one word does not flip the style. Styles: confident · humorous · empathetic · concise · clear → length cap, TTS speed (0.93–1.06), humour on/off. Every directive ends with the identity lock (same name, values, opinions, language).
- No model call, microseconds per turn. Vocal emotion from audio itself (pitch/energy) is not detected; only speaking rate is used if you pass `speech.wps`.

## 5. Instant filler — `lib/voice/filler.js` (+ `lib/voice/engines/pipeline.js` via apply_batch)
- If no real sentence is ready 500 ms after the person stops (`VOICE_FILLER_AFTER_MS`), SHERZ speaks a short "Mm." / "Hmm." / "Мм." The speech for it runs in parallel with the brain, so the first sound arrives ~1.5 s after you stop instead of ~4–5 s. A fast answer never gets a filler. `VOICE_FILLER=0` turns it off.
- Safety edits made together with it: the filler is never saved as part of what was "heard" after a barge-in; the end of the filler's playback does not end SHERZ's turn (otherwise its own answer could be heard as the person); if the guard drops every sentence the reply is still spoken after the filler.


### Filler gating
The "Mm." filler is gated by `needsFiller(text, lang)` in `lib/voice/filler.js`: greetings, yes/no, thanks and any turn of 3 words or fewer are answered instantly; questions with reasoning or memory cues ("why", "explain", "remember", "nega", "почему", "помнишь"...) and long or question-shaped turns get it. `VOICE_FILLER=0` disables it, `VOICE_FILLER_AFTER_MS` (default 500) sets the wait.
