// node apply_voice_clone_account_limit.mjs
// Changes the voice-clone rule to: ONE CLONE PER ACCOUNT (main rule); the network address becomes only a backup abuse signal.
// Edits prisma/schema.prisma: ipHash stops being unique (plain index instead). Safe to run twice.
import fs from 'node:fs';

const file = 'prisma/schema.prisma';
if (!fs.existsSync(file)) { console.error('✗ prisma/schema.prisma not found — run this in the project folder'); process.exit(1); }
let schema = fs.readFileSync(file, 'utf8');
const m = schema.match(/^model\s+VoiceClone\s*\{[\s\S]*?^\}/m);
if (!m) { console.error('✗ model VoiceClone not found — run  node apply_voice_clone.mjs  first'); process.exit(1); }

let block = m[0];
const eol = block.includes('\r\n') ? '\r\n' : '\n';
const uniqueLine = /^(\s*ipHash\s+String)\s+@unique[^\r\n]*/m;
const hasUnique = uniqueLine.test(block);
const hasIndex = /@@index\(\s*\[\s*ipHash\s*\]\s*\)/.test(block);
if (!hasUnique && hasIndex) { console.log('· prisma/schema.prisma: already account-first — nothing to do'); process.exit(0); }

if (hasUnique) block = block.replace(uniqueLine, '$1                    // backup abuse signal (counted, not unique) — keyed hash, the raw IP is never stored');
if (!hasIndex) block = block.replace(/\r?\n\}$/, eol + eol + '  @@index([ipHash])' + eol + '}');

fs.writeFileSync(file + '.bak-account-limit', schema);
fs.writeFileSync(file, schema.replace(m[0], block));
console.log('✓ prisma/schema.prisma: VoiceClone — one per account, ipHash is now a plain index');
console.log('\nDone. Now run:  npx prisma db push   then   npx prisma generate   then restart the server.');
console.log('Optional .env:  VOICE_CLONE_PER_IP=3   (how many accounts may clone from one network address; default 3)');

// the message shown for the backup cap (only that one row of public/i18n.js is replaced)
{
  const f = 'public/i18n.js';
  if (fs.existsSync(f)) {
    const src = fs.readFileSync(f, 'utf8');
    const old = /\[\s*'A custom voice already exists from this network\. Only one is allowed per network\.'[^\r\n]*\],/;
    if (old.test(src)) {
      fs.writeFileSync(f + '.bak-account-limit', src);
      fs.writeFileSync(f, src.replace(old, "['Too many custom voices were created from this network. Try again from another network.', 'Bu tarmoqdan juda ko‘p maxsus ovoz yaratildi. Boshqa tarmoqdan urinib ko‘ring.', 'Из этой сети создано слишком много голосов. Попробуйте из другой сети.'],"));
      console.log('✓ public/i18n.js: network-limit message updated');
    }
  }
}
