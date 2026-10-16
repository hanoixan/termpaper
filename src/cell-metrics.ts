import type { Terminal } from '@xterm/xterm';

export interface CellSize {
  width: number;
  height: number;
}

/**
 * The cell size in CSS pixels. xterm.js 5.5 exposes it only through its
 * private render service, so this is the one place that reads it.
 */
export function cellMetrics(terminal: Terminal): CellSize | null {
  const cell = (terminal as any)?._core?._renderService?.dimensions?.css?.cell;
  return cell && cell.width > 0 && cell.height > 0 ? { width: cell.width, height: cell.height } : null;
}
