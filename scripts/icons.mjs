// Makes every icon of the app from the art: `npm run icons`.
//
// Two art files: art/termpaper_icon.png (no background) for Windows and Linux, and
// art/termpaper_icon_macos.png (on its dark rounded tile, as macOS icons are drawn) for macOS.
//
// Tauri's icon command scales each art file to each size (Lanczos3, up to 1024 px for macOS's largest),
// and the desktop's icons are kept in src-tauri/icons:
// - from art/termpaper_icon.png: the Windows .ico (the executable, its windows and the taskbar) and the
//   PNGs (each window's icon on Linux, and the Linux bundles);
// - from art/termpaper_icon_macos.png: the macOS .icns (the app bundle) and icon-macos.png, the 512 px
//   Dock icon a release binary run from outside a bundle sets (src-tauri/src/lib.rs, dock_icon).
// Its mobile and Windows Store icons are left out. A larger art file (1024 px square or more) put in
// place and this run again sharpens every icon made from it.
//
// The PNGs and the .ico come out the same, byte for byte, from the same art; the .icns does not (Tauri
// writes its entries in no fixed order). So the .icns is replaced only when the macOS art changed: each
// art file's SHA-256 is kept beside the icons (src-tauri/icons/.art-sha256, one `<hash>  <art path>`
// line each), and a run on the same macOS art leaves the committed .icns as it is.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run } from '@tauri-apps/cli';

const repo = resolve(import.meta.dirname, '..');
const icons = join(repo, 'src-tauri', 'icons');
const ART_HASH = join(icons, '.art-sha256');
const ART = 'art/termpaper_icon.png';
const MAC_ART = 'art/termpaper_icon_macos.png';
/** From ART: everything but the macOS icons. */
const KEPT = ['32x32.png', '64x64.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico'];

const hashOf = (path) => createHash('sha256').update(readFileSync(join(repo, path))).digest('hex');
const hashes = { [ART]: hashOf(ART), [MAC_ART]: hashOf(MAC_ART) };

/** The hashes the last run recorded, by art path. */
const recorded = {};
if (existsSync(ART_HASH)) {
  for (const line of readFileSync(ART_HASH, 'utf8').split('\n')) {
    const [hash, path] = line.trim().split(/\s+/);
    if (hash && path) recorded[path] = hash;
  }
}
const sameMacArt = recorded[MAC_ART] === hashes[MAC_ART] && existsSync(join(icons, 'icon.icns'));

/** Run Tauri's icon command on `art` and hand its output folder to `use`. */
async function made(art, use) {
  const out = mkdtempSync(join(tmpdir(), 'termpaper-icons-'));
  try {
    await run(['icon', join(repo, art), '--output', out], 'tauri');
    use(out);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

await made(ART, (out) => {
  for (const name of KEPT) copyFileSync(join(out, name), join(icons, name));
});
await made(MAC_ART, (out) => {
  copyFileSync(join(out, 'icon.png'), join(icons, 'icon-macos.png'));
  if (!sameMacArt) copyFileSync(join(out, 'icon.icns'), join(icons, 'icon.icns'));
});
writeFileSync(ART_HASH, `${hashes[ART]}  ${ART}\n${hashes[MAC_ART]}  ${MAC_ART}\n`);
console.log(`src-tauri/icons: ${KEPT.join(', ')} from ${ART}; icon-macos.png${sameMacArt ? '' : ', icon.icns'} from ${MAC_ART}${sameMacArt ? ' (the macOS art is unchanged: icon.icns kept)' : ''}`);
