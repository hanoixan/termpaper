import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';
import { xtermAlias } from './xterm-alias';
import { appVersion } from './app-version';
import { runtimeString } from './runtime-string';

// The protocol tests read the RFC and its vectors from the spec/ submodule (termpaper-rfc).
if (!existsSync(resolve(__dirname, '..', 'spec', 'vectors', 'wire.json'))) {
  throw new Error('spec/ (the termpaper-rfc submodule) is not checked out: run git submodule update --init');
}

export default defineConfig({
  resolve: { alias: xtermAlias },
  plugins: [runtimeString()],
  define: { __DEV_HARNESS__: 'false', __APP_VERSION__: JSON.stringify(appVersion()) },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    // Agent worktrees hold other branches' copies of the tests.
    exclude: [...configDefaults.exclude, '.worktrees/**', '.claude/**'],
    // jsdom's gaps stubbed, and console output failing the test that made it.
    setupFiles: ['tests/setup.ts'],
    passWithNoTests: true,
  },
});
