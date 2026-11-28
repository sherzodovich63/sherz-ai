# Custom voice ("SHERZ speaks in a voice you give it")

**Install:** unzip over the project → `node apply_voice_clone.mjs` → `npx prisma db push` → `npx prisma generate` → restart. Needs `ELEVENLABS_API_KEY` (already used for live voice). Optional: `VOICE_CLONE_IP_SECRET` (key for the IP hash; falls back to `JWT_SECRET`), `VOICE_CLONE_MODEL` (default `eleven_v3`), `VOICE_CLONE_ALLOW_GUESTS=1`.

**Flow.** Menu → *My voice* → name + recording (30 s–2 min) + consent tick → `POST /api/voice-clone/create` (multipart). The server checks consent, real file type and length, **reserves the slot first** (unique indexes on `userId` and `ipHash` — race-proof), sends the recording once to ElevenLabs `POST /v1/voices/add`, stores only the returned voice id, and drops the recording. If ElevenLabs refuses, the slot is released. Live voice reads the person's active clone at session start and speaks through ElevenLabs streaming with it.

**Rules enforced on the server:** signed-in account only (guests refused unless the env switch is set) · **one clone per account (the main rule)** · the network address is only a backup abuse signal: at most 3 accounts per address (`VOICE_CLONE_PER_IP`, IPv6 counted per /64; stored only as an HMAC hash, never the raw IP) · consent version + time recorded · max 6 attempts/hour per address · the voice id is never sent to the browser · *Delete* removes the voice at ElevenLabs and frees the slot · a half-finished attempt older than 10 min no longer blocks the address.

**Endpoints:** `GET /api/voice-clone/status` · `POST /create` · `POST /active {on}` · `DELETE /`.

**Things to know**
- **Uzbek:** per ElevenLabs' language list only `eleven_v3` includes Uzbek (flash v2.5 / multilingual v2 do not). Clones therefore default to `eleven_v3`; I have not measured its speed or streaming latency for live voice — listen and time it before launch.
- **One clone per account** is the main rule. The address cap is only a backup signal, set above 1 so honest people behind a shared network (office, mobile carrier) are not blocked. It stops casual abuse but not consent abuse: the consent statement and the delete button are the real safeguards; ElevenLabs also applies its own rules to voices.
- **Upgrading an install that already ran the first version:** `node apply_voice_clone_account_limit.mjs`, then `npx prisma db push`, `npx prisma generate`, restart.
- The normal (non-live) read-aloud route `/api/tts` still uses SHERZ's usual voice — your `routes/tts.js` is needed to extend the clone there.
- Quality depends on the recording: one person, clear, no music, no background voices.
