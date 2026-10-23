import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { Command } from './generated/contract';

/** Tauri invoke's arguments after the command: the args and the options, as given (none are added). */
type InvokeRest = Parameters<typeof tauriInvoke> extends [string, ...infer Rest] ? Rest : never;

/**
 * Tauri's invoke, for the commands the Rust side registers only (src-tauri/contract.json, which a Rust
 * test holds lib.rs's handlers to). The app calls commands through this, never through
 * @tauri-apps/api/core itself (eslint.config.js).
 */
export function invoke<T>(cmd: Command, ...rest: InvokeRest): Promise<T> {
  return tauriInvoke<T>(cmd, ...rest);
}
