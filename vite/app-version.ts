import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** package.json's version: the app's (tests/app-version.test.ts checks tauri.conf.json and Cargo.toml match it). */
export function appVersion(): string {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { version: string };
  return pkg.version;
}
