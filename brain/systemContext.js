// brain/systemContext.js
//
// Extracted from runBrain() in brain.js — this is lines 307-452 of that
// file, moved verbatim, with zero logic changes. It existed inline in
// runBrain() only; Expert Mode's runExpertTurn() needs the exact same
// memory/profile/emotion/context assembly (not a reimplementation, which
// is exactly how this project ended up with three separate skill systems
// — see the Sprint 2 audit). Both runBrain() and runExpertTurn() now call
// this one function, so memory integration can only drift in one place,
// not two.
//
// Everything that was BEFORE this block in runBrain() (safety check,
// greeting/continue hard-overrides) and everything AFTER it (model
// selection, the actual OpenAI call) stays exactly where it was in
// brain.js — only this middle section moved.

import { getUserProfile, upsertUserProfile } from '../memory/userProfileRepo.js';
import { getRelevantFacts, formatFactsForPrompt } from '../memory/memoryRag.js';
import { loadProfileSummary, buildProfileSummaryBlock } from '../memory/profileSummary.js';
import { serveEarly } from '../lib/memory/voiceContext.js';   // batch: in-memory cache with a hard ceiling for spoken turns
import { voiceFacts } from '../lib/memory/voiceFacts.js';
import { buildCorePersonaBlock } from './corePersona.js';
import { toneFor } from './tone.js'; // batch: emotion + tone adapter // ✅ Core persona directive (pushback + protective tact)
import { composeSystemPrompt } from './workMode.js';
import { getCompanionBlock } from '../lib/companionGrowth.js';   // Living Companion block // ✅ Project → Work/Engineering mode

/**
 * Builds the full memory-aware system prompt: user profile, emotion
 * detection + logging, friend-mode policy, FAZA3 deep-context analysis,
 * and FAZA5 memory/RAG injection — exactly what runBrain() built inline
 * before this extraction.
 *
 * @param {object} params
 * @param {string} params.userId
 * @param {object} params.prisma
 * @param {Array} params.messages
 * @param {string} params.userText - already-extracted latest user text
 * @param {boolean} [params.isTrivialGreeting] - skips the RAG/profile
 *   round-trip for cheap greetings, same latency optimization as before
 * @param {object} params.deps - the brain.js-local functions this block
 *   depends on, passed in rather than re-imported, since they're not
 *   memory-specific (extractNameAndStyle, detectEmotion, normalizeEmotion,
 *   writeEmotionLog, getEmotionSummary, decideResponsePolicy,
 *   normalizeRecentMessages, userContextAnalyzer, buildSystemPrompt,
 *   buildResponseInstruction, friendBrainState) — importing them here too
 *   would risk a second copy of brain.js's own helper set drifting from
 *   the original, the exact failure mode this extraction exists to avoid.
 * @returns {Promise<{
 *   systemPrompt: string,
 *   userProfile: object|null,
 *   userEmotion: object,
 *   policy: object,
 *   ctx: object,
 *   emotionSummary: object|null,
 * }>}
 */
