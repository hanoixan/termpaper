/**
 * The scenes a run takes, in the suite's order, from a comma-separated list
 * (TERMPAPER_SELFTEST_SCENES): the scenes it names, or all of them when it
 * names none, less those it names with a leading minus ("-audioUnlock").
 */
export function selectScenes<T extends { name: string }>(scenes: T[], list: string | null): T[] {
  const entries = (list ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  const skipped = entries.filter((n) => n.startsWith('-')).map((n) => n.slice(1).trim());
  const names = entries.filter((n) => !n.startsWith('-'));
  const unknown = [...names, ...skipped].filter((n) => !scenes.some((s) => s.name === n));
  if (unknown.length) throw new Error(`no scene named ${unknown.join(', ')}`);
  return scenes.filter((s) => (names.length === 0 || names.includes(s.name)) && !skipped.includes(s.name));
}
