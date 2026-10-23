// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { FNV_BASIS, fnvHex, fnvUpdate } from '../../src/protocol/fnv';
import { LAPSE_MS, randomShortId, ScopeRegistry, ShortIdSource } from '../../src/protocol/scopes';
import { countingShortIds } from '../../src/protocol/scopes';

/** Short ids 1, 2, 3 … unless a test asks for the real, random ones. */
function registry(consent: 'y' | 'n' | 'p' = 'y', shortIds: ShortIdSource = countingShortIds()) {
  const ended = vi.fn();
  return { reg: new ScopeRegistry(consent, ended, shortIds), ended };
}

describe('ScopeRegistry', () => {
  it('opens a handshake scope with a fresh short id and the opening hash', () => {
    const { reg } = registry();
    const r = reg.open('4fT0bQ', true, 'sc;k=4fT0bQ;h', 0);
    expect(r.kind).toBe('opened');
    const scope = (r as { scope: any }).scope;
    expect(scope.short).toBe('1');
    expect(fnvHex(scope.hash)).toBe('9e4a65703dbef1fc');
    expect(reg.find('1')).toBe(scope);
    expect(reg.isLive(scope)).toBe(true);
  });

  it('never reuses short ids, even after a scope ends', () => {
    const { reg } = registry('y', countingShortIds('1', '1'));
    const a = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0) as any).scope;
    reg.end(a, 'ended');
    const b = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 1) as any).scope;
    expect(b.short).toBe('2');
    expect(reg.find('1')).toBeUndefined();
  });

  it('issues random short ids of 5 Base62 characters, from crypto.getRandomValues', () => {
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const { reg } = registry('y', randomShortId);
    const shorts = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const s = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', i) as any).scope.short as string;
      expect(s).toMatch(/^[0-9A-Za-z]{5}$/);
      shorts.add(s);
    }
    expect(shorts.size).toBe(2000);
    expect(spy).toHaveBeenCalled();
    // Not a counter: the first two ids are not 1 and 2, nor next to each other.
    expect([...shorts].slice(0, 2)).not.toEqual(['1', '2']);
    spy.mockRestore();
  });

  it('draws each character without bias: random bytes of 248 and up are drawn again', () => {
    let call = 0;
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView>(a: T) => {
      const bytes = new Uint8Array(a.buffer);
      bytes.fill(call++ === 0 ? 248 : 61);
      return a;
    });
    const { reg } = registry('y', randomShortId);
    expect((reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0) as any).scope.short).toBe('zzzzz');
    spy.mockRestore();
  });

  it('never issues a short id twice in the pane\'s life, whatever its source draws', () => {
    const draws = ['Ab3dE', 'Ab3dE', 'Ab3dE', 'xY9zQ'];
    const ended = vi.fn();
    const reg = new ScopeRegistry('y', ended, () => draws.shift()!);
    const a = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0) as any).scope;
    reg.end(a, 'ended');
    const b = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 1) as any).scope;
    expect([a.short, b.short]).toEqual(['Ab3dE', 'xY9zQ']);
  });

  it('refuses a handshake rather than reuse an id when its source keeps drawing issued ones', () => {
    const reg = new ScopeRegistry('y', vi.fn(), () => 'Ab3dE');
    expect(reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0).kind).toBe('opened');
    expect(reg.open('BBBBBB', true, 'sc;k=BBBBBB;h', 0).kind).toBe('refused');
  });

  it('finds output-only scopes by key, and handshake scopes only by short id', () => {
    const { reg } = registry();
    const out = (reg.open('BBBBBB', false, 'sc;k=BBBBBB', 0) as any).scope;
    reg.open('CCCCCC', true, 'sc;k=CCCCCC;h', 0);
    expect(reg.find('BBBBBB')).toBe(out);
    expect(reg.find('CCCCCC')).toBeUndefined();
    expect(reg.isLive(out)).toBe(false);
  });

  it('ends the old scope when its key opens again', () => {
    const { reg, ended } = registry();
    const a = (reg.open('AAAAAA', false, 'sc;k=AAAAAA', 0) as any).scope;
    reg.open('AAAAAA', false, 'sc;k=AAAAAA', 1);
    expect(ended).toHaveBeenCalledWith(a, 'reopened');
  });

  it('rejects malformed keys and refuses when consent is denied', () => {
    expect(registry().reg.open('abc', true, 'sc;k=abc;h', 0).kind).toBe('malformed');
    expect(registry().reg.open('ab-def', false, 'x', 0).kind).toBe('malformed');
    expect(registry('n').reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0).kind).toBe('refused');
    expect(registry('n').reg.open('AAAAAA', false, 'sc;k=AAAAAA', 0).kind).toBe('opened');
  });

  it('chains the hash for handshake scopes only', () => {
    const { reg } = registry();
    const s = (reg.open('4fT0bQ', true, 'sc;k=4fT0bQ;h', 0) as any).scope;
    reg.hash('1', 'c;k=1;i=0;h=2:PGI+aGk8L2I+');
    expect(fnvHex(s.hash)).toBe('f6b155093c63e51e');
    reg.hash('nope', 'x');
    expect(fnvHex(s.hash)).toBe('f6b155093c63e51e');
  });

  it('lapses after LAPSE_MS without a heartbeat', () => {
    const { reg, ended } = registry();
    const s = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0) as any).scope;
    expect(reg.nextDeadline()).toBe(LAPSE_MS);
    reg.heartbeat('1', 5000);
    reg.expire(LAPSE_MS + 1);
    expect(ended).not.toHaveBeenCalled();
    reg.expire(5000 + LAPSE_MS);
    expect(ended).toHaveBeenCalledWith(s, 'lapsed');
    expect(reg.heartbeat('1', 20000)).toBeUndefined();
  });

  it('lapses handshake scopes when the foreground process group changes', () => {
    const { reg, ended } = registry();
    reg.setForeground(100);
    const s = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0) as any).scope;
    expect(s.foreground).toBe(100);
    reg.setForeground(100);
    expect(ended).not.toHaveBeenCalled();
    reg.setForeground(200);
    expect(ended).toHaveBeenCalledWith(s, 'lapsed');
  });

  it('ends every scope on endAll', () => {
    const { reg, ended } = registry();
    reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0);
    reg.open('BBBBBB', false, 'sc;k=BBBBBB', 0);
    reg.endAll('exited');
    expect(ended).toHaveBeenCalledTimes(2);
    expect(reg.nextDeadline()).toBeUndefined();
  });

  it('keeps the hash state independent per scope', () => {
    const { reg } = registry();
    const a = (reg.open('AAAAAA', true, 'sc;k=AAAAAA;h', 0) as any).scope;
    expect(a.hash).toEqual(fnvUpdate(FNV_BASIS, 'sc;k=AAAAAA;h'));
  });
  it('ends armed output-only scopes at a prompt mark, and leaves handshake and unarmed ones (spec 1.3)', () => {
    const { reg, ended } = registry();
    const armed = (reg.open('AAAAAA', false, 'sc;k=AAAAAA', 0) as any).scope;
    const unarmed = (reg.open('BBBBBB', false, 'sc;k=BBBBBB', 0) as any).scope;
    const live = (reg.open('CCCCCC', true, 'sc;k=CCCCCC;h', 0) as any).scope;
    reg.arm(armed);
    reg.arm(live);
    reg.promptMark();
    expect(ended.mock.calls).toEqual([[armed, 'prompt']]);
    expect(reg.find('BBBBBB')).toBe(unarmed);
    expect(reg.isLive(live)).toBe(true);
  });
});
