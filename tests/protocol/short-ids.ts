import type { ShortIdSource } from '../../src/protocol/scopes';
import { encodeBase62 } from '../../src/protocol/base62';

/**
 * A short id source for tests that name scopes by fixed ids: the given ids in order, then 1, 2, 3 …
 * in Base62. Termpaper itself issues random ids (randomShortId); this one stands in for its draws.
 */
export function countingShortIds(...ids: string[]): ShortIdSource {
  let n = 0;
  return () => ids.shift() ?? encodeBase62(++n);
}
