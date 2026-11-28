#!/usr/bin/env node
// tools/voice_bench.mjs — measures the real-time voice pipeline with a recorded sentence, as if it were spoken into the microphone.
//   node tools/voice_bench.mjs --wav hello_uz.wav --token <JWT> [--url ws://localhost:3000/ws/voice] [--runs 3] [--lang uz] [--tail 2500]
// Streams the WAV at real-time speed (40 ms frames, 16 kHz), then silence (--tail ms) so the engine decides the turn is over, and reports per run:
//   felt     end of your speech → first audio frame arrives       (what a person waits)
//   server   turn over → first audio frame leaves the server       (brain + voice, from the server's own clock)
//   brain / voice / endpoint — where those milliseconds went
// Token: log in to SHERZ in the browser, then copy localStorage.sherz_token (DevTools → Application) — or any valid JWT of a test user.
import fs from 'node:fs';
import { WebSocket } from 'ws';

export function parseWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let p = 12, fmt = null, data = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4), size = buf.readUInt32LE(p + 4), body = p + 8;
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === 'data') { data = buf.subarray(body, Math.min(buf.length, body + size)); break; }
    p = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV: missing fmt/data chunk');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error('WAV must be 16-bit PCM (convert with: ffmpeg -i in.m4a -ac 1 -ar 16000 out.wav)');
  return { ...fmt, data };
}

// 16-bit PCM, any rate / channels → mono 16 kHz Int16 (box-filter average, same idea as the browser's worklet)
export function toPcm16k({ data, rate, channels }) {
  const n = Math.floor(data.length / 2 / channels), mono = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < channels; c++) s += data.readInt16LE((i * channels + c) * 2); mono[i] = s / channels / 32768; }
  const r = rate / 16000, outN = Math.floor(n / r), out = Buffer.alloc(outN * 2);
  for (let k = 0; k < outN; k++) {
    const a = Math.floor(k * r), b = Math.max(a + 1, Math.min(n, Math.ceil((k + 1) * r)));
    let s = 0; for (let i = a; i < b; i++) s += mono[i];
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s / (b - a))) * 32767), k * 2);
  }
  return out;
}

const median = (a) => { const v = a.filter((x) => typeof x === 'number').sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };

async function run({ url, token, pcm, lang, tailMs }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const r = { transcript: '', reply: '', felt: null, server: null, brain: null, voice: null, endpoint: null };
    let tEnd = 0, done = false;
    const finish = (err) => { if (done) return; done = true; try { ws.close(); } catch { /* closed */ } err ? reject(err) : resolve(r); };
    const timeout = setTimeout(() => finish(new Error('timed out waiting for a spoken reply (no transcript? check the microphone level and the language)')), 60000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', token, lang })));
    ws.on('error', (e) => finish(e));
    ws.on('close', () => finish());
    ws.on('message', async (d, bin) => {
      if (bin) { if (r.felt == null && tEnd) { r.felt = Date.now() - tEnd; } return; }
      const m = JSON.parse(String(d));
      if (m.type === 'ready') {
        const FRAME = 1280;                                         // 40 ms
        const silence = Buffer.alloc(Math.round(tailMs / 40) * FRAME);
        const all = Buffer.concat([pcm, silence]);
        const speechFrames = Math.ceil(pcm.length / FRAME);
        for (let i = 0, f = 0; i < all.length && !done; i += FRAME, f++) {
          if (f === speechFrames) tEnd = Date.now();
          ws.send(all.subarray(i, i + FRAME));
          await new Promise((res) => setTimeout(res, 40));
        }
      } else if (m.type === 'transcript') r.transcript = m.text;
      else if (m.type === 'segment') r.reply += (r.reply ? ' ' : '') + m.text;
      else if (m.type === 'turn_metrics') { r.server = m.afterCommitMs; r.brain = m.brainFirstTokenMs; r.voice = m.ttsFirstByteMs; r.endpoint = m.endpointMs; setTimeout(() => { clearTimeout(timeout); finish(); }, 300); }
      else if (m.type === 'error') finish(new Error(`server error: ${m.code}`));
    });
  });
}

async function main() {
  const a = Object.fromEntries(process.argv.slice(2).reduce((acc, x, i, arr) => (x.startsWith('--') ? [...acc, [x.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : acc), []));
  if (!a.wav || !a.token) { console.error('usage: node tools/voice_bench.mjs --wav file.wav --token <JWT> [--url ws://localhost:3000/ws/voice] [--runs 3] [--lang uz] [--tail 2500]'); process.exit(2); }
  const pcm = toPcm16k(parseWav(fs.readFileSync(a.wav)));
  const url = a.url || 'ws://localhost:3000/ws/voice', runs = Number(a.runs || 3);
  console.log(`audio ${(pcm.length / 32000).toFixed(1)} s · ${runs} run(s) · ${url}\n`);
  const rows = [];
  for (let i = 1; i <= runs; i++) {
    try {
      const r = await run({ url, token: a.token, pcm, lang: a.lang, tailMs: Number(a.tail || 2500) });
      rows.push(r);
      console.log(`#${i}  felt ${r.felt ?? '–'} ms | server ${r.server ?? '–'} | brain ${r.brain ?? '–'} | voice ${r.voice ?? '–'} | endpoint ${r.endpoint ?? '–'}`);
      console.log(`    heard: "${r.transcript}"\n    reply: "${r.reply.slice(0, 120)}"`);
    } catch (e) { console.log(`#${i}  failed: ${e.message}`); }
    await new Promise((res) => setTimeout(res, 1500));
  }
  if (rows.length) console.log(`\nmedian over ${rows.length}: felt ${median(rows.map((r) => r.felt))} ms | server ${median(rows.map((r) => r.server))} | brain ${median(rows.map((r) => r.brain))} | voice ${median(rows.map((r) => r.voice))}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
