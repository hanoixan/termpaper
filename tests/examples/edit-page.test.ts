// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

// examples/pages/edit.html, run with a stand-in termpaper object: what it sends the program as the text is
// loaded, changed and saved. The program counts the text saved on each saved {ok: true} and unsaved on each
// dirty, so the page must say dirty again when the text changed while a save was on its way.
const html = readFileSync(resolve(__dirname, '../../examples/pages/edit.html'), 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

type Handler = (d: Record<string, unknown>) => void;
let sent: [string, unknown][];
let handlers: Record<string, Handler>;
let area: HTMLTextAreaElement;

function key(k: string, ctrl = false) {
  area.dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: ctrl, bubbles: true, cancelable: true }));
}
function type(text: string) {
  area.value += text;
  area.dispatchEvent(new Event('input'));
}

beforeEach(() => {
  document.body.innerHTML = html.slice(0, html.indexOf('<script>'));
  sent = [];
  handlers = {};
  const termpaper = { on: (name: string, fn: Handler) => { handlers[name] = fn; }, send: (name: string, data: unknown) => sent.push([name, data]) };
  new Function('termpaper', script)(termpaper);
  area = document.getElementById('content') as HTMLTextAreaElement;
});

describe('the edit page (examples/pages/edit.html)', () => {
  it('waits for the text, then says dirty once and sends the whole text on Ctrl+S', () => {
    expect(area.readOnly).toBe(true);
    key('s', true);
    expect(sent).toEqual([]);  // nothing to save before the text came
    handlers.load({ name: 'a.txt', text: 'one\n', new: false });
    expect(area.readOnly).toBe(false);
    type('x');
    type('y');
    expect(sent).toEqual([['dirty', {}]]);
    key('s', true);
    expect(sent[1]).toEqual(['save', { text: 'one\nxy' }]);
    handlers.saved({ ok: true, message: 'Saved a.txt: 2 lines.' });
    expect(document.getElementById('dirty')!.textContent).toBe('');
    type('z');
    expect(sent[2]).toEqual(['dirty', {}]);
  });

  it('says dirty again when the text changed while a save was on its way, or a save failed', () => {
    handlers.load({ name: 'a.txt', text: '', new: true });
    type('a');
    key('s', true);
    type('b');  // still dirty: nothing new to say yet
    expect(sent.map((s) => s[0])).toEqual(['dirty', 'save']);
    handlers.saved({ ok: true, message: 'Saved a.txt: 1 line.' });
    expect(sent.map((s) => s[0])).toEqual(['dirty', 'save', 'dirty']);
    key('s', true);
    handlers.saved({ ok: false, message: 'Could not save a.txt.' });
    expect(sent.map((s) => s[0])).toEqual(['dirty', 'save', 'dirty', 'save', 'dirty']);
    expect(document.getElementById('message')!.className).toBe('bad');
  });

  it('sends quit on Ctrl+Q and shows what the program says', () => {
    handlers.load({ name: 'a.txt', text: '', new: false });
    key('q', true);
    expect(sent).toEqual([['quit', {}]]);
    handlers.status({ message: 'Unsaved changes' });
    expect(document.getElementById('message')!.textContent).toBe('Unsaved changes');
  });
});
