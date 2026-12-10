/**
 * Experimental features (reference/designs/feature-flags.md). A feature declares itself experimental once, in
 * src-tauri/contract.json's experimental.flags (EXPERIMENTAL_FLAGS here, crate::contract in Rust): its id,
 * label, one-line description and the sides that read it. It is off until settings.json's `experimental`
 * section has it true (`experimental.<id>`), and Settings lists it in its Experimental section.
 *
 * What a run has is read once, as Termpaper starts (src-tauri/src/experimental.rs), and every window takes it
 * from window_platform (`freezeExperimental`, window/chrome.ts): a change in the file or the panel takes effect at the
 * next start. A gated feature with its flag off is absent (no menu items, keys, commands or settings rows):
 * it asks `isExperimentalEnabled` before it adds any of them.
 */
import { EXPERIMENTAL_FLAGS, type ExperimentalFlag, type ExperimentalId } from './generated/contract';
import { log } from './log';

/** The flags declared: contract.json's, or the tests' own. */
let registry: readonly ExperimentalFlag[] = EXPERIMENTAL_FLAGS;

/** The run's values, by id, once frozen. */
let frozen: Readonly<Record<string, boolean>> | null = null;

/** The experimental features declared, in contract.json's order. */
export function experimentalFlags(): readonly ExperimentalFlag[] {
  return registry;
}

/**
 * Takes the run's values (window_platform's `experimental`: settings.json's at the start), once: a later
 * call is ignored, so the answers stay the run's. Only the declared flags are taken, each on only for true.
 */
export function freezeExperimental(values: unknown): void {
  if (frozen) return;
  const given = values && typeof values === 'object' && !Array.isArray(values) ? (values as Record<string, unknown>) : {};
  const out: Record<string, boolean> = {};
  for (const flag of registry) out[flag.id] = given[flag.id] === true;
  frozen = out;
  const on = Object.keys(out).filter((id) => out[id]);
  if (on.length) log.info('experimental', `on for this run: ${on.join(', ')}`);
}

/** Whether the experimental feature `id` is on for this run: false until frozen, and for an id not declared. @internal Exported for its tests. */
export function isExperimentalEnabled(id: ExperimentalId): boolean {
  return frozen?.[id] === true;
}

/** Every declared flag at its default (off): what settings.json's experimental section holds at first. */
export function experimentalDefaults(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const flag of registry) out[flag.id] = false;
  return out;
}

/**
 * settings.json's experimental section as the settings keep it: each declared flag a boolean (its default
 * where absent or of another type), and every other id kept as it was, so a save writes it back (a flag of
 * another version, or one since removed), though nothing reads it.
 */
export function parseExperimental(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  for (const flag of registry) if (typeof out[flag.id] !== 'boolean') out[flag.id] = false;
  return out;
}

/** @internal The tests' own flags (none ships for them); null for contract.json's again. */
export function setExperimentalFlagsForTests(flags: readonly ExperimentalFlag[] | null): void {
  registry = flags ?? EXPERIMENTAL_FLAGS;
}

/** @internal Forgets the run's values, for the next test. */
export function resetExperimentalForTests(): void {
  frozen = null;
}
