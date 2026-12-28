// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/headless';
import { isTerminalReply } from '../src/terminal-replies';

/** What xterm sends back for `query`. */
async function replyTo(query: string): Promise<string> {
  const t = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  let sent = '';
  t.onData((d) => { sent += d; });
  await new Promise<void>((done) => t.write(query, done));
  t.dispose();
  return sent;
}

describe('isTerminalReply', () => {
  it("takes xterm's own answers to a program's queries", async () => {
    for (const query of ['\x1b[6n', '\x1b[?6n', '\x1b[5n', '\x1b[c', '\x1b[>c', '\x1b[?25$p', '\x1b[4$p', '\x1b[18t', '\x1b]10;?\x07', '\x1bP$qm\x1b\\']) {
      const reply = await replyTo(query);
      if (!reply) continue;
      expect(isTerminalReply(reply), JSON.stringify(reply)).toBe(true);
    }
    expect(isTerminalReply('\x1b[33;19R')).toBe(true);
  });

  it('leaves typed text, keys, pastes and focus reports alone', () => {
    for (const typed of ['a', 'ls\r', '\x1b', '\x1b[A', '\x1b[1;5A', '\x1b[15~', '\x1bOP', '\x1b[200~\x1b[1;1R\x1b[201~', '\x1b[I', '\x1b[O', '\x1b[<0;3;4M', '33;19R']) {
      expect(isTerminalReply(typed), JSON.stringify(typed)).toBe(false);
    }
  });
});
