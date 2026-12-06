// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import { restoredScrollback } from '../src/scrollback';
import { parseSettings } from '../src/settings';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));

function lines(term: Terminal): string[] {
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let i = 0; i < buf.length; i++) out.push(buf.getLine(i)!.translateToString(true));
  return out;
}

describe('restoredScrollback', () => {
  // The inbox ConPTY's first output in a pane, as captured from cmd.exe: a
  // repaint of every row from the cursor down, then home, then the banner.
  // (The bundled ConPTY does not repaint; this is the fallback's case.)
  const conptyStart = (rows: number) => '\x1b[?25l\x1b[m' + '\x1b[K\r\n'.repeat(rows - 1) + '\x1b[K\x1b[H\x1b[?25hMicrosoft Windows\r\n';

  async function restoreInto(rows: number, resizeTo: number | null) {
    const old = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
    const serializer = new SerializeAddon();
    old.loadAddon(serializer as any);
    await write(old, 'first line\r\n\x1b[31mred line\x1b[0m\r\nPS C:\> ');
    const saved = serializer.serialize({ scrollback: 5000, excludeModes: true, excludeAltBuffer: true });

    const fresh = new Terminal({ cols: 40, rows, allowProposedApi: true });
    await write(fresh, restoredScrollback(saved));
    if (resizeTo) fresh.resize(40, resizeTo);
    await write(fresh, conptyStart(fresh.rows));
    return fresh;
  }

  for (const [label, rows, resizeTo] of [['as created', 8, null], ['after the pane grows', 8, 12], ['after it shrinks', 12, 6]] as const) {
    it(`keeps the history, with colour, above the new shell ${label}`, async () => {
      const fresh = await restoreInto(rows, resizeTo);
      const all = lines(fresh);
      const first = all.indexOf('first line');
      const marker = all.findIndex((l) => l.includes('restored'));
      expect(first).toBeGreaterThanOrEqual(0);
      expect(all[first + 1]).toBe('red line');
      expect(marker).toBeGreaterThan(first + 1);
      const buf = fresh.buffer.active;
      // The history sits above the new shell's screen, which starts with its banner.
      expect(marker).toBeLessThan(buf.baseY);
      expect(buf.getLine(buf.baseY)!.translateToString(true)).toBe('Microsoft Windows');
      expect(buf.getLine(first + 1)!.getCell(0)!.getFgColor()).toBe(1);
    });
  }
});

describe('parseSettings', () => {
  it('shows the launch window by default and drops the old retain-positions key', () => {
    const s = parseSettings(JSON.stringify({ retainWindowPositions: false, fontSize: 16 }));
    expect(s.showLaunchWindow).toBe(true);
    expect(s.defaultShell).toBe('');
    expect(s.fontSize).toBe(16);
    expect('retainWindowPositions' in s).toBe(false);
    expect(s.paneBarTextSizePt).toBe(9);
    expect(s.paneHeaderHoverOnly).toBe(false);
  });

  it('moves restoring turned off (the old restoreSession) to the launch window off, once', () => {
    expect(parseSettings(JSON.stringify({ restoreSession: false })).showLaunchWindow).toBe(false);
    expect(parseSettings(JSON.stringify({ restoreSession: true })).showLaunchWindow).toBe(true);
    expect(parseSettings(JSON.stringify({ restoreSession: false, showLaunchWindow: true })).showLaunchWindow).toBe(true);
    expect('restoreSession' in parseSettings(JSON.stringify({ restoreSession: false }))).toBe(false);
  });

  it('ignores values of the wrong type', () => {
    expect(parseSettings(JSON.stringify({ paneBarTextSizePt: 'big' })).paneBarTextSizePt).toBe(9);
  });

  it('throws on a file that is not a JSON object, so a half-typed edit is not applied', () => {
    expect(() => parseSettings('{ "fontSize": ')).toThrow();
    expect(() => parseSettings('[]')).toThrow();
  });
});
