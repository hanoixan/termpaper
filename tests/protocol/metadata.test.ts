// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { metadataValues, PaneMetrics, ptyPixelSize, requestedFlags, Subscriptions } from '../../src/protocol/metadata';
import { parseBody } from '../../src/protocol/wire';

const m: PaneMetrics = { rows: 24, cols: 80, cellWidth: 8.4, cellHeight: 17, dpr: 1.25, widthPx: 672, heightPx: 408 };

describe('metadata', () => {
  it('lists requested flags in protocol order, ignoring unknown and valued keys', () => {
    const keys = parseBody('mq;h=1;cs;dpr;zz;r;c=5')!.keys;
    expect(requestedFlags(keys)).toEqual(['r', 'dpr', 'cs']);
  });

  it('formats every value', () => {
    expect(metadataValues(['wh', 'ww', 'r', 'c', 'cw', 'ch', 'dpr', 'cs'], m, 'p')).toEqual([
      ['wh', '408'], ['ww', '672'], ['r', '24'], ['c', '80'], ['cw', '8.4'], ['ch', '17'], ['dpr', '1.25'], ['cs', 'p'],
    ]);
  });

  it('rounds decimals to 3 places', () => {
    expect(metadataValues(['cw'], { ...m, cellWidth: 8.33333 }, 'y')).toEqual([['cw', '8.333']]);
  });

  it('computes the PTY pixel size in device pixels', () => {
    expect(ptyPixelSize(m)).toEqual({ pixelWidth: 840, pixelHeight: 510 });
  });

  it('subscriptions reply now, then only on change', () => {
    const subs = new Subscriptions();
    expect(subs.set('1', 'a', ['r', 'c'], m, 'y')).toEqual([['r', '24'], ['c', '80']]);
    expect(subs.changed(m, 'y')).toEqual([]);
    expect(subs.changed({ ...m, rows: 30 }, 'y')).toEqual([{ k: '1', h: 'a', values: [['r', '30'], ['c', '80']] }]);
    expect(subs.changed({ ...m, rows: 30 }, 'y')).toEqual([]);
  });

  it('cancels a subscription with no flags, and drops a scope', () => {
    const subs = new Subscriptions();
    subs.set('1', 'a', ['r'], m, 'y');
    expect(subs.set('1', 'a', [], m, 'y')).toBeNull();
    subs.set('2', 'b', ['r'], m, 'y');
    subs.dropScope('2');
    expect(subs.changed({ ...m, rows: 1 }, 'y')).toEqual([]);
  });
});
