/**
 * The scenes a run takes: all of them, or those named in a comma-separated
 * list (TERMPAPER_SELFTEST_SCENES), in the suite's order.
 */
export function selectScenes<T extends { name: string }>(scenes: T[], list: string | null): T[] {
  const names = (list ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  if (names.length === 0) return scenes;
  const unknown = names.filter((n) => !scenes.some((s) => s.name === n));
  if (unknown.length) throw new Error(`no scene named ${unknown.join(', ')}`);
  return scenes.filter((s) => names.includes(s.name));
}
