import { Consent } from './scopes';
import { KeyValue } from './wire';

export interface PaneMetrics {
  rows: number;
  cols: number;
  /** CSS pixels. */
  cellWidth: number;
  cellHeight: number;
  dpr: number;
  widthPx: number;
  heightPx: number;
}

const METADATA_FLAGS = ['wh', 'ww', 'r', 'c', 'cw', 'ch', 'dpr', 'cs'] as const;

export function requestedFlags(keys: Map<string, KeyValue>): string[] {
  return METADATA_FLAGS.filter((flag) => keys.get(flag) === true);
}

function decimal3(x: number): string {
  return String(Math.round(x * 1000) / 1000);
}

export function metadataValues(flags: readonly string[], m: PaneMetrics, consent: Consent): Array<[string, string]> {
  const values: Record<(typeof METADATA_FLAGS)[number], string> = {
    wh: String(Math.round(m.heightPx)),
    ww: String(Math.round(m.widthPx)),
    r: String(m.rows),
    c: String(m.cols),
    cw: decimal3(m.cellWidth),
    ch: decimal3(m.cellHeight),
    dpr: decimal3(m.dpr),
    cs: consent,
  };
  return flags.flatMap((flag): Array<[string, string]> => (isMetadataFlag(flag) ? [[flag, values[flag]]] : []));
}

function isMetadataFlag(flag: string): flag is (typeof METADATA_FLAGS)[number] {
  return (METADATA_FLAGS as readonly string[]).includes(flag);
}

/** RFC 5.5: columns × cw × dpr by rows × ch × dpr, rounded. */
export function ptyPixelSize(m: PaneMetrics): { pixelWidth: number; pixelHeight: number } {
  return {
    pixelWidth: Math.round(m.cols * m.cellWidth * m.dpr),
    pixelHeight: Math.round(m.rows * m.cellHeight * m.dpr),
  };
}

interface Subscription {
  flags: string[];
  last: string;
}

/** ms subscriptions of one pane, by scope k and handle (RFC 5.4). */
export class Subscriptions {
  private readonly byScope = new Map<string, Map<string, Subscription>>();

  /** Start, replace or (with no flags) cancel; returns the values to send now, or null. */
  set(k: string, h: string, flags: string[], m: PaneMetrics, consent: Consent): Array<[string, string]> | null {
    const scope = this.byScope.get(k) ?? new Map<string, Subscription>();
    if (flags.length === 0) {
      scope.delete(h);
      if (scope.size === 0) this.byScope.delete(k);
      return null;
    }
    const values = metadataValues(flags, m, consent);
    scope.set(h, { flags, last: JSON.stringify(values) });
    this.byScope.set(k, scope);
    return values;
  }

  changed(m: PaneMetrics, consent: Consent): Array<{ k: string; h: string; values: Array<[string, string]> }> {
    const out: Array<{ k: string; h: string; values: Array<[string, string]> }> = [];
    for (const [k, scope] of this.byScope) {
      for (const [h, sub] of scope) {
        const values = metadataValues(sub.flags, m, consent);
        const serial = JSON.stringify(values);
        if (serial !== sub.last) {
          sub.last = serial;
          out.push({ k, h, values });
        }
      }
    }
    return out;
  }

  /** Whether scope `k` has a subscription under handle `h`. */
  has(k: string, h: string): boolean {
    return this.byScope.get(k)?.has(h) ?? false;
  }

  /** Scope `k`'s subscriptions. */
  count(k: string): number {
    return this.byScope.get(k)?.size ?? 0;
  }

  dropScope(k: string): void {
    this.byScope.delete(k);
  }
}
