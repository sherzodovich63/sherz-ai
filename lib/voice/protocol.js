// lib/voice/protocol.js — wire format of the /ws/voice socket (shared by the server, the tests and tools/voice_bench.mjs).
//
// client → server
//   binary frame        raw microphone audio: PCM 16-bit little-endian, mono, 16 kHz (any frame size up to MAX_MIC_FRAME)
//   {type:'hello', token, conversationId?, lang?}   must be the first message (the login token is never put in the URL)
//   {type:'barge_in', spokenSeq}      the person started talking over SHERZ: stop now. spokenSeq = index of the sentence that was playing
//   {type:'playback', state:'idle'}   the browser finished playing everything it was sent
//   {type:'mute', on}                 mic muted / un-muted
//   {type:'metric', perceivedMs}      measured in the browser: end of the person's speech → first sound of the reply
//   {type:'ping'} · {type:'end'}
// server → client
//   binary frame        [kind u8][seq u32 BE][payload]   kind 1 = encoded audio (mp3/wav/ogg … one sentence, decodable by the browser)
//                                                        kind 2 = raw PCM 16-bit mono 24 kHz chunk (streaming engines)
//   {type:'ready', sessionId, engine}   ·   {type:'state', state:'idle'|'listening'|'thinking'|'speaking'}
//   {type:'partial', text}      live words while the person talks     ·  {type:'transcript', text}  the finished turn
//   {type:'segment', seq, text} a sentence that SHERZ is about to say (its audio frames carry the same seq) — drives the live caption
//   {type:'reply_done', text, conversationId}   ·   {type:'interrupted', heard}   ·   {type:'turn_metrics', ...}
//   {type:'error', code, message?, fatal?}      ·   {type:'limit', reason}   ·   {type:'pong'}
export const SAMPLE_RATE = 16000;
export const KIND = Object.freeze({ ENCODED: 1, PCM24: 2 });
export const MAX_MIC_FRAME = 64 * 1024;

export function packAudio(kind, seq, payload) {
  const head = Buffer.alloc(5);
  head.writeUInt8(kind, 0);
  head.writeUInt32BE(seq >>> 0, 1);
  return Buffer.concat([head, Buffer.from(payload)]);
}

export function unpackAudio(buf) {
  if (!buf || buf.length < 5) return null;
  return { kind: buf[0], seq: buf.readUInt32BE(1), payload: buf.subarray(5) };
}

export function parseJson(data) {
  try { const o = JSON.parse(String(data)); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}
