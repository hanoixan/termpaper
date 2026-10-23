// ESLint, run by `npm run lint` (with knip) and scripts/ci.ps1. Type-aware: the rules read the types
// through tsconfig.json's project. Only the promise rules for now; typescript-eslint's recommended sets
// find about 1,400 things in this tree (reference/designs/sub-project-d-backlog.md).
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['vendor/**', 'node_modules/**', 'dist/**', 'src-tauri/**', 'tmp/**', '**/out/**'] },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.base],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['vite/*.ts', 'e2e/*.ts'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    // The baseline: promises these files drop without handling a failure, kept as warnings until
    // frontend logging gives them somewhere to go (reference/designs/sub-project-d-backlog.md).
    // A file leaves this list once it has none.
    files: ['src/main.ts', 'src/preset-ui.ts', 'src/settings-panel.ts', 'src/split-view.ts', 'src/tab-manager.ts', 'src/window-session.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-misused-promises': 'warn',
    },
  },
);
