// ESLint, run by `npm run lint` (with knip) and scripts/ci.ps1. Type-aware: the rules read the types
// through tsconfig.json's project. Only the promise rules for now; typescript-eslint's recommended sets
// find about 1,400 things in this tree (reference/designs/sub-project-d-backlog.md).
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['vendor/**', 'node_modules/**', 'dist/**', 'src-tauri/**', 'tmp/**', '.worktrees/**', 'target-rel/**', '**/out/**'] },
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
    // The contract with the Rust side (src-tauri/contract.json), held by the code rather than by tests
    // that read the source.
    files: ['src/**/*.ts'],
    ignores: ['src/invoke.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{
          name: '@tauri-apps/api/core',
          importNames: ['invoke'],
          message: "Use src/invoke.ts's invoke: it takes only the commands the Rust side registers (src-tauri/contract.json).",
        }],
      }],
      'no-restricted-syntax': ['error', {
        selector: 'NewExpression[callee.name="WebviewWindow"]:not([arguments.1.callee.name="newWindowOptions"])',
        message: "Open windows with newWindowOptions (window-options.ts): every window needs the shared browser arguments, and a self-test run's must not take the focus.",
      }],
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