export async function buildFullSystemContext({
  userId,
  prisma,
  messages,
  userText,
  isTrivialGreeting = false,
  workMode = null,   // { projectName, description } when the user is inside a Project → Work/Engineering mode
  voice = false,   // batch: a spoken turn → memory lookups get a hard ceiling (VOICE_MEMORY_CEILING_MS, default 200)
  deps,
}) {
  const {
    extractNameAndStyle,
    detectEmotion,
    normalizeEmotion,
    writeEmotionLog,
    getEmotionSummary,
    decideResponsePolicy,
    normalizeRecentMessages,
    userContextAnalyzer,
    buildSystemPrompt,
    buildResponseInstruction,
    friendBrainState,
  } = deps;
  // voice-speed: these reads do not depend on each other — start them now instead of one after another
  const __early = {
    profile: Promise.resolve().then(() => getUserProfile(prisma, userId)),
    emotion: Promise.resolve().then(() => getEmotionSummary(prisma, userId, 7)),
  };
  __early.profile.catch(() => {}); __early.emotion.catch(() => {});
  if (prisma && userId && !isTrivialGreeting) {
    __early.facts = Promise.resolve().then(() => getRelevantFacts({
        userId,
        query: userText,
        prisma,
        topK: 6,
        scope: workMode ? 'work' : 'companion',   // a Work Space chat and the personal thread keep their own conversation summaries
      }));
    __early.summary = Promise.resolve().then(() => loadProfileSummary(prisma, userId));
    __early.facts.catch(() => {}); __early.summary.catch(() => {});
    if (voice) {   // batch: never wait longer than the ceiling for memory; fall back to this person's last known values
      __early.facts = voiceFacts({ prisma, userId, query: userText, semantic: __early.facts });   // batch v2: snapshot (pinned + keyword + recent) + semantic search when it is quick
      __early.summary = serveEarly(`summary:${userId}`, __early.summary, { fallback: '', shortcut: true });
    }
  }


  // ✅ FAZA 4: userProfile read + upsert
  let userProfile = null;
  try {
    const patch = extractNameAndStyle(userText);
    userProfile = await __early.profile;

    if (patch && Object.keys(patch).length > 0) {
      userProfile = await upsertUserProfile(prisma, userId, patch);
    }
  } catch (e) {
    console.warn('⚠️ UserProfile read/upsert skipped/error:', e?.message || e);
  }

  // 3) Emotion: real detectEmotion'dan
  const detected = detectEmotion(userText) || { label: 'neutral' };
  const userEmotion = normalizeEmotion(detected);
  console.log('🧠 userEmotion(normalized):', userEmotion);

  // ✅ 3.1) EmotionLog'ni DB'ga yozib qo'yamiz
  try {
    Promise.resolve(writeEmotionLog(prisma, { userId, emotion: userEmotion })).catch((e) => console.warn('⚠️ EmotionLog write skipped/error:', e?.message || e));   // voice-speed
  } catch (e) {
    console.warn('⚠️ EmotionLog write skipped/error:', e?.message || e);
  }

  // ✅ 3.2) 7 kunlik emotion history summary
  let emotionSummary = null;
  try {
    emotionSummary = await __early.emotion;
  } catch (e) {
    console.warn('⚠️ EmotionSummary skipped/error:', e?.message || e);
  }

  // 4) Friend policy
  const policy = decideResponsePolicy({ text: userText, emotion: userEmotion });

  // ✅ FAZA 3: Deep Context Analyzer
  const recentMessages = normalizeRecentMessages(messages, 20);
  const emotionHistory = emotionSummary ? [emotionSummary] : [];

  const ctx = userContextAnalyzer({
    userId,
    userMessage: userText,
    recentMessages,
    emotionNow: userEmotion,
    emotionHistory,
    memory: {},
    timezone: process.env.SHERZ_TZ || 'Asia/Tashkent',
  });

  console.log('🧠 FAZA 3 ctx:', ctx?.mode, ctx?.confidence, ctx?.internalSummary);

  // 5) System prompt (+ overlays)
  const baseSystemPrompt = buildSystemPrompt();

  const policyOverlay = [
    '',
    'FAZA 2: FRIEND MODE POLICY (JUDA MUHIM):',
    `- Strategy: ${policy?.strategy || 'support'}`,
    `- Tone: ${policy?.tone || 'calm'}`,
    `- MaxSentences: ${policy?.maxSentences ?? 4}`,
    `- AskQuestions: ${policy?.askQuestions ? 'only when needed, never by habit' : 'no'}`,
    '- QOIDALAR:',
    '  • Javobni shu strategiyaga mos yoz.',
    '  • Keraksiz joyda tool tilga olma, oddiy do\'stona javob ber.',
    '  • Juda uzun monolog qilma.',
    '',
    'FAZA 3: DEEP CONTEXT (KONTEKST) — COMFORT GATE:',
    `- Mode: ${ctx?.mode || 'LISTEN'}`,
    `- Confidence: ${typeof ctx?.confidence === 'number' ? ctx.confidence.toFixed(2) : 'n/a'}`,
    `- Summary: ${ctx?.internalSummary || 'n/a'}`,
    '- QOIDALAR:',
    '  • MODE=INQUIRE bo\'lsa: taskin bermaysan; sabab noaniq bo\'lsa 1 ta aniq savol berasan.',
    '  • MODE=HELP bo\'lsa: step-by-step yechim berasan, taskin minimal.',
    '  • MODE=COMFORT faqat ruxsat bo\'lsa: real, halol, qisqa taskin.',
    '  • MODE=LISTEN bo\'lsa: qisqa, tabiiy javob; savol shart emas.',
    '',
    emotionSummary
      ? `EMOTION_HISTORY(7d): dominant=${emotionSummary.dominantEmotion}, trend=${emotionSummary.trend}, avg=${emotionSummary.avgScore.toFixed(
          2
        )}, count=${emotionSummary.count}`
      : 'EMOTION_HISTORY(7d): none',
  ].join('\n');

  const responseInstruction = buildResponseInstruction({
    policy,
    text: userText,
    friendBrainState,
    emotion: userEmotion,
    ctx,
    emotionSummary,
    userProfile,
  });

  // ✅ FAZA 5: Memory RAG + Profile Summary blok
  let faza5MemoryBlock = '';
  try {
    if (prisma && userId && !isTrivialGreeting) {
      const relevantFacts = await (__early.facts || getRelevantFacts({
        userId,
        query: userText,
        prisma,
        topK: 6,
        scope: workMode ? 'work' : 'companion',   // a Work Space chat and the personal thread keep their own conversation summaries
      }));

      const ragFactsText = formatFactsForPrompt(relevantFacts);

      let aiProfileSummary = '';
      try {
        aiProfileSummary = await (__early.summary || loadProfileSummary(prisma, userId));
      } catch (e) {
        aiProfileSummary = '';
      }

      const profileBlock = buildProfileSummaryBlock({
        userProfile,
        facts: relevantFacts,
        emotionHint: userEmotion?.label || null,
        aiProfileSummary,
      });

      faza5MemoryBlock = [
        '',
        'FAZA 5: MEMORY CONTEXT (FACTS + PROFILE) — IMPORTANT RULES:',
        '- Memory faqat kerak bo\'lsa ishlatiladi, uydirma qilinmaydi.',
        '- Agar memory userning hozirgi gapiga zid bo\'lsa, hozirgi gap ustun.',
        '',
        profileBlock || '',
        '',
        ragFactsText || '',
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 6000);
    }
  } catch (e) {
    console.warn('⚠️ FAZA5 memory injection skipped/error:', e?.message || e);
    faza5MemoryBlock = '';
  }

  // Work mode swaps the friend-mode overlay + per-turn response instruction (short, comforting answers) for
  // the engineering block; persona, safety and long-term memory are unchanged.
  let companionBlock = '';
  try { if (!workMode) companionBlock = await getCompanionBlock({ userId, userText }); } catch (e) { /* growth never blocks a reply */ }
  const systemPrompt = composeSystemPrompt({
    base: baseSystemPrompt,
    persona: buildCorePersonaBlock(),
    policyOverlay,
    responseInstruction,
    memory: [faza5MemoryBlock, companionBlock].filter(Boolean).join('\n\n'),
    workMode,
  });

  console.log('🧩 policy:', policy);
  console.log('🧾 systemPrompt tail:', systemPrompt.slice(-500));

  // ✅ FIX: brain.js's caller-facing response metadata reports whether
  // memory was actually injected into this turn's prompt (faza5.injected)
  // — that flag lived on the local faza5MemoryBlock variable before this
  // extraction, which no longer exists in brain.js's scope. Returning it
  // explicitly here closes that gap.
  // batch: emotion + tone — shapes length / pace / delivery of THIS reply, never the identity. Skipped inside Work mode.
  const __voice = typeof voice !== 'undefined' && !!voice;
  let tonePlan = null, finalPrompt = systemPrompt;
  if (!workMode) { try { const t = toneFor(userId, userText || '', { voice: __voice }); tonePlan = t.plan; if (t.block) finalPrompt = systemPrompt + '\n\n' + t.block; } catch {} }
  return { systemPrompt: finalPrompt, tonePlan, userProfile, userEmotion, policy, ctx, emotionSummary, memoryInjected: !!faza5MemoryBlock };
}