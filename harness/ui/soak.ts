/**
 * The harness's window in a soak run (harness/src-tauri/src/soak/engine.rs): how far the run is, each
 * window's loop and its cycles, the last sample and the last report, and Finish, which stops the run early
 * and writes its report from what was collected. The harness goes by itself once the run has ended.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

interface Loop {
  id: string;
  title: string;
  window: string;
  ok: number;
  failed: number;
  lastError: string | null;
  current: string;
}

export interface SoakStatus {
  title: string;
  platform: string;
  runDir: string;
  phase: string;
  elapsedMin: number;
  plannedMin: number;
  sampleMin: number;
  firstReportMin: number;
  stop: { state: string; reason: string } | null;
  loops: Loop[];
  lastSample: { at: string; kind: string; quiet: boolean; procs: number; privateMb: number; rssMb: number; handles: number; idleCpuPct: number } | null;
  samples: number;
  report: { passed: boolean; provisional: boolean; at: string; path: string; findings: string[] } | null;
}

/** How many of Termpaper's log lines the footer shows (as in main.ts). */
const TAIL_LINES = 6;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const hm = (minutes: number) => {
  const m = Math.max(0, Math.round(minutes));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
};

function show(s: SoakStatus): void {
  $('progress').textContent = `${hm(s.elapsedMin)} of ${hm(s.plannedMin)}: ${s.phase}`;
  const state = s.phase === 'done' ? 'gone' : s.stop ? 'waiting' : 'connected';
  $('status').dataset.state = state;
  $('status-text').textContent = s.stop ? `Ending: ${s.stop.state} (${s.stop.reason})` : `Running; a sample every ${s.sampleMin} min, ${s.samples} so far`;
  const rows = s.loops.map((l) => {
    const li = el('li', 'step');
    const head = el('div', 'head');
    head.append(el('span', 'title', l.title), el('span', 'badge', `${l.ok} passed, ${l.failed} failed`));
    li.append(head);
    const details = el('div', 'details');
    details.append(el('div', 'text', `window ${l.window || '(opening)'}${l.current ? `; now ${l.current}` : ''}`));
    if (l.lastError) details.append(el('div', 'problem', `last error: ${l.lastError}`));
    li.append(details);
    li.classList.toggle('fail', l.failed > 0);
    return li;
  });
  const sample = el('li', 'step');
  const last = s.lastSample;
  sample.append(el('div', 'head', last
    ? `Last sample at ${last.at} (${last.kind}${last.quiet ? ', idle' : ''}): ${last.procs} processes, ${last.privateMb} MB private, ${last.rssMb} MB resident, ${last.handles} handles, ${last.idleCpuPct}% CPU`
    : 'No sample yet'));
  rows.push(sample);
  const report = el('li', 'step');
  const r = s.report;
  report.append(el('div', 'head', r ? `Report at ${r.at}: ${r.passed ? 'PASS' : 'FAIL'}${r.provisional ? ' (provisional)' : ''}` : `The first report at ${hm(s.firstReportMin)}, or at the end`));
  if (r) {
    const details = el('div', 'details');
    details.append(el('div', 'text', r.path));
    for (const f of r.findings) details.append(el('div', f.startsWith('FAIL') ? 'problem' : 'text', f));
    report.append(details);
    report.classList.toggle('fail', !r.passed);
  }
  rows.push(report);
  $('steps').replaceChildren(...rows);
  if (s.phase === 'done') {
    $('banner').hidden = false;
    $('banner').textContent = `Done. The report: ${r?.path ?? s.runDir}. Closing...`;
    $<HTMLButtonElement>('finish').disabled = true;
  }
}

export async function runSoak(first: SoakStatus): Promise<void> {
  document.title = `Harness: ${first.title} (${first.platform})`;
  $('title').textContent = `${first.title} (${first.platform})`;
  const tail: string[] = [];
  await listen<{ type: string; fields: Record<string, unknown> }>('harness-event', ({ payload }) => {
    if (payload.type === 'soak.status') show(payload.fields as unknown as SoakStatus);
    if (payload.type === 'termpaper.log' && typeof payload.fields.line === 'string') {
      tail.push(payload.fields.line.replace(/^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d)\.\d+Z \[\d+\] /, '$1 '));
      while (tail.length > TAIL_LINES) tail.shift();
      $('tail').textContent = tail.join('\n');
    }
  });
  show(first);
  const finish = $<HTMLButtonElement>('finish');
  finish.hidden = false;
  finish.title = 'Stop the soak early and write its report from what was collected';
  // On the press itself, before the click's activation of the harness is judged (macOS's frontmost watch);
  // a click (the keyboard's Enter, Space) does the same once.
  const stopEarly = () => {
    if (finish.disabled) return;
    finish.disabled = true;
    $('banner').hidden = false;
    $('banner').textContent = 'Stopping: the loops end, a last sample, then the report...';
    invoke<string>('soak_stop').catch((e: unknown) => {
      $('banner').textContent = `Finish failed: ${String(e)}`;
      finish.disabled = false;
    });
  };
  finish.addEventListener('pointerdown', stopEarly);
  finish.addEventListener('click', stopEarly);
}
