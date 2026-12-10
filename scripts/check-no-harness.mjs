// Checks that a build has none of the dev harness (harness/; docs/development.md, "Dev harness"): neither its Rust
// side (the dev-harness cargo feature, src-tauri/src/dev_harness.rs) in the program, nor its page side
// (src/dev-harness, behind __DEV_HARNESS__) in the frontend folder the program embeds. Tauri compresses
// the frontend it embeds, so the folder is read, not the program.
//
//   node scripts/check-no-harness.mjs [--exe <termpaper program>] [--dist <frontend folder>] [--expect]
//
// --expect checks the opposite, that each part given has it (the dev-harness build), so the marks this
// looks for are known to be the ones a build with the harness has. Exit status 0 when the check holds,
// 1 when it does not, 2 on a mistake in the arguments or a missing file.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** What only the harness's Rust side puts in the program (termpaper_harness_protocol, dev_harness.rs). */
const PROGRAM_MARKS = ['TERMPAPER_DEV_HARNESS', 'devharness-request', 'devharness-reply', 'dev harness: connected'];
/** What only the harness's page side puts in the frontend (src/dev-harness/bridge.ts). */
const PAGE_MARKS = ['devharness-request', 'devharness-reply', 'devharness-ready'];

function usage(why) {
  console.error(`${why}\nusage: node scripts/check-no-harness.mjs [--exe <program>] [--dist <folder>] [--expect]`);
  process.exit(2);
}

const args = process.argv.slice(2);
let exe = null;
let dist = null;
let expect = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--exe') exe = args[++i] ?? usage('--exe needs a program');
  else if (args[i] === '--dist') dist = args[++i] ?? usage('--dist needs a folder');
  else if (args[i] === '--expect') expect = true;
  else usage(`unknown argument ${args[i]}`);
}
if (!exe && !dist) usage('give --exe, --dist or both');

/** The marks `bytes` holds. */
function marksIn(bytes, marks) {
  return marks.filter((m) => bytes.indexOf(Buffer.from(m, 'utf8')) !== -1);
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

let failed = false;
function report(what, found, marks) {
  if (expect && found.length !== marks.length) {
    failed = true;
    console.error(`FAILED: ${what} lacks ${marks.filter((m) => !found.includes(m)).join(', ')}: not a dev-harness build`);
  } else if (!expect && found.length > 0) {
    failed = true;
    console.error(`FAILED: ${what} has the dev harness (${found.join(', ')})`);
  } else {
    console.log(`ok: ${what} ${expect ? 'has' : 'has none of'} the dev harness`);
  }
}

try {
  if (exe) report(exe, marksIn(readFileSync(exe), PROGRAM_MARKS), PROGRAM_MARKS);
  if (dist) {
    const found = new Set();
    for (const file of files(dist)) for (const m of marksIn(readFileSync(file), PAGE_MARKS)) found.add(m);
    report(dist, [...found], PAGE_MARKS);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
}
process.exit(failed ? 1 : 0);
