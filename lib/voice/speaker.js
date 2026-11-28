// lib/voice/speaker.js — speaks a reply sentence by sentence: synthesis of the next sentences runs while the current one is already being sent,
// and everything leaves in order. cancel() drops whatever has not been sent (barge-in).
//   synth({text, signal}) → async iterable of {kind, buf}
export function createSpeaker({ synth, onSegment, onAudio, onFirstByte, onError, concurrency = 2 }) {
  const ac = new AbortController();
  const items = [];
  let sent = 0, active = 0, closed = false, cancelled = false, wake = null, firstByte = false;
  const poke = () => { const w = wake; wake = null; if (w) w(); };
  const sleep = () => new Promise((r) => { wake = r; });

  const startPending = () => {
    for (const it of items) {
      if (active >= concurrency) break;
      if (it.started) continue;
      it.started = true; active++;
      (async () => {
        try {
          for await (const c of synth({ text: it.text, signal: ac.signal })) { if (cancelled) break; it.chunks.push(c); poke(); }
        } catch (e) { if (!cancelled) it.error = e; }
        finally { it.finished = true; active--; startPending(); poke(); }
      })();
    }
  };

  const done = (async () => {
    while (!cancelled) {
      const it = items[sent];
      if (!it) { if (closed) return; await sleep(); continue; }
      if (!it.announced) { it.announced = true; onSegment?.(it.seq, it.text); }
      if (it.chunks.length) {
        const c = it.chunks.shift();
        if (!firstByte) { firstByte = true; onFirstByte?.(it.seq); }
        onAudio(it.seq, c);
        continue;
      }
      if (it.finished) { if (it.error) onError?.(it.error, it.seq); sent++; continue; }
      await sleep();
    }
  })();

  return {
    say(text) { if (cancelled || closed) return -1; const seq = items.length; items.push({ seq, text, chunks: [], started: false, finished: false, error: null, announced: false }); startPending(); poke(); return seq; },
    end() { closed = true; poke(); return done; },
    cancel() { cancelled = true; ac.abort(); poke(); },
    done,
    get count() { return items.length; },
    textOf: (seq) => items[seq]?.text ?? '',
    get cancelled() { return cancelled; },
  };
}
