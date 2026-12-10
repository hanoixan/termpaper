// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fromPage, fromProgram, isReserved } from '../../src/protocol/channel';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('x channel messages (RFC 7.2)', () => {
  it('reserves every name that begins with _', () => {
    for (const name of ['_', '_frame', '_audio_arm', '_nav_key', '__proto__']) expect(isReserved(name)).toBe(true);
    for (const name of ['', 'loaded', 'drop', 'a_b', ' _x']) expect(isReserved(name)).toBe(false);
  });

  it('drops a program x with a reserved name, and anything that is not a named JSON object', () => {
    for (const payload of ['{"name":"_audio_arm","data":{"fill":true}}', '{"name":"_","data":1}', 'not json', '[1]',
      'null', '"hi"', '{"name":3}', '{"data":1}']) {
      expect(fromProgram(bytes(payload))).toBeNull();
    }
    expect(fromProgram(bytes('{"name":"update","data":[1]}'))).toEqual({ name: 'update', data: [1] });
    // Only name and data go on: nothing else the program put in the object reaches the page.
    expect(fromProgram(bytes('{"name":"a","data":2,"type":"termpaper"}'))).toEqual({ name: 'a', data: 2 });
  });

  it('drops a page message with a reserved name, or one the runtime did not post', () => {
    for (const posted of [{ type: 'termpaper', name: '_render_result', data: {} }, { type: 'termpaper', name: '_focus_release' },
      { type: 'other', name: 'click' }, { type: 'termpaper', name: 7 }, null, 'click', undefined]) {
      expect(fromPage(posted)).toBeNull();
    }
    expect(fromPage({ type: 'termpaper', name: 'click', data: { x: 1 } })).toEqual({ name: 'click', data: { x: 1 } });
  });

  it("reserves @ names for the terminal's own events: no program or page sends them, but the runtime's @drop (RFC 7.2.1)", () => {
    for (const name of ['@loaded', '@drop', '@frame-error', '@x']) expect(isReserved(name)).toBe(true);
    expect(fromProgram(bytes('{"name":"@loaded","data":{}}'))).toBeNull();
    expect(fromPage({ type: 'termpaper', name: '@loaded', data: {} })).toBeNull();
    expect(fromPage({ type: 'termpaper', name: '@drop', data: { name: 'a' } })).toEqual({ name: '@drop', data: { name: 'a' } });
  });
});
