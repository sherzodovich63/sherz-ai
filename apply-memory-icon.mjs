// apply-memory-icon.mjs — run from the project root:  node apply-memory-icon.mjs layers
// Choices: layers (default) | heart | bulb | chip.   Changes ONLY the icon inside the "Memory & personalization" row.
// Writes nothing unless the old icon is found exactly once. Backup: public/index.html.bak-memicon
import fs from 'node:fs';
const ICONS = {
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  heart: '<path d="M12 21s-7-4.4-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.6-9 9-9 9z"/>',
  bulb: '<path d="M9 18h6M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V18h6v-1.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2z"/>',
  chip: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/><path d="M9.5 12h5"/>',
};
const pick = process.argv[2] || 'layers';
if (!ICONS[pick]) { console.error('Unknown icon "' + pick + '". Use: ' + Object.keys(ICONS).join(', ')); process.exit(1); }
const file = 'public/index.html';
const txt = fs.readFileSync(file, 'utf8');
const re = /(data-pm="memory"><svg[^>]*>)([\s\S]*?)(<\/svg>)/g;
const found = [...txt.matchAll(re)];
if (found.length !== 1) { console.error('NOT APPLIED: found ' + found.length + ' matching icons (need exactly 1). Nothing written.'); process.exit(1); }
fs.copyFileSync(file, file + '.bak-memicon');
fs.writeFileSync(file, txt.replace(re, (m, a, _old, c) => a + ICONS[pick] + c));
console.log('Memory icon set to "' + pick + '" in ' + file);
