// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
// @ts-expect-error A plain script of the release's, with no types.
import { releaseUrl, withPlatform } from '../scripts/release/latest-json.mjs';

describe('scripts/release/latest-json.mjs, the updater\'s latest.json', () => {
  const windows = { version: '0.2.0', notes: 'n', date: '2026-11-19T00:00:00Z', platform: 'windows-x86_64', signature: 'sig\n', url: 'u' };

  it('gives a platform its signature and the release asset\'s URL', () => {
    expect(withPlatform(null, windows)).toEqual({
      version: '0.2.0',
      notes: 'n',
      pub_date: '2026-11-19T00:00:00Z',
      platforms: { 'windows-x86_64': { signature: 'sig', url: 'u' } },
    });
    expect(releaseUrl('hanoixan/Termpaper', '0.2.0', 'Termpaper_0.2.0_x64-setup.exe'))
      .toBe('https://github.com/hanoixan/Termpaper/releases/download/v0.2.0/Termpaper_0.2.0_x64-setup.exe');
    expect(releaseUrl('o/r', '1.0.0', 'Termpaper Install Test_1.0.0_x64-setup.exe')).toBe('https://github.com/o/r/releases/download/v1.0.0/Termpaper.Install.Test_1.0.0_x64-setup.exe');
  });

  it('keeps the other platforms of the same version, and none of another', () => {
    const first = withPlatform(null, windows);
    const both = withPlatform(first, { ...windows, notes: undefined, date: 'later', platform: 'linux-x86_64', signature: 's2', url: 'u2' });
    expect(Object.keys(both.platforms)).toEqual(['windows-x86_64', 'linux-x86_64']);
    expect(both.notes).toBe('n');
    expect(both.pub_date).toBe('2026-11-19T00:00:00Z');
    const next = withPlatform(both, { ...windows, version: '0.3.0' });
    expect(Object.keys(next.platforms)).toEqual(['windows-x86_64']);
  });
});

describe('scripts/release/serve-updates.mjs, the updater test\'s server', () => {
  it('serves only plain files of its folder', async () => {
    // @ts-expect-error A plain script of the release's, with no types.
    const { fileFor } = await import('../scripts/release/serve-updates.mjs');
    const dir = resolve(__dirname, '../scripts/release');
    expect(fileFor(dir, '/latest-json.mjs')).toBe(resolve(dir, 'latest-json.mjs'));
    expect(fileFor(dir, '/latest-json.mjs?x=1')).toBe(resolve(dir, 'latest-json.mjs'));
    for (const bad of ['/', '/missing.json', '/../release/latest-json.mjs', '/..%2Fpackage.json', '/%2e%2e%5cpackage.json', '/.hidden', '/C:%5CWindows%5Cwin.ini', '/%E0%A4%A']) {
      expect(fileFor(dir, bad), bad).toBeNull();
    }
  });
});
