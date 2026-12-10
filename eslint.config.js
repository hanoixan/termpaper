// ESLint, run by `npm run lint` (with knip) and scripts/ci.ps1. Type-aware: the rules read the types
// through tsconfig.json's project. Only the promise rules for now; typescript-eslint's recommended sets
// find about 1,400 things in this tree (reference/designs/sub-project-d-backlog.md).
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['vendor/**', 'node_modules/**', 'dist/**', 'dist-dev-harness/**', 'harness/dist/**', 'harness/target/**', 'harness/src-tauri/**', 'src-tauri/**', 'tmp/**', '.worktrees/**', '.claude/**', 'target-rel/**', '**/out/**'] },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.base],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['vite/*.ts', 'harness/vite.config.ts', 'scripts/repro/*.ts'] },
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
      // A promise the app drops handles its failure (src/log.ts): `void` does not, so it is not enough here.
      // (The tests' `void` marks a call that settles later, which the test does not need.)
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
      // Warnings and errors go to the app log (src/log.ts), which a release build has; console.log is the
      // self-test's report, console.debug a dev build's detail.
      'no-console': ['error', { allow: ['log', 'debug'] }],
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
      }, {
        selector: 'CallExpression[callee.property.name=/^(isMaximized|maximize|unmaximize|toggleMaximize)$/][callee.object.type!="ThisExpression"]',
        message: "Use the window_is_maximized and window_set_maximized commands: on macOS the window's own take the keyboard from the page until the next click (lib.rs, keeping_keyboard).",
      }, {
        // navigator.clipboard however reached (window.navigator, globalThis.navigator, ['clipboard'], a
        // destructured { clipboard }), and execCommand's copy, cut and paste, or any not named outright.
        selector: [
          'MemberExpression[property.name="clipboard"][object.name="navigator"]',
          'MemberExpression[property.name="clipboard"][object.property.name="navigator"]',
          'MemberExpression[computed=true][property.value="clipboard"]',
          'VariableDeclarator[init.name="navigator"] > ObjectPattern > Property[key.name="clipboard"]',
          'VariableDeclarator[init.property.name="navigator"] > ObjectPattern > Property[key.name="clipboard"]',
          'CallExpression[callee.property.name="execCommand"][arguments.0.value=/^(paste|copy|cut)$/i]',
          'CallExpression[callee.property.name="execCommand"][arguments.0.type!="Literal"]',
        ].join(', '),
        message: "Use src/clipboard.ts: the engine's clipboard API asks for a permission in the engine's own prompt (reference/designs/no-browser-surface.md).",
      }],
    },
  },
  {
    // The page runtime runs in each page's frame, not in the app: the app log is not there, so its
    // console is the page's own.
    files: ['src/protocol/runtime/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
);
