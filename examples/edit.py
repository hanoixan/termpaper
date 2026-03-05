#!/usr/bin/env python3
"""
Terminal text editor example for Termpaper.

Usage:
    python edit.py [-l <lines>] [filename]

Displays a full-featured text editor inline in the terminal.
The document model lives in Python; the iframe is a pure view that
receives only the visible lines on each update.

Controls:
    Arrow keys          Move cursor (+ Shift to select)
    Home / End          Line start/end (+ Shift to select)
    Ctrl+Home/End       Document start/end (+ Shift to select)
    PageUp / PageDown   Scroll by page (+ Shift to select)
    Tab / Shift+Tab     Indent / outdent
    Ctrl+A              Select all
    Ctrl+C / Ctrl+X     Copy / cut (internal clipboard)
    Ctrl+V              Paste
    Ctrl+S              Save
    Shift+Ctrl+S        Save as
    Ctrl+O              Open file
    Escape              Toggle menu bar (quit via Escape → F → Q)

Options:
    -l, --lines <count>   Number of terminal lines to occupy (default: 20)
    filename              File to open on startup (optional)
"""

import argparse
import os
import sys
from termpaper import Termpaper


class Editor:
    """Document model and controller — all editing logic lives here."""

    def __init__(self, filename=None, visible_rows=20):
        self.lines = [""]
        self.cursor_line = 0
        self.cursor_col = 0
        self.scroll_top = 0
        self.visible_rows = visible_rows
        self.sel_anchor = None  # (line, col) or None
        self.filename = None
        self.dirty = False
        self.word_wrap = True
        self.clipboard = ""

        # Menu state
        self.menu_open = False
        self.menu_index = 0
        self.menu_item_index = 0
        self.pending_menu_action = None
        self.menus = [
            ("File", "f", [
                ("New", "n", "new"),
                ("Open", "o", "open"),
                ("Save", "s", "save"),
                ("Save As", "a", "save_as"),
                ("Quit", "q", "quit"),
            ]),
            ("Edit", "e", [
                ("Select All", "a", "select_all"),
                ("Cut", "t", "cut"),
                ("Copy", "c", "copy"),
                ("Paste", "p", "paste"),
            ]),
            ("View", "v", [
                ("Word Wrap", "w", "toggle_wrap"),
            ]),
        ]

        if filename:
            self._load_file(filename)

    # ── File I/O ──────────────────────────────────────────────

    def _load_file(self, path):
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                text = f.read()
            self.lines = text.split("\n")
            if not self.lines:
                self.lines = [""]
            self.filename = os.path.abspath(path)
            self.cursor_line = 0
            self.cursor_col = 0
            self.scroll_top = 0
            self.sel_anchor = None
            self.dirty = False
        except FileNotFoundError:
            # New file — remember the name but start empty
            self.lines = [""]
            self.filename = os.path.abspath(path)
            self.dirty = False

    def save(self):
        if self.filename is None:
            return self.save_as()
        try:
            with open(self.filename, "w", encoding="utf-8") as f:
                f.write("\n".join(self.lines))
            self.dirty = False
            return True
        except OSError:
            return False

    def save_as(self):
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            path = filedialog.asksaveasfilename(
                title="Save As",
                defaultextension=".txt",
                filetypes=[("All files", "*.*"), ("Text files", "*.txt"),
                           ("Python files", "*.py")],
            )
            root.destroy()
            if path:
                self.filename = os.path.abspath(path)
                return self.save()
            return False
        except ImportError:
            return False

    def open_file(self):
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            path = filedialog.askopenfilename(
                title="Open File",
                filetypes=[("All files", "*.*"), ("Text files", "*.txt"),
                           ("Python files", "*.py")],
            )
            root.destroy()
            if path:
                self._load_file(path)
                return True
            return False
        except ImportError:
            return False

    def new_file(self):
        self.lines = [""]
        self.cursor_line = 0
        self.cursor_col = 0
        self.scroll_top = 0
        self.sel_anchor = None
        self.filename = None
        self.dirty = False

    # ── Cursor helpers ────────────────────────────────────────

    def _clamp_cursor(self):
        if self.cursor_line < 0:
            self.cursor_line = 0
        if self.cursor_line >= len(self.lines):
            self.cursor_line = len(self.lines) - 1
        line_len = len(self.lines[self.cursor_line])
        if self.cursor_col < 0:
            self.cursor_col = 0
        if self.cursor_col > line_len:
            self.cursor_col = line_len

    def _body_rows(self):
        rows = self.visible_rows - 1  # reserve 1 for status bar
        if self.menu_open:
            rows -= 1  # reserve 1 more for menu bar
        return max(rows, 1)

    def _ensure_cursor_visible(self):
        body_rows = self._body_rows()
        if self.cursor_line < self.scroll_top:
            self.scroll_top = self.cursor_line
        elif self.cursor_line >= self.scroll_top + body_rows:
            self.scroll_top = self.cursor_line - body_rows + 1
        if self.scroll_top < 0:
            self.scroll_top = 0

    # ── Selection helpers ─────────────────────────────────────

    def _start_selection(self):
        if self.sel_anchor is None:
            self.sel_anchor = (self.cursor_line, self.cursor_col)

    def _clear_selection(self):
        self.sel_anchor = None

    def _sel_range(self):
        if self.sel_anchor is None:
            return None
        a = self.sel_anchor
        b = (self.cursor_line, self.cursor_col)
        if a > b:
            a, b = b, a
        return (a, b)

    def _get_selected_text(self):
        r = self._sel_range()
        if r is None:
            return ""
        (sl, sc), (el, ec) = r
        if sl == el:
            return self.lines[sl][sc:ec]
        parts = [self.lines[sl][sc:]]
        for i in range(sl + 1, el):
            parts.append(self.lines[i])
        parts.append(self.lines[el][:ec])
        return "\n".join(parts)

    def _delete_selection(self):
        r = self._sel_range()
        if r is None:
            return False
        (sl, sc), (el, ec) = r
        if sl == el:
            self.lines[sl] = self.lines[sl][:sc] + self.lines[sl][ec:]
        else:
            self.lines[sl] = self.lines[sl][:sc] + self.lines[el][ec:]
            del self.lines[sl + 1:el + 1]
        self.cursor_line = sl
        self.cursor_col = sc
        self.sel_anchor = None
        self.dirty = True
        self._clamp_cursor()
        return True

    # ── Text insertion ────────────────────────────────────────

    def _insert_text(self, text):
        self._delete_selection()
        new_lines = text.split("\n")
        if len(new_lines) == 1:
            line = self.lines[self.cursor_line]
            self.lines[self.cursor_line] = (
                line[:self.cursor_col] + new_lines[0] + line[self.cursor_col:]
            )
            self.cursor_col += len(new_lines[0])
        else:
            line = self.lines[self.cursor_line]
            before = line[:self.cursor_col]
            after = line[self.cursor_col:]
            self.lines[self.cursor_line] = before + new_lines[0]
            for i in range(1, len(new_lines) - 1):
                self.lines.insert(self.cursor_line + i, new_lines[i])
            self.lines.insert(
                self.cursor_line + len(new_lines) - 1,
                new_lines[-1] + after,
            )
            self.cursor_line += len(new_lines) - 1
            self.cursor_col = len(new_lines[-1])
        self.dirty = True
        self._clamp_cursor()
        self._ensure_cursor_visible()

    # ── Key dispatch ──────────────────────────────────────────

    def handle_key(self, data):
        """Process a key event. Returns 'quit', 'copy', or None."""
        key = data.get("key", "")
        ctrl = data.get("ctrl", False)
        shift = data.get("shift", False)

        # ── Escape toggles menu ──
        if key == "Escape":
            if self.menu_open:
                self.menu_open = False
            else:
                self.menu_open = True
                self.menu_index = -1
                self.menu_item_index = 0
            return None

        # ── Menu navigation ──
        if self.menu_open:
            return self._handle_menu_key(key, ctrl)

        # ── Ctrl shortcuts ──
        if ctrl:
            lk = key.lower()
            if lk == "s":
                if shift:
                    self.save_as()
                else:
                    self.save()
                return None
            if lk == "o":
                self.open_file()
                return None
            if lk == "a":
                self.sel_anchor = (0, 0)
                self.cursor_line = len(self.lines) - 1
                self.cursor_col = len(self.lines[-1])
                return None
            if lk == "c":
                txt = self._get_selected_text()
                if txt:
                    self.clipboard = txt
                return "copy"
            if lk == "x":
                txt = self._get_selected_text()
                if txt:
                    self.clipboard = txt
                    self._delete_selection()
                return "copy"
            if lk == "v":
                if self.clipboard:
                    self._insert_text(self.clipboard)
                return None
            # Ctrl+Home / Ctrl+End
            if key == "Home":
                if shift:
                    self._start_selection()
                else:
                    self._clear_selection()
                self.cursor_line = 0
                self.cursor_col = 0
                self._ensure_cursor_visible()
                return None
            if key == "End":
                if shift:
                    self._start_selection()
                else:
                    self._clear_selection()
                self.cursor_line = len(self.lines) - 1
                self.cursor_col = len(self.lines[-1])
                self._ensure_cursor_visible()
                return None
            return None

        # ── Arrow keys ──
        if key == "ArrowLeft":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            if self.cursor_col > 0:
                self.cursor_col -= 1
            elif self.cursor_line > 0:
                self.cursor_line -= 1
                self.cursor_col = len(self.lines[self.cursor_line])
            self._ensure_cursor_visible()
            return None

        if key == "ArrowRight":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            if self.cursor_col < len(self.lines[self.cursor_line]):
                self.cursor_col += 1
            elif self.cursor_line < len(self.lines) - 1:
                self.cursor_line += 1
                self.cursor_col = 0
            self._ensure_cursor_visible()
            return None

        if key == "ArrowUp":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            if self.cursor_line > 0:
                self.cursor_line -= 1
                self._clamp_cursor()
            self._ensure_cursor_visible()
            return None

        if key == "ArrowDown":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            if self.cursor_line < len(self.lines) - 1:
                self.cursor_line += 1
                self._clamp_cursor()
            self._ensure_cursor_visible()
            return None

        # ── Home / End ──
        if key == "Home":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            self.cursor_col = 0
            return None

        if key == "End":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            self.cursor_col = len(self.lines[self.cursor_line])
            return None

        # ── PageUp / PageDown ──
        body_rows = self.visible_rows - 1
        if key == "PageUp":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            self.cursor_line = max(0, self.cursor_line - (body_rows - 1))
            self._clamp_cursor()
            self._ensure_cursor_visible()
            return None

        if key == "PageDown":
            if shift:
                self._start_selection()
            else:
                self._clear_selection()
            self.cursor_line = min(
                len(self.lines) - 1, self.cursor_line + (body_rows - 1)
            )
            self._clamp_cursor()
            self._ensure_cursor_visible()
            return None

        # ── Enter ──
        if key == "Enter":
            self._delete_selection()
            line = self.lines[self.cursor_line]
            self.lines[self.cursor_line] = line[:self.cursor_col]
            self.lines.insert(self.cursor_line + 1, line[self.cursor_col:])
            self.cursor_line += 1
            self.cursor_col = 0
            self.dirty = True
            self._ensure_cursor_visible()
            return None

        # ── Backspace ──
        if key == "Backspace":
            if self._delete_selection():
                self._ensure_cursor_visible()
                return None
            if self.cursor_col > 0:
                line = self.lines[self.cursor_line]
                self.lines[self.cursor_line] = (
                    line[:self.cursor_col - 1] + line[self.cursor_col:]
                )
                self.cursor_col -= 1
                self.dirty = True
            elif self.cursor_line > 0:
                prev = self.lines[self.cursor_line - 1]
                self.cursor_col = len(prev)
                self.lines[self.cursor_line - 1] = prev + self.lines[self.cursor_line]
                del self.lines[self.cursor_line]
                self.cursor_line -= 1
                self.dirty = True
            self._ensure_cursor_visible()
            return None

        # ── Delete ──
        if key == "Delete":
            if self._delete_selection():
                self._ensure_cursor_visible()
                return None
            line = self.lines[self.cursor_line]
            if self.cursor_col < len(line):
                self.lines[self.cursor_line] = (
                    line[:self.cursor_col] + line[self.cursor_col + 1:]
                )
                self.dirty = True
            elif self.cursor_line < len(self.lines) - 1:
                self.lines[self.cursor_line] = line + self.lines[self.cursor_line + 1]
                del self.lines[self.cursor_line + 1]
                self.dirty = True
            return None

        # ── Tab / Shift+Tab ──
        if key == "Tab":
            if shift:
                # Outdent: remove up to 4 leading spaces
                line = self.lines[self.cursor_line]
                removed = 0
                while removed < 4 and line.startswith(" "):
                    line = line[1:]
                    removed += 1
                self.lines[self.cursor_line] = line
                self.cursor_col = max(0, self.cursor_col - removed)
                if removed:
                    self.dirty = True
            else:
                self._delete_selection()
                self._insert_text("    ")
            return None

        # ── Printable character ──
        if len(key) == 1 and not ctrl:
            self._insert_text(key)
            return None

        return None

    # ── Menu handling ─────────────────────────────────────────

    def _handle_menu_key(self, key, ctrl):
        """Handle keys while the menu is open. Returns action result."""

        # No dropdown open yet — just the menu bar
        if self.menu_index < 0:
            if key in ("ArrowDown", "Enter"):
                self.menu_index = 0
                self.menu_item_index = 0
                return None
            if key == "ArrowRight":
                self.menu_index = 0
                self.menu_item_index = 0
                return None
            if key == "ArrowLeft":
                self.menu_index = len(self.menus) - 1
                self.menu_item_index = 0
                return None
            if len(key) == 1 and not ctrl:
                lk = key.lower()
                for idx, (m_name, m_accel, m_items) in enumerate(self.menus):
                    if m_accel == lk:
                        self.menu_index = idx
                        self.menu_item_index = 0
                        return None
            # Any other key — close menu bar
            self.menu_open = False
            return None

        menu_name, menu_accel, items = self.menus[self.menu_index]

        if key == "ArrowLeft":
            self.menu_index = (self.menu_index - 1) % len(self.menus)
            self.menu_item_index = 0
            return None

        if key == "ArrowRight":
            self.menu_index = (self.menu_index + 1) % len(self.menus)
            self.menu_item_index = 0
            return None

        if key == "ArrowUp":
            self.menu_item_index = (self.menu_item_index - 1) % len(items)
            return None

        if key == "ArrowDown":
            self.menu_item_index = (self.menu_item_index + 1) % len(items)
            return None

        if key == "Enter":
            action = items[self.menu_item_index][2]
            self.menu_open = False
            return self._execute_menu_action(action)

        # Single letter accelerator (no ctrl)
        if len(key) == 1 and not ctrl:
            lk = key.lower()
            # Try current menu items first
            for idx, (item_name, item_accel, action) in enumerate(items):
                if item_accel == lk:
                    self.menu_item_index = idx
                    self.pending_menu_action = action
                    return None
            # Try top-level menus
            for idx, (m_name, m_accel, m_items) in enumerate(self.menus):
                if m_accel == lk:
                    self.menu_index = idx
                    self.menu_item_index = 0
                    return None

        # Any other key — close menu and ignore
        self.menu_open = False
        return None

    def flush_pending_action(self):
        """Execute a deferred menu action (after the highlight was rendered)."""
        if self.pending_menu_action is None:
            return None
        action = self.pending_menu_action
        self.pending_menu_action = None
        self.menu_open = False
        return self._execute_menu_action(action)

    def _execute_menu_action(self, action):
        """Execute a menu action string. Returns 'quit', 'copy', or None."""
        if action == "new":
            self.new_file()
        elif action == "open":
            self.open_file()
        elif action == "save":
            self.save()
        elif action == "save_as":
            self.save_as()
        elif action == "quit":
            return "quit"
        elif action == "select_all":
            self.sel_anchor = (0, 0)
            self.cursor_line = len(self.lines) - 1
            self.cursor_col = len(self.lines[-1])
        elif action == "cut":
            txt = self._get_selected_text()
            if txt:
                self.clipboard = txt
                self._delete_selection()
            return "copy"
        elif action == "copy":
            txt = self._get_selected_text()
            if txt:
                self.clipboard = txt
            return "copy"
        elif action == "paste":
            if self.clipboard:
                self._insert_text(self.clipboard)
        elif action == "toggle_wrap":
            self.word_wrap = not self.word_wrap
        return None

    # ── View payload ──────────────────────────────────────────

    def get_view(self):
        body_rows = self._body_rows()
        # Send extra lines for word-wrap overflow
        send_count = body_rows * 2
        end = min(self.scroll_top + send_count, len(self.lines))
        visible = self.lines[self.scroll_top:end]
        line_numbers = list(range(self.scroll_top + 1, end + 1))

        # Build selection info relative to scroll_top
        sel_start = None
        sel_end = None
        r = self._sel_range()
        if r is not None:
            (sl, sc), (el, ec) = r
            sel_start = {"line": sl - self.scroll_top, "col": sc}
            sel_end = {"line": el - self.scroll_top, "col": ec}

        # Status text
        name = os.path.basename(self.filename) if self.filename else "[untitled]"
        mod = " [modified]" if self.dirty else ""
        status = f"Ln {self.cursor_line + 1}, Col {self.cursor_col + 1} | {name}{mod}"

        # Menu structure for JS
        menus_data = []
        for m_name, m_accel, m_items in self.menus:
            menus_data.append({
                "name": m_name,
                "accel": m_accel,
                "items": [{"name": i[0], "accel": i[1]} for i in m_items],
            })

        return {
            "lines": visible,
            "lineNumbers": line_numbers,
            "scrollTop": self.scroll_top,
            "totalLines": len(self.lines),
            "cursorLine": self.cursor_line - self.scroll_top,
            "cursorCol": self.cursor_col,
            "selStart": sel_start,
            "selEnd": sel_end,
            "dirty": self.dirty,
            "wordWrap": self.word_wrap,
            "statusText": status,
            "bodyRows": body_rows,
            "menuOpen": self.menu_open,
            "menuIndex": self.menu_index,
            "menuItemIndex": self.menu_item_index,
            "menus": menus_data,
        }


