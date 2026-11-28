# Privacy controls
- Wake word is OFF until the person switches it on (Menu → Hands-free). Nothing listens before that.
- Menu → Privacy: one plain sentence (true for what is running: on-device detector vs browser stand-in), Delete all memories, Delete my voice (shown only when a voice exists), Export my data (JSON download).
- Server: routes/privacy.js — DELETE /api/privacy/memories, GET /api/privacy/export. Voice deletion = DELETE /api/voice-clone (also removes it at the provider).
- Export never contains the password hash, provider voice id or network hash.
- Native app: swap the detector for the on-device model and the sentence becomes "only after SHERZ" automatically (engine.cloud = false).
