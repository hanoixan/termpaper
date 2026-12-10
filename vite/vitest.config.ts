import { configDefaults, defineConfig } from 'vitest/config';
import { xtermAlias } from './xterm-alias';
import { appVersion } from './app-version';
import { runtimeString } from './runtime-string';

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
