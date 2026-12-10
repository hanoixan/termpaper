/** Settings' Advanced section: what termpaper.log keeps (applog.rs): warnings and errors, and with Detailed log on, what each step did. */
import type { SectionContext } from '../settings-rows';

export function buildAdvancedSection({ rows }: SectionContext): void {
  const advanced = rows.addGroup('advanced', 'Advanced');
  rows.addCheckbox(advanced, 'detailedLog', 'Detailed log (for bug reports)');
  rows.addHint(advanced, 'Off: the log keeps warnings and errors. On: what each step did too. Applies at once.');
}