# ── HTML / CSS / JS ──────────────────────────────────────────

HTML = """
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
        height: 100%;
        overflow: hidden;
        background: #000;
        color: #fff;
        font: 12pt Consolas, 'Courier New', monospace;
    }
    .editor {
        display: flex;
        flex-direction: column;
        height: 100vh;
    }
    .body {
        display: flex;
        flex: 1;
        min-height: 0;
        overflow: hidden;
    }
    .gutter {
        background: #111;
        color: #555;
        text-align: right;
        padding: 0 6px 0 4px;
        user-select: none;
        overflow: hidden;
        flex-shrink: 0;
    }
    .gutter .line-num {
        height: 1.4em;
        line-height: 1.4em;
    }
    .content {
        flex: 1;
        padding: 0 0 0 4px;
        overflow: hidden;
        position: relative;
    }
    .content .line {
        height: 1.4em;
        line-height: 1.4em;
        white-space: pre;
    }
    .content.wrap .line {
        white-space: pre-wrap;
        word-break: break-all;
    }
    .cursor {
        display: inline-block;
        width: 0;
        height: 1.15em;
        border-left: 2px solid #fff;
        animation: blink 1s step-end infinite;
        margin-left: -1px;
        vertical-align: text-bottom;
    }
    @keyframes blink {
        50% { border-color: transparent; }
    }
    .selection {
        background: rgba(51, 153, 255, 0.4);
    }
    .menu-bar {
        background: #1a1a2e;
        color: #ccc;
        padding: 0 4px;
        height: 1.4em;
        line-height: 1.4em;
        font-size: 0.85em;
        flex-shrink: 0;
        display: none;
        align-items: center;
        white-space: nowrap;
        overflow: visible;
        position: relative;
    }
    .menu-bar.visible {
        display: flex;
    }
    .menu-bar .menu-top {
        padding: 0 8px;
        cursor: default;
        color: #888;
    }
    .menu-bar .menu-top.active {
        background: #2a2a4e;
        color: #fff;
    }
    .menu-bar .menu-top u {
        text-decoration: underline;
    }
    .menu-dropdown {
        position: absolute;
        bottom: 100%;
        background: #1a1a2e;
        border: 1px solid #333;
        min-width: 140px;
        z-index: 100;
    }
    .menu-dropdown .menu-item {
        padding: 0 12px;
        height: 1.4em;
        line-height: 1.4em;
        color: #888;
        cursor: default;
        white-space: nowrap;
    }
    .menu-dropdown .menu-item.active {
        background: #2a2a4e;
        color: #fff;
    }
    .menu-dropdown .menu-item u {
        text-decoration: underline;
    }
    .status-bar {
        background: #1a1a2e;
        color: #888;
        padding: 0 8px;
        height: 1.4em;
        line-height: 1.4em;
        font-size: 0.85em;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        white-space: nowrap;
        overflow: hidden;
    }
</style>

<div class="editor">
    <div class="body">
        <div class="gutter" id="gutter"></div>
        <div class="content" id="content"></div>
    </div>
    <div class="menu-bar" id="menubar"></div>
    <div class="status-bar" id="status"></div>
</div>

<script>
(function() {
    var gutterEl = document.getElementById('gutter');
    var contentEl = document.getElementById('content');
    var statusEl = document.getElementById('status');
    var menubarEl = document.getElementById('menubar');

    termpaper.trapEscape(false);

    function escapeHtml(s) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function renderView(data) {
        var lines = data.lines;
        var lineNumbers = data.lineNumbers;
        var cursorLine = data.cursorLine;
        var cursorCol = data.cursorCol;
        var selStart = data.selStart;
        var selEnd = data.selEnd;
        var bodyRows = data.bodyRows;
        var wordWrap = data.wordWrap;

        if (wordWrap) {
            contentEl.classList.add('wrap');
        } else {
            contentEl.classList.remove('wrap');
        }

        var gutterHtml = '';
        var count = Math.min(lines.length, bodyRows);
        for (var i = 0; i < count; i++) {
            gutterHtml += '<div class="line-num">' + lineNumbers[i] + '</div>';
        }
        gutterEl.innerHTML = gutterHtml;

        var contentHtml = '';
        for (var i = 0; i < count; i++) {
            contentHtml += '<div class="line">';
            contentHtml += renderLine(lines[i], i, cursorLine, cursorCol, selStart, selEnd);
            contentHtml += '</div>';
        }
        contentEl.innerHTML = contentHtml;

        statusEl.textContent = data.statusText || '';

        // Menu bar rendering
        if (data.menuOpen && data.menus) {
            menubarEl.classList.add('visible');
            var mhtml = '';
            // Only render dropdown when a menu is selected (menuIndex >= 0)
            if (data.menuIndex >= 0 && data.menuIndex < data.menus.length) {
                var activeMenu = data.menus[data.menuIndex];
                var dropHtml = '<div class="menu-dropdown" style="left:' + (data.menuIndex * 80) + 'px">';
                for (var m = 0; m < activeMenu.items.length; m++) {
                    var mi = activeMenu.items[m];
                    var miClass = (m === data.menuItemIndex) ? 'menu-item active' : 'menu-item';
                    dropHtml += '<div class="' + miClass + '">' + underlineAccel(mi.name, mi.accel) + '</div>';
                }
                dropHtml += '</div>';
                mhtml += dropHtml;
            }
            // Render top-level menu items
            for (var t = 0; t < data.menus.length; t++) {
                var tm = data.menus[t];
                var tmClass = (t === data.menuIndex) ? 'menu-top active' : 'menu-top';
                mhtml += '<span class="' + tmClass + '">' + underlineAccel(tm.name, tm.accel) + '</span>';
            }
            menubarEl.innerHTML = mhtml;
        } else {
            menubarEl.classList.remove('visible');
            menubarEl.innerHTML = '';
        }
    }

    function underlineAccel(name, accel) {
        // Underline the accelerator letter in the name
        var idx = name.toLowerCase().indexOf(accel.toLowerCase());
        if (idx === -1) return escapeHtml(name);
        return escapeHtml(name.substring(0, idx)) + '<u>' + escapeHtml(name[idx]) + '</u>' + escapeHtml(name.substring(idx + 1));
    }

    function renderLine(text, lineIdx, cursorLine, cursorCol, selStart, selEnd) {
        var hasCursor = (lineIdx === cursorLine);
        var html = '';
        var selColStart = -1;
        var selColEnd = -1;
        if (selStart !== null && selEnd !== null) {
            if (lineIdx >= selStart.line && lineIdx <= selEnd.line) {
                if (lineIdx === selStart.line && lineIdx === selEnd.line) {
                    selColStart = selStart.col;
                    selColEnd = selEnd.col;
                } else if (lineIdx === selStart.line) {
                    selColStart = selStart.col;
                    selColEnd = text.length + 1;
                } else if (lineIdx === selEnd.line) {
                    selColStart = 0;
                    selColEnd = selEnd.col;
                } else {
                    selColStart = 0;
                    selColEnd = text.length + 1;
                }
            }
        }

        var inSelection = false;
        for (var c = 0; c <= text.length; c++) {
            if (selColStart >= 0) {
                if (c === selColStart && !inSelection) {
                    html += '<span class="selection">';
                    inSelection = true;
                }
                if (c === selColEnd && inSelection) {
                    html += '</span>';
                    inSelection = false;
                }
            }
            if (hasCursor && c === cursorCol) {
                html += '<span class="cursor"></span>';
            }
            if (c < text.length) {
                html += escapeHtml(text[c]);
            }
        }
        if (inSelection) {
            html += '</span>';
        }
        if (text.length === 0 && !hasCursor) {
            html += '\\u200B';
        }
        return html;
    }

    termpaper.on('view', renderView);

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' ||
            e.key === 'Meta') {
            return;
        }
        e.preventDefault();
        termpaper.send('key', {
            key: e.key,
            ctrl: e.ctrlKey || e.metaKey,
            shift: e.shiftKey,
            alt: e.altKey
        });
    });

    document.addEventListener('paste', function(e) {
        e.preventDefault();
        var text = '';
        if (e.clipboardData) {
            text = e.clipboardData.getData('text/plain');
        }
        if (text) {
            termpaper.send('paste', { text: text });
        }
    });

    // Detect iframe resize and compute how many rows fit
    var editorEl = document.querySelector('.editor');
    function computeRows() {
        // Measure actual line height from a temporary element
        var probe = document.createElement('div');
        probe.className = 'line';
        probe.style.visibility = 'hidden';
        probe.textContent = 'X';
        contentEl.appendChild(probe);
        var lineHeight = probe.offsetHeight || 17;
        contentEl.removeChild(probe);
        var totalHeight = editorEl ? editorEl.clientHeight : window.innerHeight;
        return Math.floor(totalHeight / lineHeight);
    }

    var resizeObserver = new ResizeObserver(function() {
        var rows = computeRows();
        if (rows > 0) {
            termpaper.send('resize', { rows: rows });
        }
    });
    if (editorEl) {
        resizeObserver.observe(editorEl);
    }

    termpaper.send('ready', {});
})();
</script>
"""


