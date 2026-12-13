// Stamps a built frontend with the commit its sources came from, so a machine with no Node (WSL, the Linux test machine),
// which runs pages built elsewhere, can refuse pages older than its checkout (scripts/harness/build.sh).
//
//   node scripts/stamp-pages.mjs <dist folder>
//
// Writes <dist>/source-stamp.json: { commit, dirty }, dirty when the page sources (PAGE_SOURCES) had changes
// not committed, so the pages may not be the commit's.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What the pages are built from; scripts/harness/build.sh lists the same. */
export const PAGE_SOURCES = ['src', 'vendor/xterm', 'index.html', 'vite', 'package.json', 'package-lock.json',
  'tsconfig.json', 'tsconfig.build.json', 'harness/ui', 'harness/vite.config.ts'];

const dist = process.argv[2];
if (!dist) {
  console.error('usage: node scripts/stamp-pages.mjs <dist folder>');
  process.exit(2);
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--', ...PAGE_SOURCES) !== '';
writeFileSync(join(dist, 'source-stamp.json'), `${JSON.stringify({ commit, dirty })}\n`);
console.log(`${dist}: pages of ${commit.slice(0, 7)}${dirty ? ' and changes not committed' : ''}`);
