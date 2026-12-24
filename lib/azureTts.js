// lib/azureTts.js — Microsoft Azure Speech: the backup voice when ElevenLabs cannot speak (no credits, outage, timeout).
// Used by services/tts.js (/api/tts → mp3) and lib/voice/tts.js (voice mode → raw PCM).
//   AZURE_SPEECH_KEY, AZURE_SPEECH_REGION   both needed, otherwise this backup is simply off
//   AZURE_TTS_VOICE_UZ | _RU | _DEFAULT     optional other voices; DEFAULT is multilingual and speaks English and everything else
// An Azure voice stays silent when it does not know the language of the text, so the voice is chosen from the text of every sentence.
import { detectLanguage } from './langDetect.js';
import { cyrillicToLatin, looksUzbekCyrillic } from './uzbekText.js';

const clean = (v) => String(v || '').trim();

export function azureConfig(env = process.env) {
  const key = clean(env.AZURE_SPEECH_KEY);
  const region = clean(env.AZURE_SPEECH_REGION).toLowerCase().replace(/[\s_-]+/g, '');   // "West Europe" → "westeurope"
  if (!key || key === 'ROTATE_ME' || !/^[a-z0-9]+$/.test(region)) return null;
  return {
    key, region,
    baseUrl: (clean(env.AZURE_SPEECH_BASE_URL) || `https://${region}.tts.speech.microsoft.com`).replace(/\/+$/, ''),
    voices: {
      uz: clean(env.AZURE_TTS_VOICE_UZ) || 'uz-UZ-MadinaNeural',
      ru: clean(env.AZURE_TTS_VOICE_RU) || 'ru-RU-SvetlanaNeural',
      other: clean(env.AZURE_TTS_VOICE_DEFAULT) || 'en-US-AvaMultilingualNeural',
    },
    timeoutMs: Number(env.AZURE_TTS_TIMEOUT_MS) || 6000,
  };
}

/** 'uz' | 'ru' | 'other' for one sentence. 'other' = English, any further language, or no clear signal (the multilingual voice handles those) */
export function speechLang(text) {
  const t = String(text || '').replace(/[’‘ʻʼ`]/g, "'");
  if (/[Ѐ-ӿ]/.test(t)) {
    if (/[әөүұіїєґңһ]/i.test(t)) return 'other';                       // Kazakh, Ukrainian and other Cyrillic alphabets
    const d = detectLanguage(t);
    if (looksUzbekCyrillic(t) || d.lang === 'uz') return 'uz';
    return 'ru';
  }
  if (/[ığşçöüñßéèêàáíóúãõ]/i.test(t.replace(/I/g, ''))) return 'other';   // letters Latin Uzbek does not have (Turkish, French, German…)
  const d = detectLanguage(t);
  if (d.lang === 'uz') return 'uz';
  if (d.lang) return 'other';
  return /[a-z]*(?:o'|g')[a-z]+/i.test(t) && !/\b[Oo]'(?:clock|er\b|[A-Z])/.test(t) ? 'uz' : 'other';   // "Zo'r!", "To'g'ri." — too short for the detector
}

const esc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ' ')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function azureRequest(text, cfg) {
  const lang = speechLang(text);
  const voice = cfg.voices[lang];
  const said = lang === 'uz' ? cyrillicToLatin(text) : String(text);        // Azure's Uzbek voices read Latin Uzbek
  const locale = voice.split('-').slice(0, 2).join('-');
  return { lang, voice, ssml: `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${esc(locale)}"><voice name="${esc(voice)}">${esc(said)}</voice></speak>` };
}

export const AZURE_MP3 = 'audio-24khz-96kbitrate-mono-mp3';
export const AZURE_PCM = 'raw-24khz-16bit-mono-pcm';

/** → { response, voice }. Throws on any failure, so the caller can move on. The timeout covers only the wait for the answer, not the audio itself. */
export async function azureSpeak(text, { cfg = azureConfig(), format = AZURE_MP3, fetchImpl = fetch, signal = null } = {}) {
  if (!cfg) throw new Error('Azure Speech not configured');
  const { voice, ssml } = azureRequest(text, cfg);
  const ac = new AbortController();
  const stop = () => ac.abort();
  let late = false;
  if (signal?.aborted) stop(); else signal?.addEventListener?.('abort', stop, { once: true });
  const timer = setTimeout(() => { late = true; ac.abort(); }, cfg.timeoutMs);
  let response;
  try {
    response = await fetchImpl(`${cfg.baseUrl}/cognitiveservices/v1`, {
      method: 'POST', signal: ac.signal,
      headers: { 'Ocp-Apim-Subscription-Key': cfg.key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': format, 'User-Agent': 'sherz-ai' },
      body: ssml,
    });
  } catch (e) { throw late ? new Error(`Azure Speech timeout after ${cfg.timeoutMs}ms`) : signal?.aborted ? e : new Error(`Azure Speech network error: ${e.message}`); }
  finally { clearTimeout(timer); }
  if (!response.ok) {
    const why = await response.text().catch(() => '');
    throw new Error(`Azure Speech ${response.status}: ${(why || response.statusText || '').slice(0, 200)}`);
  }
  return { response, voice };
}
