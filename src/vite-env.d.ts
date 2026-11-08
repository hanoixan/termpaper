// import.meta.env (DEV: a dev server or test run, not a release build), as Vite defines it.
/// <reference types="vite/client" />

/** A development build for the dev harness (vite/vite.config.ts, mode dev-harness); false in every other build. */
declare const __DEV_HARNESS__: boolean;
