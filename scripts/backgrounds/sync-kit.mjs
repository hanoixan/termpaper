// Puts the background kit (scripts/backgrounds/kit.js) into every page of backgrounds/, in place of the
// one each has between the kit's first line and its end line, so each page stays one self-contained file.
//
//   node scripts/backgrounds/sync-kit.mjs [--check]
//
// --check changes nothing and fails when a page's kit is not the kit (tests/gpu-backgrounds.test.ts checks
// the same).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pages = resolve(here, '../../backgrounds');
const kit = readFileSync(join(here, 'kit.js'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
const BEGIN = '// ---- Termpaper background kit';
const END = '// ---- end of the kit ----';
const check = process.argv.includes('--check');
let stale = 0;
// (README.html is the pages' guide, not a page: scripts/backgrounds/readme.mjs makes it.)
for (const name of readdirSync(pages).filter((n) => n.endsWith('.html') && n !== 'README.html').sort()) {
  const file = join(pages, name);
  const text = readFileSync(file, 'utf8');
  const begin = text.indexOf(BEGIN);
  const end = text.indexOf(END, begin);
  if (begin < 0 || end < 0) {
    console.error(`${name}: no kit (${BEGIN} ... ${END})`);
    process.exitCode = 1;
    continue;
  }
  // The kit in the page's own line endings, so a page checked out with CRLF is neither mixed nor stale.
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const next = text.slice(0, begin) + kit.replace(/\n/g, eol) + text.slice(end + END.length);
  if (next === text) continue;
  stale++;
  if (check) console.error(`${name}: its kit is not scripts/backgrounds/kit.js`);
  else writeFileSync(file, next);
}
if (check && stale) process.exitCode = 1;
else if (!check) console.log(`${stale} page(s) given the kit`);
