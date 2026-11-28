// brain/voiceInstructions.js — SHERZ's persona + what it knows about the person, as ONE block of text for the speech-to-speech engine
// (that engine cannot run the normal brain turn by turn). Same sources as the text chat: system prompt, profile, remembered facts, profile summary.
import { buildSystemPrompt } from './systemPrompt.js';
import { withLanguage } from '../lib/locale.js';
import { withVoiceStyle } from './voiceStyle.js';
import { withReplyGuards } from './replyGuards.js';
import { getUserProfile } from '../memory/userProfileRepo.js';
import { getRelevantFacts, formatFactsForPrompt } from '../memory/memoryRag.js';
import { loadProfileSummary, buildProfileSummaryBlock } from '../memory/profileSummary.js';
import { IDENTITY_DIRECTIVE, LANGUAGE_LOCK } from './corePersona.js';
export async function buildVoiceInstructions({ userId, prisma, lang = null, query = 'who this person is, what matters to them, what they are working on' }) {
  let profile = null, facts = [], summary = '';
  try { profile = await getUserProfile(prisma, userId); } catch { /* optional */ }
  try { facts = (await getRelevantFacts({ userId, query, prisma, topK: 8 })) || []; } catch { /* optional */ }
  try { summary = await loadProfileSummary(prisma, userId); } catch { /* optional */ }
  let block = '';
  try { block = buildProfileSummaryBlock({ userProfile: profile, facts, emotionHint: null, aiProfileSummary: summary }) || ''; } catch { /* optional */ }
  const memory = ['', 'MEMORY (use only when it helps, never invent):', formatFactsForPrompt(facts) || '', block].filter(Boolean).join('\n');
  return withReplyGuards(withVoiceStyle(withLanguage(buildSystemPrompt() + '\n\n' + IDENTITY_DIRECTIVE + '\n\n' + LANGUAGE_LOCK + '\n' + memory, lang), true, lang), { lang, voice: true });
}
