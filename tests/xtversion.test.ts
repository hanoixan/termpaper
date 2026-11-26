import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { answerXtversion, XTVERSION_NAME } from '../src/xtversion';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

/** A pane's terminal with XTVERSION answered: every answer, xterm's own (onData) and XTVERSION's. */
function pane() {
  const terminal = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
  const replies: string[] = [];
  terminal.onData((d) => replies.push(d));
  const handler = answerXtversion(terminal, (d) => replies.push(d));
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  return { terminal, replies, write, handler };
}

describe("the terminal's identity, as programs ask for it", () => {
  it('XTVERSION names Termpaper and its version, never xterm.js or another terminal', async () => {
    expect(XTVERSION_NAME).toBe(`Termpaper ${pkg.version}`);
    const t = pane();
    await t.write('\x1b[>q\x1b[>0q');
    const answer = `\x1bP>|Termpaper ${pkg.version}\x1b\\`;
    expect(t.replies).toEqual([answer, answer]);
  });

  it('XTVERSION with another parameter is not answered; disposed, nothing is', async () => {
    const t = pane();
    await t.write('\x1b[>1q');
    expect(t.replies).toEqual([]);
    t.handler.dispose();
    await t.write('\x1b[>q');
    expect(t.replies).toEqual([]);
  });

  it("the device attributes are xterm's: DA1 (Claude Code's flush after its queries) and DA2", async () => {
    const t = pane();
    await t.write('\x1b[c\x1b[0c\x1b[>c\x1b[>0c');
    expect(t.replies).toEqual(['\x1b[?1;2c', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[>0;276;0c']);
  });

  it("the version is the app's everywhere it is written (package.json, tauri.conf.json, Cargo.toml)", () => {
    const tauri = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')) as { version: string };
    const cargo = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync('src-tauri/Cargo.toml', 'utf8'))?.[1];
    expect(tauri.version).toBe(pkg.version);
    expect(cargo).toBe(pkg.version);
  });
});
