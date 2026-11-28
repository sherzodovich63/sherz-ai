// lib/voiceClone/eleven.js — the two ElevenLabs calls the feature needs. Instant voice cloning: POST /v1/voices/add (multipart), DELETE /v1/voices/{id}.
export function createElevenVoices({ apiKey, fetchImpl = fetch, baseUrl = 'https://api.elevenlabs.io' }) {
  const hdr = { 'xi-api-key': apiKey };
  return {
    // audio: Buffer — returns the new voice id. The recording is sent once and not kept anywhere on SHERZ's side.
    async addVoice({ name, audio, filename, mime, removeBackgroundNoise = false, signal }) {
      const form = new FormData();
      form.append('name', name);
      form.append('files', new Blob([audio], { type: mime }), filename);
      if (removeBackgroundNoise) form.append('remove_background_noise', 'true');
      const r = await fetchImpl(`${baseUrl}/v1/voices/add`, { method: 'POST', headers: hdr, body: form, signal });
      const text = await r.text();
      let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
      if (!r.ok || !j?.voice_id) {
        const detail = j?.detail; const msg = typeof detail === 'string' ? detail : detail?.message || detail?.[0]?.msg || `HTTP ${r.status}`;
        const e = new Error(`elevenlabs add voice failed: ${msg}`); e.status = r.status; throw e;
      }
      return j.voice_id;
    },
    async deleteVoice(voiceId, { signal } = {}) {
      const r = await fetchImpl(`${baseUrl}/v1/voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE', headers: hdr, signal });
      if (!r.ok && r.status !== 404) { const e = new Error(`elevenlabs delete voice failed: HTTP ${r.status}`); e.status = r.status; throw e; }
    },
  };
}
