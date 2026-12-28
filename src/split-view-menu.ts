/**
 * A pane's menu (Shift+right click, the menu key): copy and paste, its previous commands, splits,
 * removing and restarting it, window audio, Pane Settings, and saving the tab or window.
 */
import { currentWindowTheme, setPaneTheme, setWindowTheme, themeNames } from './themes/pane-themes';
import { isExperimentalEnabled } from './experimental';
import { appendAudioSection } from './audio/menu';
import { getWindowAudio } from './audio/window-audio';
import { warnWith } from './log';
import { hidePaneMenu, showPaneMenu, type MenuPlace } from './pane-menu';
import { getSettings } from './settings';
import { copyFrom, pasteInto, typeCommand } from './split-view-keys';
import type { ViewLeaf } from './split-view-types';
import { copyText } from './clipboard';
import type { CommandBlock } from './command-blocks';
import { openRecipe, recipeNames, refreshRecipeNames, saveAsRecipe } from './recipes/pane-recipes';

/** What the pane menu does in the tree (split-view.ts). */
interface LeafMenuHost {
  requestSplit(leaf: ViewLeaf, direction: 'horizontal' | 'vertical'): Promise<unknown>;
  /** Whether `leaf` may be removed (it is not the tree's only pane). */
  removable(leaf: ViewLeaf): boolean;
  removeLeaf(leaf: ViewLeaf): void;
  restorePane(leaf: ViewLeaf): Promise<unknown>;
  openPaneSettings(leaf: ViewLeaf): void;
  /** "Save Tab as Template…" chosen at (x, y); none, not offered. */
  onSaveTemplate: ((x: number, y: number) => void) | null;
  /** "Save Window as Preset…" chosen at (x, y); none, not offered. */
  onSavePreset: ((x: number, y: number) => void) | null;
}

/** The command block on the row a click at `place` was over, or null (a key's menu, or no block there). */
function blockAtPlace(leaf: ViewLeaf, place: MenuPlace): CommandBlock | null {
  if (!leaf.commandBlocks || !('at' in place)) return null;
  const screen = leaf.terminal.element?.querySelector('.xterm-screen');
  if (!screen) return null;
  const box = screen.getBoundingClientRect();
  if (place.at.y < box.top || place.at.y >= box.bottom || box.height <= 0) return null;
  const row = Math.floor(((place.at.y - box.top) / box.height) * leaf.terminal.rows) + leaf.terminal.buffer.active.viewportY;
  return leaf.commandBlocks.blocks.blockAt(row);
}

/**
 * The pane menu of `leaf`, at `place`: a Shift+right click's point, or centered in the pane (a key); with the
 * keyboard in it when a key opened it.
 */
export function showLeafMenu(host: LeafMenuHost, leaf: ViewLeaf, place: MenuPlace, keyboard = false): void {
  // Where the menu showed: the name box of a template or a preset saved from it asks there (read once an
  // item is chosen, after the menu has been placed).
  const at = showPaneMenu(place, (menu) => {
    // Clipboard actions
    menu.item('Copy', () => copyFrom(leaf));
    menu.item('Paste', () => pasteInto(leaf));
    menu.item('Select All', () => {
      leaf.terminal.selectAll();
    });

    // Its previous commands (Settings' Remember previous commands): one chosen is pasted at the prompt, never run.
    if (getSettings().rememberCommands) {
      menu.dropdown('Previous Commands', leaf.commandHistory.commands.map((command) => [command, () => typeCommand(leaf, command)]), 'None yet');
    }
    // Its recipes (experimental: recipes/): one chosen shows its form; listed again for the next menu.
    if (leaf.recipes) {
      menu.dropdown('Recipes', recipeNames(leaf).map((name) => [name, () => { openRecipe(leaf, name).catch(warnWith('recipes', 'Could not open a recipe:')); }]), 'None yet');
      refreshRecipeNames().catch(warnWith('recipes', 'Could not list the recipes:'));
    }

    // Themes (experimental: themes/): this pane's, or every pane's in the window; the window's look first.
    if (isExperimentalEnabled('themes')) {
      const choices = (set: (name: string | null) => void, current: string | null | undefined): [string, () => void][] => [
        [`${current ? '' : '✓ '}Window's Settings`, () => set(null)],
        ...themeNames().map((name): [string, () => void] => [`${current === name ? '✓ ' : ''}${name}`, () => set(name)]),
      ];
      menu.dropdown('Pane Theme', choices((name) => setPaneTheme(leaf, name), leaf.theme), 'None yet');
      menu.dropdown('Window Theme', choices((name) => setWindowTheme(name), currentWindowTheme()), 'None yet');
    }

    // The command block under the click, else the latest (experimental: command-block-view.ts).
    const blocks = leaf.commandBlocks;
    const block = blocks ? blockAtPlace(leaf, place) ?? blocks.target() : null;
    if (blocks && block) {
      menu.divider();
      const output = blocks.blocks.outputText(block);
      if (output) menu.item('Copy Command Output', () => copyText(output, 'copy a command block'));
      if (block.command) menu.item('Copy Command', () => copyText(block.command!, 'copy a command block'));
      if (block.command && leaf.recipes) menu.item('Save as Recipe\u2026', () => saveAsRecipe(leaf, block.command!));
      if (block.folded) menu.item('Unfold Command Output', () => { blocks.setFolded(block, false); });
      else if (blocks.canFold(block)) menu.item('Fold Command Output', () => { blocks.setFolded(block, true); });
    }

    menu.divider();

    // Split actions
    menu.item('New H Split', () => { host.requestSplit(leaf, 'horizontal').catch(warnWith('split', 'Could not split the pane:')); });
    menu.item('New V Split', () => { host.requestSplit(leaf, 'vertical').catch(warnWith('split', 'Could not split the pane:')); });

    // Remove pane (only if not the sole leaf)
    if (host.removable(leaf)) {
      menu.item('Remove Pane', () => host.removeLeaf(leaf));
    }
    // Its process ends and its shell starts again, as a restart of the app would start it.
    menu.item('Restart Pane', () => { host.restorePane(leaf).catch(warnWith('split', 'Could not restart the pane:')); });

    menu.divider();

    // Mute Window Audio: a section of its own, directly above "Pane Settings" (spec 4.4).
    appendAudioSection(menu.element, getWindowAudio(), hidePaneMenu);

    menu.item('Pane Settings\u2026', () => host.openPaneSettings(leaf));
    if (host.onSaveTemplate) {
      const save = host.onSaveTemplate;
      menu.item('Save Tab as Template\u2026', () => save(at.x, at.y));
    }
    if (host.onSavePreset) {
      const save = host.onSavePreset;
      menu.item('Save Window as Preset\u2026', () => save(at.x, at.y));
    }
  }, keyboard);
}
