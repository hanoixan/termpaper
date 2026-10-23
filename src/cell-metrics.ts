import type { Terminal } from '@xterm/xterm';

export interface CellSize {
  width: number;
  height: number;
}

/** The cell size in CSS pixels (vendored xterm's cellSize, patch 20), or null before it is measured. */
export function cellMetrics(terminal: Terminal): CellSize | null {
  const cell = terminal.cellSize()?.css;
  return cell && cell.width > 0 && cell.height > 0 ? { width: cell.width, height: cell.height } : null;
}
