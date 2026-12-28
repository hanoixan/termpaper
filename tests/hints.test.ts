// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { findHints, hintLabels, resolvePath, fileUrl, previewKind, editorUrl, parseHintPatterns } from '../src/hints/patterns';

const kinds = (rows: string[]) => findHints(rows).map((m) => [m.kind, m.text]);

describe('what hints find', () => {
  it('finds URLs, emails, file:line, paths, hashes and IPs, each once', () => {
    expect(kinds(['see https://example.com/a?b=1, then mail me@ex.org'])).toEqual([['url', 'https://example.com/a?b=1'], ['email', 'me@ex.org']]);
    expect(kinds(['src/main.ts:12:5: error'])).toEqual([['fileLine', 'src/main.ts:12:5']]);
    expect(kinds(['open ./docs/readme.md or C:\\Users\\me\\a.png'])).toEqual([['path', './docs/readme.md'], ['path', 'C:\\Users\\me\\a.png']]);
    expect(kinds(['commit 3f2d2e61 by 10.0.0.12:8080'])).toEqual([['hash', '3f2d2e61'], ['ip', '10.0.0.12:8080']]);
  });

  it('leaves out plain words and numbers that look like hashes', () => {
    expect(kinds(['deadbeef 12345678 facade'])).toEqual([]);
  });

  it('finds the user\'s patterns first, with their action', () => {
    const user = parseHintPatterns([{ pattern: 'JIRA-\\d+', action: 'copy' }, { pattern: '(', action: 'copy' }, { pattern: 'x', action: 'run' }]);
    expect(user).toEqual([{ pattern: 'JIRA-\\d+', action: 'copy' }]);
    expect(findHints(['fixes JIRA-42 at https://x.io'], user).map((m) => [m.kind, m.text, m.action]))
      .toEqual([['user', 'JIRA-42', 'copy'], ['url', 'https://x.io', 'open']]);
  });

  it('takes a drive only as a single letter before :/ or :\\', () => {
    expect(kinds(['Fux:/mnt/'])).not.toContainEqual(['path', 'x:/mnt/']);
    expect(kinds(['Fux:/mnt/']).some(([, text]) => text!.startsWith('x:'))).toBe(false);
    expect(kinds(['Fux:/a/b.rs:3']).some(([, text]) => text!.startsWith('x:'))).toBe(false);
    expect(kinds(['open C:/Users/x'])).toContainEqual(['path', 'C:/Users/x']);
    expect(kinds(['(D:\\src\\a.ts:4)'])).toContainEqual(['fileLine', 'D:\\src\\a.ts:4']);
  });

  it('gives positions in the view and reads file:line', () => {
    const [m] = findHints(['', '  lib/x.rs:7']);
    expect(m).toMatchObject({ row: 1, col: 2, length: 10, file: { path: 'lib/x.rs', line: 7, col: null } });
  });

  it('finds a match a wrapped line splits, at the row and column it starts', () => {
    // A 10-column view: the path runs on from row 1 into row 2, which the terminal marks as wrapped.
    const rows = ['see /tmp/a', 'b/c.txt ok', 'next'];
    const found = findHints(rows, [], { wrapped: [false, true, false], cols: 10 });
    const path = found.find((h) => h.kind === 'path')!;
    expect(path).toMatchObject({ text: '/tmp/ab/c.txt', row: 0, col: 4, length: 13 });
    const ok = findHints(['x', 'see https://example.com/a'], [], { wrapped: [false, false], cols: 40 });
    expect(ok.find((h) => h.kind === 'url')).toMatchObject({ row: 1, col: 4 });
  });
});

describe('hint labels and actions', () => {
  it('labels with one letter while they fit, else two for all', () => {
    expect(hintLabels(3)).toEqual(['a', 's', 'd']);
    const many = hintLabels(30);
    expect(many.every((l) => l.length === 2)).toBe(true);
    expect(new Set(many).size).toBe(30);
  });

  it('resolves paths against the pane\'s folder and home', () => {
    expect(resolvePath('./a.txt', '/home/u/p', '/home/u')).toBe('/home/u/p/a.txt');
    expect(resolvePath('b\\c.md', 'C:\\work', null)).toBe('C:\\work\\b\\c.md');
    expect(resolvePath('~/x', null, '/home/u')).toBe('/home/u/x');
    expect(resolvePath('/etc/hosts', null, null)).toBe('/etc/hosts');
    expect(resolvePath('rel', null, null)).toBeNull();
  });

  it('makes file URLs, preview kinds and editor URLs', () => {
    expect(fileUrl('C:\\a b\\c#1.md')).toBe('file:///C:/a%20b/c%231.md');
    expect(fileUrl('/tmp/x.png')).toBe('file:///tmp/x.png');
    expect(previewKind('x.PNG')).toBe('image');
    expect(previewKind('notes.md')).toBe('text');
    expect(previewKind('a.exe')).toBeNull();
    expect(editorUrl('vscode://file/{file}:{line}:{col}', 'C:\\a\\b.ts', 3, null)).toBe('vscode://file/C:/a/b.ts:3:1');
  });
});
