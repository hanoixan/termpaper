export interface TabDragCallbacks {
  onReorder(fromIndex: number, toIndex: number): void;
  onTearOff(sessionId: string, screenX: number, screenY: number): void;
  canTearOff(): boolean;
  onDragMove?(sessionId: string, screenX: number, screenY: number): void;
  onDragEnd?(): void;
}

export class TabDragController {
  private tabBar: HTMLElement;
  private callbacks: TabDragCallbacks;

  private dragging = false;
  private startX = 0;
  private startY = 0;
  private dragTab: HTMLElement | null = null;
  private ghost: HTMLElement | null = null;
  private placeholder: HTMLElement | null = null;
  private originalIndex = -1;

  private onMouseMove: ((e: MouseEvent) => void) | null = null;
  private onMouseUp: ((e: MouseEvent) => void) | null = null;
  private lastDragMoveTime = 0;

  constructor(tabBar: HTMLElement, callbacks: TabDragCallbacks) {
    this.tabBar = tabBar;
    this.callbacks = callbacks;
  }

  attachTab(tabEl: HTMLElement): void {
    tabEl.addEventListener('mousedown', (e: MouseEvent) => {
      // Ignore right-click and clicks on close button
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('.tab-close')) return;

      this.startX = e.clientX;
      this.startY = e.clientY;
      this.dragTab = tabEl;
      this.originalIndex = this.getTabIndex(tabEl);

      this.onMouseMove = (ev: MouseEvent) => this.handleMouseMove(ev);
      this.onMouseUp = (ev: MouseEvent) => this.handleMouseUp(ev);
      document.addEventListener('mousemove', this.onMouseMove);
      document.addEventListener('mouseup', this.onMouseUp);
    });
  }

  private getTabIndex(tabEl: HTMLElement): number {
    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab'));
    return tabs.indexOf(tabEl);
  }

  private getTabBarBounds(): { top: number; bottom: number } {
    const rect = this.tabBar.getBoundingClientRect();
    return { top: rect.top - 20, bottom: rect.bottom + 20 };
  }

  private handleMouseMove(e: MouseEvent): void {
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;

    if (!this.dragging) {
      if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      this.dragging = true;
      this.createGhost(e);
      this.dragTab!.classList.add('dragging');
    }

    // Position ghost at cursor
    this.ghost!.style.left = `${e.clientX - this.ghost!.offsetWidth / 2}px`;
    this.ghost!.style.top = `${e.clientY - this.ghost!.offsetHeight / 2}px`;

    const bounds = this.getTabBarBounds();
    const inTabBar = e.clientY >= bounds.top && e.clientY <= bounds.bottom;

    if (inTabBar) {
      // Reorder mode
      this.ghost!.classList.remove('tearing');
      this.ensurePlaceholder();
      this.positionPlaceholder(e.clientX);
    } else {
      // Tear-off mode
      this.ghost!.classList.add('tearing');
      this.removePlaceholder();

      // Broadcast position for cross-window placeholder (throttled to 50ms)
      if (this.callbacks.onDragMove) {
        const now = Date.now();
        if (now - this.lastDragMoveTime >= 50) {
          this.lastDragMoveTime = now;
          const sessionId = this.dragTab!.dataset.sessionId!;
          this.callbacks.onDragMove(sessionId, e.screenX, e.screenY);
        }
      }
    }
  }

  private handleMouseUp(e: MouseEvent): void {
    document.removeEventListener('mousemove', this.onMouseMove!);
    document.removeEventListener('mouseup', this.onMouseUp!);
    this.onMouseMove = null;
    this.onMouseUp = null;

    if (!this.dragging) {
      this.dragTab = null;
      return;
    }

    const bounds = this.getTabBarBounds();
    const inTabBar = e.clientY >= bounds.top && e.clientY <= bounds.bottom;
    const sessionId = this.dragTab!.dataset.sessionId!;

    if (!inTabBar && this.callbacks.canTearOff()) {
      // Tear off — don't fire onDragEnd; target window needs placeholder until tab-drop
      this.cleanup();
      this.callbacks.onTearOff(sessionId, e.screenX, e.screenY);
    } else if (inTabBar && this.placeholder) {
      // Reorder
      const toIndex = this.getInsertionIndex(e.clientX);
      this.cleanup();
      this.callbacks.onDragEnd?.();
      if (toIndex !== this.originalIndex && toIndex !== this.originalIndex + 1) {
        this.callbacks.onReorder(this.originalIndex, toIndex);
      }
    } else {
      this.cleanup();
      this.callbacks.onDragEnd?.();
    }

    this.dragTab = null;
  }

  private createGhost(e: MouseEvent): void {
    const rect = this.dragTab!.getBoundingClientRect();
    this.ghost = this.dragTab!.cloneNode(true) as HTMLElement;
    this.ghost.className = 'titlebar-tab tab-drag-ghost';
    this.ghost.style.width = `${rect.width}px`;
    this.ghost.style.height = `${rect.height}px`;
    this.ghost.style.left = `${e.clientX - rect.width / 2}px`;
    this.ghost.style.top = `${e.clientY - rect.height / 2}px`;
    document.body.appendChild(this.ghost);
  }

  private ensurePlaceholder(): void {
    if (this.placeholder) return;
    this.placeholder = document.createElement('div');
    this.placeholder.className = 'tab-drag-placeholder';
    this.tabBar.appendChild(this.placeholder);
  }

  private removePlaceholder(): void {
    if (this.placeholder) {
      this.placeholder.remove();
      this.placeholder = null;
    }
  }

  private positionPlaceholder(clientX: number): void {
    if (!this.placeholder) return;

    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let insertBefore: HTMLElement | null = null;

    for (const tab of tabs) {
      if (tab === this.dragTab) continue;
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (clientX < midX) {
        insertBefore = tab;
        break;
      }
    }

    if (insertBefore) {
      this.tabBar.insertBefore(this.placeholder, insertBefore);
    } else {
      // Append after all tabs (but before any non-tab children)
      const lastTab = tabs[tabs.length - 1];
      if (lastTab && lastTab !== this.dragTab) {
        lastTab.after(this.placeholder);
      } else {
        this.tabBar.appendChild(this.placeholder);
      }
    }
  }

  private getInsertionIndex(clientX: number): number {
    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let index = 0;
    for (const tab of tabs) {
      if (tab === this.dragTab) {
        index++;
        continue;
      }
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (clientX < midX) return index;
      index++;
    }
    return index;
  }

  private cleanup(): void {
    if (this.ghost) {
      this.ghost.remove();
      this.ghost = null;
    }
    this.removePlaceholder();
    if (this.dragTab) {
      this.dragTab.classList.remove('dragging');
    }
    this.dragging = false;
  }
}
