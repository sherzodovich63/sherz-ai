// lib/memoryUsed.js — "what did SHERZ remember for this answer?" Turns the facts the memory search handed to the prompt into a few short, safe labels
// that the chat can show under the reply (so the person sees that memory was used and can correct it). Works with any fact shape; never throws.
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const pretty = (k) => String(k ?? '').replace(/^[a-z]+[:_]/i, '').replace(/[_:-]+/g, ' ').trim();

/** facts → [{ id, label }] (at most `max`, the best first; empty values are skipped) */
export function summarizeUsedFacts(facts, max = 3) {
  try {
    const list = Array.isArray(facts) ? facts : [];
    const out = [], seen = new Set();
    for (const f of list) {
      if (!f || typeof f !== 'object') continue;
      const value = clip(f.value ?? f.text ?? f.content ?? f.fact ?? '', 60);
      if (!value) continue;
      const key = clip(pretty(f.key ?? f.name ?? ''), 24);
      const label = key && !/^(tip|note|fact|memory)$/i.test(key) ? `${key}: ${value}` : value;
      const k = label.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
      out.push({ id: f.id != null ? String(f.id) : null, label });
      if (out.length >= max) break;
    }
    return out;
  } catch { return []; }
}
