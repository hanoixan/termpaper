import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Load fixtures/1338/<name>.json. */
export function loadVectors<T>(name: string): T {
  const path = resolve(__dirname, '..', '..', 'fixtures', '1338', `${name}.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
