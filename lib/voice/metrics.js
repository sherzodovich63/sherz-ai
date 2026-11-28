// lib/voice/metrics.js — where the time goes in one spoken turn (so speed work is guided by numbers, not guesses).
export function createTurnTimer(now = () => Date.now()) {
  const m = {};
  return {
    mark(name) { if (!(name in m)) m[name] = now(); return m[name]; },     // first time only
    touch(name) { m[name] = now(); return m[name]; },                      // latest time
    set(name, value) { m[name] = value; },
    has: (name) => name in m,
    get: (name) => m[name],
    summary(extra = {}) {
      const d = (a, b) => (a in m && b in m ? Math.max(0, m[b] - m[a]) : null);
      return {
        endpointMs: d('lastPartial', 'commit'),            // last word heard → the engine decided the turn is over
        brainFirstTokenMs: d('turnStart', 'firstToken'),   // turn handed to SHERZ → first word generated
        firstSentenceMs: d('turnStart', 'firstSentence'),  // → first full sentence ready to speak
        ttsFirstByteMs: d('firstSentence', 'ttsFirstByte'),// sentence → first audio byte from the voice engine
        afterCommitMs: d('commit', 'firstAudio'),          // turn over → first audio frame leaves the server  (includes the end-of-speech wait below)
        replyMs: d('turnStart', 'replyDone'),
        ...extra,
      };
    },
  };
}

const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
export function createStats(limit = 200) {
  const rows = [];
  return {
    add(summary) { rows.push(summary); while (rows.length > limit) rows.shift(); },
    snapshot() {
      const out = { turns: rows.length };
      for (const k of ['holdMs', 'endpointMs', 'brainFirstTokenMs', 'firstSentenceMs', 'ttsFirstByteMs', 'afterCommitMs', 'perceivedMs']) {
        const v = rows.map((r) => r[k]).filter((x) => typeof x === 'number');
        out[k] = { n: v.length, p50: pct(v, 0.5), p90: pct(v, 0.9) };
      }
      return out;
    },
  };
}
