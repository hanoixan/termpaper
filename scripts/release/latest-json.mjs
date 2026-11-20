// Writes the updater's latest.json (tauri-plugin-updater's static JSON, served from GitHub releases:
// tauri.conf.json plugins.updater.endpoints), adding one platform's bundle to what the file already has, so
// each platform's job (Windows now; Linux and macOS later) adds its own.
//
//   node scripts/release/latest-json.mjs --out <latest.json> --version <x.y.z> --platform <key>
//        --signature <bundle.sig> (--url <bundle URL> | --repo <owner/name> --file <asset name>)
//        [--notes <text>] [--date <ISO time>]
//
// <key> is the updater's platform, e.g. windows-x86_64. A file for another version is replaced, not
// added to. Exit status 0 when written, 2 on a mistake in the arguments or a missing file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The GitHub release asset's URL for `file` of release `version` (tagged v<version>). */
export function releaseUrl(repo, version, file) {
  // GitHub names an uploaded asset with its spaces as dots.
  return `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(file.replace(/ /g, '.'))}`;
}

/**
 * latest.json with `platform` given its `signature` and `url`, over `previous` (its parsed text, or null):
 * the same version keeps the other platforms, another starts afresh.
 */
export function withPlatform(previous, { version, notes, date, platform, signature, url }) {
  const same = previous && previous.version === version;
  return {
    version,
    notes: notes ?? (same ? previous.notes : '') ?? '',
    pub_date: same && previous.pub_date ? previous.pub_date : date,
    platforms: { ...(same ? previous.platforms : {}), [platform]: { signature: signature.trim(), url } },
  };
}

function main(argv) {
  const want = ['out', 'version', 'platform', 'signature'];
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!['out', 'version', 'platform', 'signature', 'url', 'repo', 'file', 'notes', 'date'].includes(key) || argv[i + 1] === undefined) {
      console.error(`latest-json: unknown or empty argument ${argv[i]}`);
      return 2;
    }
    opts[key] = argv[i + 1];
  }
  if (!opts.url && opts.repo && opts.file) opts.url = releaseUrl(opts.repo, opts.version, opts.file);
  const missing = [...want, 'url'].filter((k) => !opts[k]);
  if (missing.length) {
    console.error(`latest-json: missing --${missing.join(', --')}`);
    return 2;
  }
  if (!existsSync(opts.signature)) {
    console.error(`latest-json: no signature file ${opts.signature}`);
    return 2;
  }
  const previous = existsSync(opts.out) ? JSON.parse(readFileSync(opts.out, 'utf8')) : null;
  const json = withPlatform(previous, {
    version: opts.version,
    notes: opts.notes,
    date: opts.date ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    platform: opts.platform,
    signature: readFileSync(opts.signature, 'utf8'),
    url: opts.url,
  });
  writeFileSync(opts.out, `${JSON.stringify(json, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exit(main(process.argv.slice(2)));
