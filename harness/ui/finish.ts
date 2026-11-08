/**
 * Whether Finish may end the run now (ui/main.ts). What is still in flight holds it back, said in the
 * window: a restart of Termpaper, a step running or an answer being taken. Steps not answered are named
 * once, and a second press with the same ones open finishes without them.
 */

interface Pending {
  /** Termpaper is being restarted. */
  restarting: boolean;
  /** The steps running, or whose answer is being taken. */
  busy: string[];
  /** The steps not answered. */
  open: string[];
  /** The unanswered steps the last press named ('' if none). */
  named: string;
}

type Decision = { finish: true } | { finish: false; say: string; named: string };

export function decide(p: Pending): Decision {
  if (p.restarting) return { finish: false, say: 'Termpaper is restarting. Finish once it is back.', named: p.named };
  if (p.busy.length) return { finish: false, say: `Still in progress: ${p.busy.join(', ')}. Finish once it is done.`, named: p.named };
  const open = p.open.join(', ');
  if (open && open !== p.named) {
    return { finish: false, say: `Not answered yet: ${open}. Press Finish again to finish without them.`, named: open };
  }
  return { finish: true };
}
