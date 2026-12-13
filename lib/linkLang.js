// lib/linkLang.js — language fact for a chat turn that ignores links.
// A message such as "https://youtu.be/xyz  manabu videoni ko'ra olasanmi" is mostly a URL; judged as a whole it looked language-less,
// so the reply fell back to the interface language (English). Here the links are cut out first and the person's own words decide.
import { languageFactForMessages as baseFact, languageFactForChat } from './langDetect.js';

const LINK_RE = /(?:https?:\/\/|www\.)[^\s<>"')]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|uz|ru|be|tv|me|co|app|ly|dev)\/[^\s<>"')]*/gi;

function lastUserText(messages) {
  const last = [...(messages || [])].reverse().find((m) => m && m.role === 'user');
  let text = last?.content;
  if (Array.isArray(text)) text = text.filter((p) => p?.type === 'text').map((p) => p.text).join(' ');
  return typeof text === 'string' ? text : '';
}

/** the message without its links, whitespace collapsed */
export function stripLinks(text) {
  return String(text || '').replace(LINK_RE, ' ').replace(/\s+/g, ' ').trim();
}

/** same contract as langDetect's languageFactForMessages: '' or a one-paragraph instruction for the model */
export function languageFactForMessages(messages) {
  const text = lastUserText(messages);
  const stripped = stripLinks(text);
  if (!text || stripped === text.replace(/\s+/g, ' ').trim()) return baseFact(messages);   // no link → exactly the old behaviour
  if (!/\p{L}{2,}/u.test(stripped)) return baseFact(messages);                              // only a link, no words → old behaviour
  const fact = languageFactForChat(stripped);
  if (fact) return fact;
  const words = stripped.replace(/["“”‘’]/g, '').slice(0, 240);
  return 'LANGUAGE NOTE: the latest message contains a link. Do not use the link or its address to decide the language. '
    + `The person\'s own words are: "${words}". Reply in the language of those words — also when you have to say that you cannot open, watch or read the link, or that something is not possible. Never fall back to English for such a limitation.`;
}
