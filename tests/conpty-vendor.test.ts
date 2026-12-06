// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The vendored ConPTY binaries must be the exact files from the pinned NuGet
// package; their README records each file's SHA-256.
const dir = join(__dirname, '..', 'src-tauri', 'conpty');

describe('vendored ConPTY', () => {
  const readme = readFileSync(join(dir, 'README.md'), 'utf8');

  for (const file of ['x64/conpty.dll', 'x64/OpenConsole.exe']) {
    it(`${file} matches the SHA-256 in the README`, () => {
      const row = readme.split('\n').find((line) => line.includes(`\`${file}\``));
      expect(row, `README has no row for ${file}`).toBeDefined();
      const recorded = row!.match(/\b[0-9a-f]{64}\b/)?.[0];
      expect(recorded, `README row for ${file} has no SHA-256`).toBeDefined();
      const actual = createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');
      expect(actual).toBe(recorded);
    });
  }

  it('names the package and version', () => {
    expect(readme).toContain('Microsoft.Windows.Console.ConPTY');
    expect(readme).toContain('1.25.260930003');
  });
});

describe('ConPTY bundling', () => {
  // tauri-build copies bundle.resources next to the exe in target/<profile>, and
  // the Windows installers put them in the install folder: the exe's folder,
  // where LoadLibraryW("conpty.dll") looks first.
  const confPath = join(__dirname, '..', 'src-tauri', 'tauri.windows.conf.json');

  it('maps both files to the folder root on Windows', () => {
    const conf = JSON.parse(readFileSync(confPath, 'utf8'));
    // Among the others (the shipped shells file: tests/shells-file.test.ts).
    expect(conf.bundle.resources).toMatchObject({
      'conpty/x64/conpty.dll': 'conpty.dll',
      'conpty/x64/OpenConsole.exe': 'OpenConsole.exe',
    });
  });
});
