// lib/voice/engines/index.js — every voice engine implements the same small interface, so the gateway never knows which one it talks to:
//   engine = { name, async start(), pushAudio(pcm16le16k:Buffer), bargeIn({spokenSeq}), playbackIdle(), setMuted(on), close() }
//   it talks back through `session.send(obj)` / `session.sendAudio(kind, seq, buf)` (see ../protocol.js).
// Engines: 'pipeline' = streaming STT → SHERZ's own brain → streaming TTS (persona, memory, consent and safety run exactly as in text chat).
// A speech-to-speech engine (OpenAI Realtime / Gemini Live) plugs in here after the Uzbek bake-off; until then asking for it fails clearly.
import { createPipelineEngine } from './pipeline.js';

export const ENGINE_NAMES = ['pipeline'];

export function createEngine(name, ctx) {
  if ((name || 'pipeline') === 'pipeline') return createPipelineEngine(ctx);
  throw Object.assign(new Error(`voice engine "${name}" is not available in this build`), { code: 'engine_unavailable' });
}
