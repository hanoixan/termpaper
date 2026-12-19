/**
 * What choosing a hint does in a pane (experimental flag `hints`): a URL or an email opens as a link does at a
 * Ctrl+click (links.ts: asked about or refused the same way); a path opens as a file: link, or shows a preview
 * over the pane when it is an image or a short text file; a file:line opens in the editor Settings names
 * (`hintsEditorUrl`), else as its path; a hash, an IP address, or any match with Shift, is copied.
 */
import { copyText } from '../clipboard';
import { invoke } from '../invoke';
import { openLinkIn } from '../links';
import { log, errorKind } from '../log';
import { getSettings } from '../settings';
import type { ViewLeaf } from '../split-view-types';
import { HintMode } from './hint-mode';
import { editorUrl, fileUrl, previewKind, resolvePath, type HintMatch } from './patterns';

/** A pane's hints, wired to its terminal, folder and strip. */
export function paneHints(leaf: Pick<ViewLeaf, 'terminal' | 'container' | 'cwd' | 'input'>): HintMode {
  const notice = (text: string) => leaf.input.notice(text);
  const pathOf = (path: string): string | null => {
    const full = resolvePath(path, leaf.cwd, null);
    if (!full) notice(`Not opened: where ${path} is cannot be told here.`);
    return full;
  };
  const open = (path: string) => {
    const full = pathOf(path);
    if (!full) return;
    if (previewKind(full)) showPreview(leaf.container, full, notice);
    else openLinkIn(leaf.terminal, fileUrl(full));
  };
  const act = (match: HintMatch, copy: boolean) => {
    if (copy || match.action === 'copy') { copyText(match.text, 'copy a hint'); return; }
    if (match.kind === 'url') { openLinkIn(leaf.terminal, match.text); return; }
    if (match.kind === 'email') { openLinkIn(leaf.terminal, `mailto:${match.text}`); return; }
    if (match.action === 'preview') {
      const full = pathOf(match.file?.path ?? match.text);
      if (full) showPreview(leaf.container, full, notice);
      return;
    }
    if (match.kind === 'fileLine' && match.file) {
      const template = getSettings().hintsEditorUrl;
      const full = template ? pathOf(match.file.path) : null;
      if (template && full) openLinkIn(leaf.terminal, editorUrl(template, full, match.file.line, match.file.col));
      else if (!template) open(match.file.path);
      return;
    }
    if (match.kind === 'path') { open(match.text); return; }
    // A user pattern to open: a URL as a link, else a path.
    if (/^[a-z][a-z0-9+.-]*:/i.test(match.text) && !/^[a-z]:[\\/]/i.test(match.text)) openLinkIn(leaf.terminal, match.text);
    else open(match.text);
  };
  return new HintMode(leaf.terminal, leaf.container, { act, patterns: () => getSettings().hintPatterns });
}

/** Shows `path` (an image or a short text file) in a panel over `container`; Escape or a click closes it. */
function showPreview(container: HTMLElement, path: string, notice: (text: string) => void): void {
  container.querySelector('.hint-preview')?.remove();
  const panel = document.createElement('div');
  panel.className = 'hint-preview';
  panel.tabIndex = -1;
  const title = document.createElement('div');
  title.className = 'hint-preview-title';
  title.textContent = path;
  panel.append(title);
  const close = () => panel.remove();
  panel.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(); } });
  panel.addEventListener('click', close);
  const fill = previewKind(path) === 'image'
    ? invoke<string>('read_image_base64', { path }).then((url) => {
      const img = document.createElement('img');
      img.className = 'hint-preview-image';
      img.src = url;
      panel.append(img);
    })
    : invoke<{ text: string; more: boolean }>('read_preview_text', { path }).then(({ text, more }) => {
      const pre = document.createElement('pre');
      pre.className = 'hint-preview-text';
      pre.textContent = more ? `${text}\n…` : text;
      panel.append(pre);
    });
  fill.then(() => {
    container.append(panel);
    panel.focus();
  }, (e) => {
    log.warn('hints', 'Could not preview a file:', errorKind(e));
    notice(`Not shown: ${typeof e === 'string' ? e : 'the file could not be read'}.`);
  });
}
