import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Load spec/vectors/<name>.json. */
export function loadVectors<T>(name: string): T {
  const path = resolve(__dirname, '..', '..', 'spec', 'vectors', `${name}.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
