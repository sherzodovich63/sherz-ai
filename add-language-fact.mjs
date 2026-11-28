// Run from the project root:  node add-language-fact.mjs
// Appends two new exports (languageFactForChat, languageFactForMessages) to the END of lib/langDetect.js. Nothing existing is changed. Safe to run twice. Backup: lib/langDetect.js.orig
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';

const f = 'lib/langDetect.js';
const ADD = "\n/** languageFact for a TEXT-chat turn. Same as languageFact(), plus: a short but plainly English/Russian command (\"Show my todos\", \"Add a todo: check setup\")\n *  that is below languageFact's confidence bar still gets the fact \u2014 when it has 3+ words, no mixed-language signal, a clear leader, and nothing in it looks Uzbek.\n *  Never turns an Uzbek sentence with English tech words (\"my todo larimni ko'rsat\") into English. */\nexport function languageFactForChat(text) {\n  const d = detectLanguage(text);\n  if (d.lang === 'uz') return languageFact(text);\n  const toks = tokens(text);\n  const looksUzbek = toks.some((w) => UZ_LATIN_WORDS.has(w) || /o'|g'/.test(w) || (w.length > 4 && UZ_LATIN_SUFFIX.test(w) && !EN_WORDS.has(w)));\n  if (looksUzbek) return '';\n  const base = languageFact(text);\n  if (base) return base;\n  if ((d.lang === 'en' || d.lang === 'ru') && !d.mixed && d.confidence >= 0.35 && toks.length >= 3) {\n    const name = d.lang === 'ru' ? 'Russian' : 'English';\n    return `LANGUAGE FACT (from the text itself): the person's latest message is ${name}. Answer in ${name}.`;\n  }\n  return '';\n}\n\n/** the same, for the newest user turn of a chat-completions `messages` array (text or vision-array content) */\nexport function languageFactForMessages(messages) {\n  const last = [...(messages || [])].reverse().find((m) => m && m.role === 'user');\n  let text = last?.content;\n  if (Array.isArray(text)) text = text.filter((p) => p?.type === 'text').map((p) => p.text).join(' ');\n  return languageFactForChat(text);\n}\n";

const raw = readFileSync(f, 'utf8');
if (raw.includes('languageFactForChat')) { console.log('already added — nothing to do'); process.exit(0); }
if (!raw.includes('export function languageFact(')) { console.log('lib/langDetect.js has no languageFact() — send me: findstr /n "export" lib\\langDetect.js'); process.exit(1); }
if (!existsSync(f + '.orig')) copyFileSync(f, f + '.orig');
const crlf = raw.includes('\r\n');
const out = raw.replace(/\s*$/, '\n') + (crlf ? ADD.replace(/\n/g, '\r\n') : ADD);
writeFileSync(f, out);
console.log('added to ' + f);
