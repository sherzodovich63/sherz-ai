#!/usr/bin/env node
// apply_facts_ownership.mjs — DELETE /api/facts/:id only deletes a memory that belongs to the signed-in person. Run from the project root:  node apply_facts_ownership.mjs
// Before: anyone who knew a fact id could delete it. After: the delete is scoped to the caller's userId; someone else's (or a missing) id changes nothing and answers the same way.
// Idempotent, keeps line endings, writes server.js.bak-factsown.
import fs from 'node:fs';
const file = 'server.js';
if (!fs.existsSync(file)) { console.error('✗ server.js not found (run from the project root)'); process.exit(1); }
let src = fs.readFileSync(file, 'utf8'); const eol = src.includes('\r\n') ? '\r\n' : '\n';
if (src.includes('// facts-ownership')) { console.log('· server.js: facts ownership — already applied'); process.exit(0); }
const rx = /app\.delete\('\/api\/facts\/:id', async \(req, res\) => \{\s*try \{\s*await factDeleteSafe\(\{ where: \{ id: req\.params\.id \} \}\);\s*res\.json\(\{ ok: true \}\);\s*\} catch \(e\) \{/;
if (!rx.test(src)) { console.error('✗ server.js: DELETE /api/facts/:id handler not in the expected shape — send me the handler and I will fit the patch to it.'); process.exit(1); }
const NEW = [
  "app.delete('/api/facts/:id', async (req, res) => {   // facts-ownership",
  "  try {",
  "    const me = req.user?.id || null;                                  // same identity the other facts routes use",
  "    if (!me && isProd) return res.status(403).json({ ok: false, error: 'Forbidden' });",
  "    if (hasModel('fact')) {",
  "      await prisma.fact.deleteMany({ where: me ? { id: req.params.id, userId: me } : { id: req.params.id } });   // someone else's id matches nothing",
  "    } else {",
  "      const i = MEM.facts.findIndex(x => x.id === req.params.id && (!me || x.userId === me));",
  "      if (i >= 0) MEM.facts.splice(i, 1);",
  "    }",
  "    res.json({ ok: true });                                           // same answer for \"deleted\", \"already gone\" and \"not yours\" — nothing leaks",
  "  } catch (e) {",
].join(eol);
fs.writeFileSync(file + '.bak-factsown', src);
fs.writeFileSync(file, src.replace(rx, NEW));
console.log('✓ server.js: DELETE /api/facts/:id is now scoped to the signed-in person');
