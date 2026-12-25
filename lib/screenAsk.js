// lib/screenAsk.js — SHERZ decides by itself when it needs to see the person's screen (desktop app only). No trigger words.
// The page says "this device can show me one window" (canSeeScreen). If the model needs to see something to answer, it writes only LOOK; the turn then ends unsaved,
// the app lets the person choose a window, and the SAME question comes back with one picture. If they choose nothing, it comes back with screenDeclined.
export const LOOK = '[[LOOK]]';

export const lookPrompt = (mode) => (mode === 'can'
  ? `SCREEN: right now you CAN see this person's computer screen, whatever was said earlier in the chat. If you need to see something on their screen to answer the latest message (they ask you to look, read, check or explain something they have in front of them, or say "this", "here", "bu", "mana bu", "это", "тут" about something they have not pasted or described), reply with exactly ${LOOK} and nothing else: you then receive a picture of the window they are working in. Never say that you cannot see their screen and never ask for a screenshot. When the message can be answered without seeing the screen (ordinary talk, general questions, feelings, plans, something already written in this chat), do not use ${LOOK}, just answer.`
  : mode === 'private' ? 'SCREEN: the window in front of this person looks private (passwords, keys, bank or private browsing, judged by its title), so the app did not take a picture of it. Say that in a few words, and that they can open another window and ask again, or type /screen to choose one. Do not guess what is in it.'
  : mode === 'declined' ? 'SCREEN: the app offered to show you a window of this person\'s screen for the latest message, but they did not choose one. Accept that without pressing: answer what you can without it, and in a few words say they can choose a window whenever they want.' : '');

export const asksToLook = (text) => String(text || '').includes(LOOK);

// "do it for me": the model writes the goal inside this mark; the desktop app then works in one window, asking before every action (apps/desktop/src/control.cjs)
const CONTROL = /\[\[CONTROL\b[\s:]*([^\]]{3,600})\]\]\s*/;
export const controlPrompt = 'COMPUTER: you CAN use the mouse and keyboard in one window of this person\'s computer. When they clearly ask you to DO something there (click, type, fill in, scroll, change, press something in a program that is open), start your reply with [[CONTROL <the full goal in one sentence in the person\'s language, with the name of the program if they said it, with everything needed from this chat, including the exact text to type>]]. Think first: use what was said and done earlier in this chat to work out what they really want, and put that in the goal. After the mark write nothing, or a few natural words of your own if there is something real to say about THIS task (an assumption you made, a doubt, an answer to a question they also asked). Never announce that you are starting, looking or going to show steps: the app shows the work, and the result is told when it is there. You then work in the window they have in front and see it by yourself, so for a request to DO something never write [[LOOK]] first and never only describe how they could do it. This also counts for short follow-ups of a task in that window ("now send it", "endi pastga tush", "дальше"). If they only say yes, no or stop, that is not a new task. Never use it for a question, an explanation, or something you can do in this chat. You cannot start programs: if it is not open, ask them to open it first. For passwords, payments and codes, say that they must do that part themselves.';
export const controlGoal = (text) => { const m = CONTROL.exec(String(text || '')); return m ? m[1].replace(/\s+/g, ' ').trim() : null; };
// lines an older version wrote before every task; they stay out of what the model reads, or it keeps copying them
const OLD_START = /^(?:(?:mayli|xo.?p|okay|ok|хорошо)[,.\s]+)?(?:boshlayman|starting|начинаю)[^!?]{0,70}(?:rsataman|rayman|qarayman|the steps|every action|once before|спрошу|покажу|шаги)[^!?]{0,30}$/iu;
export const isOldStart = (m) => m?.role === 'assistant' && String(m.content || '').length < 130 && OLD_START.test(String(m.content || '').trim());
export const withoutControl = (text) => String(text || '').replace(CONTROL, '').trim();

/** lets the reply through as it streams, but never a (partial) LOOK mark or a hidden [[CONTROL …]] note */
const HIDDEN = '[[CONTROL';
export function lookGate(onToken, on) {
  if (!on || typeof onToken !== 'function') return { push: onToken, end() {} };
  let held = '', trim = false;
  function push(d) {
    held += d;
    for (;;) {
      if (trim) { held = held.trimStart(); if (held) trim = false; }
      if (!held) return;
      const i = held.indexOf('['); if (i < 0) { onToken(held); held = ''; return; }
      const from = held.slice(i), note = from.startsWith(HIDDEN), maybe = LOOK.startsWith(from.slice(0, LOOK.length)) || HIDDEN.startsWith(from);
      if (!note && !maybe) { onToken(held); held = ''; return; }
      if (i) onToken(held.slice(0, i)); held = from;
      if (!note) return;                                                          // could still become a mark: wait for more
      const z = from.indexOf(']]'); if (z < 0) return;
      held = from.slice(z + 2); trim = true;                                      // the note is over: what follows is shown
    }
  }
  return { push, end() { if (held && !asksToLook(held) && !held.startsWith(HIDDEN)) onToken(held); held = ''; } };
}

/** "what does this mean?" in front of a screen is a question about the screen, not for a web search */
const POINTING = /(?<!\p{L})(this|here|that|these|bu|buni|bunda|shu|shuni|manavi|mana|это|этот|эта|эту|эти|этом|здесь|тут|вот)(?!\p{L})/iu;
export const pointsAtSomething = (text) => String(text || '').length < 300 && POINTING.test(String(text || ''));

/** words that can only mean the screen: SHERZ looks at once, without asking the model first whether it needs to (saves one round) */
const CLEARLY = [
  /\b(?:look at|see|read|check|explain|what(?:['’]?s| is)(?: on)?)\b[^.?!]{0,40}\b(?:my|this|the) (?:screen|window)\b/i,
  /\bekran(?:im|ing)?(?:ga|ni|da|imda|imdagi|dagi)?\b[^.?!]{0,30}(?:\bqara|\bko[‘’'ʻ`]?r|\bo[‘’'ʻ`]?qi|\btekshir|\bnima)/i,
  /(?:посмотри|глянь|взгляни|прочитай|проверь|видишь|что)(?!\p{L})[^.?!]{0,40}(?<!\p{L})экран(?:е|а)?(?!\p{L})/iu,
];
export const clearlyScreen = (text) => String(text || '').length < 300 && CLEARLY.some((r) => r.test(String(text)));

export const screenMode = (body) => (String(body?.screenDeclined) === 'private' ? 'private' : String(body?.screenDeclined) === 'true' ? 'declined' : String(body?.canSeeScreen) === 'true' ? 'can' : null);