def main():
    parser = argparse.ArgumentParser(description="Terminal text editor")
    parser.add_argument(
        "-l", "--lines", type=int, default=20,
        help="Number of terminal lines to occupy (default: 20)",
    )
    parser.add_argument(
        "filename", nargs="?", default=None,
        help="File to open on startup (optional)",
    )
    args = parser.parse_args()

    tp = Termpaper()
    editor = Editor(filename=args.filename, visible_rows=args.lines)

    tp.set_content(HTML, rows=args.lines)

    def send_view():
        try:
            view = editor.get_view()
            tp.send("view", view)
        except Exception:
            pass

    @tp.on("resize")
    def on_resize(data):
        rows = data.get("rows", 0)
        if rows > 0:
            editor.visible_rows = rows
            editor._ensure_cursor_visible()
            send_view()

    @tp.on("ready")
    def on_ready(data):
        send_view()

    def _handle_quit():
        if editor.dirty:
            try:
                import tkinter as tk
                from tkinter import messagebox
                root = tk.Tk()
                root.withdraw()
                root.attributes("-topmost", True)
                answer = messagebox.askyesnocancel(
                    "Unsaved Changes",
                    "Save changes before quitting?",
                )
                root.destroy()
                if answer is None:
                    # Cancel — don't quit
                    send_view()
                    return
                if answer:
                    if not editor.save():
                        send_view()
                        return
            except ImportError:
                pass
        tp.close()
        tp._running = False

    @tp.on("key")
    def on_key(data):
        try:
            result = editor.handle_key(data)
        except Exception:
            send_view()
            return
        if result == "quit":
            _handle_quit()
            return
        send_view()
        # If a menu accelerator was pressed, the highlight is now visible.
        # After a short delay, execute the deferred action.
        if editor.pending_menu_action is not None:
            import threading
            def _deferred():
                import time
                time.sleep(0.12)
                result = editor.flush_pending_action()
                if result == "quit":
                    _handle_quit()
                    return
                send_view()
            threading.Thread(target=_deferred, daemon=True).start()

    @tp.on("paste")
    def on_paste(data):
        try:
            text = data.get("text", "")
            if text:
                editor._insert_text(text)
        except Exception:
            pass
        send_view()

    @tp.on("close")
    def on_close(data):
        tp.close()
        tp._running = False

    tp.run()


if __name__ == "__main__":
    main()
