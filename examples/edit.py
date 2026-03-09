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
import fnmatch
import os
import sys
import time
from datetime import datetime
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
        self.word_wrap = True
        self.clipboard = ""

        # Undo/redo state
        self._undo_history = []       # list of snapshots
        self._undo_index = -1         # current position (-1 = before any snapshot)
        self._undo_last_edit_time = 0.0
        self._undo_char_count = 0     # chars typed since last boundary
        self._undo_boundary = True    # force next edit to start a new group
        self._saved_undo_index = -1   # for dirty tracking
        self._in_edit = False         # reentrance guard
        self._new_group = False
        self._pending_summary = ""
        self._undo_typed_buf = ""    # chars typed in current group

        # Escape-to-quit tracking
        self._escape_times = []      # timestamps of recent Escape presses

        # Dialog state
        self.dialog = None           # active dialog state dict or None
        self._dialog_callback = None # callable invoked when dialog completes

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
            ] + ([("Suspend", "u", "suspend")] if sys.platform != "win32" else [])),
            ("Edit", "e", [
                ("Undo", "u", "undo"),
                ("Redo", "r", "redo"),
                ("History", "h", "history"),
                ("─────────", "", ""),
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
        else:
            self._reset_undo_state()

    @property
    def is_dirty(self):
        return self._undo_index != self._saved_undo_index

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
            self._reset_undo_state()
        except FileNotFoundError:
            # New file — remember the name but start empty
            self.lines = [""]
            self.filename = os.path.abspath(path)
            self._reset_undo_state()

    def save(self):
        if self.filename is None:
            return self.save_as()
        try:
            with open(self.filename, "w", encoding="utf-8") as f:
                f.write("\n".join(self.lines))
            self._saved_undo_index = self._undo_index
            return True
        except OSError:
            return False

    def save_as(self):
        def on_result(path):
            if path:
                self.filename = os.path.abspath(path)
                self.save()
        self._open_file_dialog("save", on_result)
        return False  # async — actual save happens in callback

    def open_file(self):
        def on_result(path):
            if path:
                self._load_file(path)
        self._open_file_dialog("open", on_result)

    def new_file(self):
        self.lines = [""]
        self.cursor_line = 0
        self.cursor_col = 0
        self.scroll_top = 0
        self.sel_anchor = None
        self.filename = None
        self._reset_undo_state()

    # ── Dialog system ─────────────────────────────────────────

    def _open_confirm_dialog(self, title, message, buttons, callback):
        self.dialog = {
            "type": "confirm",
            "title": title,
            "message": message,
            "buttons": buttons,
            "focused": 0,
        }
        self._dialog_callback = callback

    def _open_file_dialog(self, mode, callback):
        if mode == "open":
            title = "Open File"
        else:
            title = "Save As"

        if self.filename:
            initial_dir = os.path.dirname(self.filename)
        else:
            initial_dir = os.getcwd()

        initial_filename = ""
        if mode == "save" and self.filename:
            initial_filename = os.path.basename(self.filename)

        entries = self._list_directory(initial_dir, "*.*", False)

        self.dialog = {
            "type": "file",
            "mode": mode,
            "title": title,
            "currentDir": initial_dir,
            "entries": entries,
            "filterPattern": "*.*",
            "filterEditMode": False,
            "filename": initial_filename,
            "selectedIndex": -1,
            "showHidden": False,
            "error": None,
            "pathParts": self._build_path_parts(initial_dir),
            "isWindows": sys.platform == "win32",
            "sortColumn": "name",
            "sortAscending": True,
            "scrollTop": 0,
            "newFolderMode": False,
            "focusZone": "list",
            "searchBuffer": "",
            "searchTime": 0.0,
        }
        self._dialog_callback = callback

    def _list_directory(self, dir_path, filter_pattern, show_hidden):
        try:
            names = os.listdir(dir_path)
        except (PermissionError, OSError) as e:
            if self.dialog:
                self.dialog["error"] = str(e)
            return []

        entries = []
        for name in names:
            # Hide dot-files on non-Windows unless show_hidden
            if not show_hidden and name.startswith(".") and sys.platform != "win32":
                continue

            full = os.path.join(dir_path, name)
            try:
                st = os.stat(full)
                is_dir = os.path.isdir(full)
            except (PermissionError, OSError):
                continue

            # Filter: dirs always shown, files must match pattern
            if not is_dir:
                if filter_pattern and filter_pattern != "*.*":
                    if not fnmatch.fnmatch(name.lower(), filter_pattern.lower()):
                        continue

            mtime = datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M")
            _, ext = os.path.splitext(name)
            entries.append({
                "name": name,
                "isDir": is_dir,
                "size": st.st_size if not is_dir else 0,
                "modified": mtime,
                "ext": ext.lower(),
            })

        # Sort: directories first, then files; within each group, by sort column
        entries = self._sort_entries(entries)
        return entries

    def _sort_entries(self, entries):
        if not self.dialog:
            return sorted(entries, key=lambda e: (not e["isDir"], e["name"].lower()))
        col = self.dialog.get("sortColumn", "name")
        asc = self.dialog.get("sortAscending", True)

        def sort_key(e):
            if col == "name":
                val = e["name"].lower()
            elif col == "size":
                val = e["size"]
            elif col == "modified":
                val = e["modified"]
            else:
                val = e["name"].lower()
            return (not e["isDir"], val)

        entries.sort(key=sort_key, reverse=not asc)
        # Always keep dirs first regardless of sort direction
        dirs = [e for e in entries if e["isDir"]]
        files = [e for e in entries if not e["isDir"]]
        if not asc:
            dirs.reverse()
        return dirs + files

    def _build_path_parts(self, dir_path):
        dir_path = os.path.abspath(dir_path)
        if sys.platform == "win32":
            # "C:\Users\Sean" → ["C:", "Users", "Sean"]
            drive, tail = os.path.splitdrive(dir_path)
            parts = [drive] if drive else []
            if tail and tail != os.sep:
                parts += [p for p in tail.split(os.sep) if p]
            elif not drive:
                parts = [os.sep]
            return parts
        else:
            # "/home/user" → ["/", "home", "user"]
            parts = ["/"]
            tail = dir_path.lstrip("/")
            if tail:
                parts += tail.split("/")
            return parts

    def _path_from_parts(self, parts, index):
        if sys.platform == "win32":
            if index == 0:
                return parts[0] + os.sep
            return os.path.join(parts[0] + os.sep, *parts[1:index + 1])
        else:
            if index == 0:
                return "/"
            return "/" + "/".join(parts[1:index + 1])

    @staticmethod
    def _format_file_size(size):
        if size < 1024:
            return f"{size} B"
        elif size < 1024 * 1024:
            return f"{size / 1024:.1f} KB"
        elif size < 1024 * 1024 * 1024:
            return f"{size / (1024 * 1024):.1f} MB"
        else:
            return f"{size / (1024 * 1024 * 1024):.1f} GB"

    def _refresh_file_list(self):
        d = self.dialog
        pattern = d.get("filterPattern", "*.*")
        d["error"] = None
        d["entries"] = self._list_directory(d["currentDir"], pattern, d["showHidden"])
        d["selectedIndex"] = -1
        d["scrollTop"] = 0
        d["newFolderMode"] = False
        d["pathParts"] = self._build_path_parts(d["currentDir"])

    def _navigate_to(self, path):
        path = os.path.abspath(path)
        if os.path.isdir(path):
            self.dialog["currentDir"] = path
            self._refresh_file_list()

    def _handle_dialog_action(self, data):
        action = data.get("action", "")
        d = self.dialog
        if d is None:
            return

        if d["type"] == "confirm":
            if action == "confirm":
                value = data.get("value")
                cb = self._dialog_callback
                self.dialog = None
                self._dialog_callback = None
                if cb:
                    cb(value)
            elif action == "focus":
                idx = data.get("index", 0)
                d["focused"] = idx
            elif action == "cancel":
                cb = self._dialog_callback
                self.dialog = None
                self._dialog_callback = None
                if cb:
                    cb(None)

        elif d["type"] == "file":
            if action == "navigate":
                idx = data.get("index", -1)
                if 0 <= idx < len(d["entries"]):
                    entry = d["entries"][idx]
                    if entry["isDir"]:
                        target = os.path.join(d["currentDir"], entry["name"])
                        self._navigate_to(target)
            elif action == "up":
                parent = os.path.dirname(d["currentDir"])
                self._navigate_to(parent)
            elif action == "home":
                home = os.path.expanduser("~")
                self._navigate_to(home)
            elif action == "select":
                idx = data.get("index", -1)
                if 0 <= idx < len(d["entries"]):
                    d["selectedIndex"] = idx
                    entry = d["entries"][idx]
                    if not entry["isDir"]:
                        d["filename"] = entry["name"]
            elif action == "submit":
                filename = data.get("filename", d.get("filename", ""))
                if not filename:
                    return
                full_path = os.path.join(d["currentDir"], filename)
                # If it's a directory, navigate into it
                if os.path.isdir(full_path):
                    self._navigate_to(full_path)
                    return
                # Save mode: check for overwrite
                if d["mode"] == "save" and os.path.exists(full_path):
                    original_callback = self._dialog_callback
                    def on_overwrite(value):
                        if value == "yes":
                            self.dialog = None
                            self._dialog_callback = None
                            if original_callback:
                                original_callback(full_path)
                        else:
                            # Reopen file dialog
                            self.dialog = d
                            self._dialog_callback = original_callback
                    self._open_confirm_dialog(
                        "Confirm Save As",
                        f"{os.path.basename(full_path)} already exists.\nDo you want to replace it?",
                        [
                            {"label": "Yes", "value": "yes", "style": "primary"},
                            {"label": "No", "value": "no", "style": "default"},
                        ],
                        on_overwrite,
                    )
                    return
                # Complete
                cb = self._dialog_callback
                self.dialog = None
                self._dialog_callback = None
                if cb:
                    cb(full_path)
            elif action == "cancel":
                cb = self._dialog_callback
                self.dialog = None
                self._dialog_callback = None
                if cb:
                    cb(None)
            elif action == "set_filter":
                pattern = data.get("pattern", "*.*").strip()
                if pattern:
                    d["filterPattern"] = pattern
                d["filterEditMode"] = False
                self._refresh_file_list()
            elif action == "filter_edit_mode":
                d["filterEditMode"] = True
            elif action == "cancel_filter_edit":
                d["filterEditMode"] = False
            elif action == "toggle_hidden":
                d["showHidden"] = not d["showHidden"]
                self._refresh_file_list()
            elif action == "new_folder":
                name = data.get("name", "").strip()
                d["newFolderMode"] = False
                if name:
                    try:
                        os.makedirs(os.path.join(d["currentDir"], name), exist_ok=True)
                        self._refresh_file_list()
                    except OSError as e:
                        d["error"] = str(e)
            elif action == "new_folder_mode":
                d["newFolderMode"] = True
            elif action == "cancel_new_folder":
                d["newFolderMode"] = False
            elif action == "set_filename":
                d["filename"] = data.get("value", "")
            elif action == "navigate_path":
                path_index = data.get("pathIndex")
                if path_index is not None:
                    path = self._path_from_parts(d["pathParts"], path_index)
                    self._navigate_to(path)
                else:
                    path = data.get("path", "")
                    if path:
                        self._navigate_to(path)
            elif action == "sort":
                col = data.get("column", "name")
                if d["sortColumn"] == col:
                    d["sortAscending"] = not d["sortAscending"]
                else:
                    d["sortColumn"] = col
                    d["sortAscending"] = True
                d["entries"] = self._sort_entries(d["entries"])
            elif action == "scroll":
                delta = data.get("delta", 0)
                total = len(d["entries"])
                lr = self._file_dialog_list_rows()
                st = d.get("scrollTop", 0) + delta
                st = max(0, min(st, max(0, total - lr)))
                d["scrollTop"] = st

        elif d["type"] == "history":
            if action == "select":
                idx = data.get("index", -1)
                if 0 <= idx < len(self._undo_history):
                    d["selectedIndex"] = idx
                    self._ensure_history_scroll()
            elif action == "submit":
                idx = d.get("selectedIndex", -1)
                self.dialog = None
                self._dialog_callback = None
                if 0 <= idx < len(self._undo_history):
                    self._restore_snapshot(self._undo_history[idx])
                    self._undo_index = idx
                    self._undo_boundary = True
            elif action == "cancel":
                self.dialog = None
                self._dialog_callback = None
            elif action == "scroll":
                delta = data.get("delta", 0)
                total = len(self._undo_history)
                lr = self._history_dialog_list_rows()
                st = d.get("scrollTop", 0) + delta
                st = max(0, min(st, max(0, total - lr)))
                d["scrollTop"] = st

    def _handle_dialog_key(self, data):
        key = data.get("key", "")
        d = self.dialog
        if d is None:
            return None

        if d["type"] == "confirm":
            shift = data.get("shift", False)
            if key == "Tab":
                if shift:
                    d["focused"] = (d["focused"] - 1) % len(d["buttons"])
                else:
                    d["focused"] = (d["focused"] + 1) % len(d["buttons"])
            elif key == "ArrowRight":
                d["focused"] = (d["focused"] + 1) % len(d["buttons"])
            elif key == "ArrowLeft":
                d["focused"] = (d["focused"] - 1) % len(d["buttons"])
            elif key == "Enter":
                btn = d["buttons"][d["focused"]]
                self._handle_dialog_action({"action": "confirm", "value": btn["value"]})
            elif key == "Escape":
                self._handle_dialog_action({"action": "cancel"})
            return None

        elif d["type"] == "file":
            zones = self._focus_zones()
            zone = d.get("focusZone", "list")
            shift = data.get("shift", False)

            # Tab / Shift+Tab cycle focus zones
            if key == "Tab":
                # Sync filename if JS sent it (when tabbing away from input)
                fn = data.get("filename")
                if fn is not None:
                    d["filename"] = fn
                try:
                    zi = zones.index(zone)
                except ValueError:
                    zi = 0
                if shift:
                    zi = (zi - 1) % len(zones)
                else:
                    zi = (zi + 1) % len(zones)
                d["focusZone"] = zones[zi]
                return None

            if key == "Escape":
                self._handle_dialog_action({"action": "cancel"})
                return None

            # Dispatch based on focused zone
            if zone == "list":
                if key == "ArrowLeft" and not shift:
                    try:
                        zi = zones.index(zone)
                    except ValueError:
                        zi = 0
                    zi = (zi - 1) % len(zones)
                    d["focusZone"] = zones[zi]
                    return None
                elif key == "ArrowRight" and not shift:
                    try:
                        zi = zones.index(zone)
                    except ValueError:
                        zi = 0
                    zi = (zi + 1) % len(zones)
                    d["focusZone"] = zones[zi]
                    return None
                elif key == "ArrowUp" and shift:
                    # Shift+Up: previous search match
                    if d.get("searchBuffer"):
                        self._jump_to_search_match(forward=False, from_current=True)
                elif key == "ArrowDown" and shift:
                    # Shift+Down: next search match
                    if d.get("searchBuffer"):
                        self._jump_to_search_match(forward=True, from_current=True)
                elif key == "ArrowUp":
                    if d["selectedIndex"] > 0:
                        d["selectedIndex"] -= 1
                    elif d["selectedIndex"] == -1 and len(d["entries"]) > 0:
                        d["selectedIndex"] = 0
                    self._update_filename_from_selection()
                    self._ensure_dialog_scroll()
                elif key == "ArrowDown":
                    if d["selectedIndex"] < len(d["entries"]) - 1:
                        d["selectedIndex"] += 1
                    self._update_filename_from_selection()
                    self._ensure_dialog_scroll()
                elif key == "PageUp":
                    lr = self._file_dialog_list_rows()
                    if d["selectedIndex"] <= 0:
                        d["selectedIndex"] = 0
                    else:
                        d["selectedIndex"] = max(0, d["selectedIndex"] - lr)
                    self._update_filename_from_selection()
                    self._ensure_dialog_scroll()
                elif key == "PageDown":
                    lr = self._file_dialog_list_rows()
                    last = len(d["entries"]) - 1
                    if last >= 0:
                        if d["selectedIndex"] < 0:
                            d["selectedIndex"] = min(last, lr - 1)
                        else:
                            d["selectedIndex"] = min(last, d["selectedIndex"] + lr)
                        self._update_filename_from_selection()
                    self._ensure_dialog_scroll()
                elif key == "Home":
                    if len(d["entries"]) > 0:
                        d["selectedIndex"] = 0
                        self._update_filename_from_selection()
                        self._ensure_dialog_scroll()
                elif key == "End":
                    if len(d["entries"]) > 0:
                        d["selectedIndex"] = len(d["entries"]) - 1
                        self._update_filename_from_selection()
                        self._ensure_dialog_scroll()
                elif key == "Enter":
                    if 0 <= d["selectedIndex"] < len(d["entries"]):
                        entry = d["entries"][d["selectedIndex"]]
                        if entry["isDir"]:
                            self._handle_dialog_action({"action": "navigate", "index": d["selectedIndex"]})
                        else:
                            self._handle_dialog_action({"action": "submit", "filename": entry["name"]})
                    elif d["filename"]:
                        self._handle_dialog_action({"action": "submit", "filename": d["filename"]})
                elif key == "Backspace":
                    self._handle_dialog_action({"action": "up"})
                elif len(key) == 1 and not data.get("ctrl", False):
                    # Type-to-search in file list
                    self._search_file_list(key)
            elif zone == "filename":
                # Filename input handles its own keys in JS;
                # only keys that slip through (shouldn't normally happen)
                if key == "Enter":
                    if d["filename"]:
                        self._handle_dialog_action({"action": "submit", "filename": d["filename"]})
            else:
                # A button zone — arrows cycle focus, Enter activates
                if key == "ArrowLeft":
                    try:
                        zi = zones.index(zone)
                    except ValueError:
                        zi = 0
                    zi = (zi - 1) % len(zones)
                    d["focusZone"] = zones[zi]
                    return None
                elif key == "ArrowRight":
                    try:
                        zi = zones.index(zone)
                    except ValueError:
                        zi = 0
                    zi = (zi + 1) % len(zones)
                    d["focusZone"] = zones[zi]
                    return None
                elif key == "Enter":
                    if zone == "up":
                        self._handle_dialog_action({"action": "up"})
                    elif zone == "home":
                        self._handle_dialog_action({"action": "home"})
                    elif zone == "folder":
                        d["newFolderMode"] = True
                    elif zone == "hidden":
                        self._handle_dialog_action({"action": "toggle_hidden"})
                    elif zone == "filter":
                        d["filterEditMode"] = True
                    elif zone == "sort_name":
                        self._handle_dialog_action({"action": "sort", "column": "name"})
                    elif zone == "sort_size":
                        self._handle_dialog_action({"action": "sort", "column": "size"})
                    elif zone == "sort_modified":
                        self._handle_dialog_action({"action": "sort", "column": "modified"})
                    elif zone == "submit":
                        self._handle_dialog_action({"action": "submit", "filename": d.get("filename", "")})
                    elif zone == "cancel":
                        self._handle_dialog_action({"action": "cancel"})
            return None

        elif d["type"] == "history":
            zones = ["list", "submit", "cancel"]
            zone = d.get("focusZone", "list")
            shift = data.get("shift", False)
            total = len(self._undo_history)

            if key == "Tab":
                try:
                    zi = zones.index(zone)
                except ValueError:
                    zi = 0
                if shift:
                    zi = (zi - 1) % len(zones)
                else:
                    zi = (zi + 1) % len(zones)
                d["focusZone"] = zones[zi]
                return None

            if key == "Escape":
                self._handle_dialog_action({"action": "cancel"})
                return None

            if zone == "list":
                lr = self._history_dialog_list_rows()
                if key == "ArrowUp":
                    if d["selectedIndex"] > 0:
                        d["selectedIndex"] -= 1
                    self._ensure_history_scroll()
                elif key == "ArrowDown":
                    if d["selectedIndex"] < total - 1:
                        d["selectedIndex"] += 1
                    self._ensure_history_scroll()
                elif key == "PageUp":
                    d["selectedIndex"] = max(0, d["selectedIndex"] - lr)
                    self._ensure_history_scroll()
                elif key == "PageDown":
                    d["selectedIndex"] = min(total - 1, d["selectedIndex"] + lr)
                    self._ensure_history_scroll()
                elif key == "Home":
                    d["selectedIndex"] = 0
                    self._ensure_history_scroll()
                elif key == "End":
                    d["selectedIndex"] = max(0, total - 1)
                    self._ensure_history_scroll()
                elif key == "Enter":
                    self._handle_dialog_action({"action": "submit"})
            else:
                if key == "ArrowLeft" or key == "ArrowRight":
                    try:
                        zi = zones.index(zone)
                    except ValueError:
                        zi = 0
                    if key == "ArrowLeft":
                        zi = (zi - 1) % len(zones)
                    else:
                        zi = (zi + 1) % len(zones)
                    d["focusZone"] = zones[zi]
                elif key == "Enter":
                    if zone == "submit":
                        self._handle_dialog_action({"action": "submit"})
                    elif zone == "cancel":
                        self._handle_dialog_action({"action": "cancel"})
            return None

        return None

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
        if self.dialog and self.dialog["type"] == "confirm":
            rows -= 3  # reserve 3 for inline confirm bar
        return max(rows, 1)

    def _file_dialog_list_rows(self):
        """How many file entry rows fit in the file dialog."""
        return max(self._body_rows() - 8, 1)

    def _ensure_dialog_scroll(self):
        """Keep selectedIndex visible within the file dialog's scroll window."""
        d = self.dialog
        if not d or d["type"] != "file":
            return
        lr = self._file_dialog_list_rows()
        idx = d["selectedIndex"]
        if idx < 0:
            return
        st = d.get("scrollTop", 0)
        if idx < st:
            d["scrollTop"] = idx
        elif idx >= st + lr:
            d["scrollTop"] = idx - lr + 1
        if d["scrollTop"] < 0:
            d["scrollTop"] = 0

    def _focus_zones(self):
        """Return ordered list of focus zone names for the file dialog."""
        d = self.dialog
        zones = ["up", "home", "folder"]
        if not d.get("isWindows", True):
            zones.append("hidden")
        zones.append("filter")
        zones.extend(["sort_name", "sort_size", "sort_modified"])
        zones.extend(["list", "filename", "submit", "cancel"])
        return zones

    def _update_filename_from_selection(self):
        """Set filename from the currently selected file entry (if it's a file)."""
        d = self.dialog
        if 0 <= d["selectedIndex"] < len(d["entries"]):
            entry = d["entries"][d["selectedIndex"]]
            if not entry["isDir"]:
                d["filename"] = entry["name"]

    def _search_file_list(self, char):
        """Append char to the search buffer (with 2s timeout) and jump to match."""
        d = self.dialog
        now = time.time()
        if now - d.get("searchTime", 0) > 2.0:
            d["searchBuffer"] = ""
        d["searchBuffer"] += char.lower()
        d["searchTime"] = now
        self._jump_to_search_match(forward=True, from_current=False)

    def _jump_to_search_match(self, forward=True, from_current=False):
        """Find and select the next/prev entry whose name contains searchBuffer."""
        d = self.dialog
        buf = d.get("searchBuffer", "")
        if not buf or not d["entries"]:
            return
        n = len(d["entries"])
        # Start searching from the entry after/before the current selection
        cur = d["selectedIndex"]
        if from_current:
            start = (cur + (1 if forward else -1)) % n if cur >= 0 else 0
        else:
            # For fresh typing, search from current or start
            start = cur if cur >= 0 else 0
        step = 1 if forward else -1
        for offset in range(n):
            idx = (start + offset * step) % n
            if d["entries"][idx]["name"].lower().find(buf) != -1:
                d["selectedIndex"] = idx
                self._update_filename_from_selection()
                self._ensure_dialog_scroll()
                return

    def _open_history_dialog(self):
        # Capture current state if there are unsaved edits since last snapshot
        # Don't truncate redo history — just append at the tip
        if self._undo_index >= 0 and self._undo_index == len(self._undo_history) - 1:
            top = self._undo_history[self._undo_index]
            if self.lines != top["lines"]:
                snap = self._make_snapshot("current typing")
                self._undo_history.append(snap)
                self._undo_index = len(self._undo_history) - 1
        self.dialog = {
            "type": "history",
            "selectedIndex": self._undo_index,
            "scrollTop": 0,
            "focusZone": "list",
        }
        self._dialog_callback = None

    def _history_dialog_list_rows(self):
        return max(self._body_rows() - 6, 1)

    def _ensure_history_scroll(self):
        d = self.dialog
        if not d or d["type"] != "history":
            return
        lr = self._history_dialog_list_rows()
        idx = d["selectedIndex"]
        if idx < 0:
            return
        st = d.get("scrollTop", 0)
        if idx < st:
            d["scrollTop"] = idx
        elif idx >= st + lr:
            d["scrollTop"] = idx - lr + 1
        if d["scrollTop"] < 0:
            d["scrollTop"] = 0

    def _ensure_cursor_visible(self):
        body_rows = self._body_rows()
        if self.cursor_line < self.scroll_top:
            self.scroll_top = self.cursor_line
        elif self.cursor_line >= self.scroll_top + body_rows:
            self.scroll_top = self.cursor_line - body_rows + 1
        if self.scroll_top < 0:
            self.scroll_top = 0

    # ── Undo/Redo ─────────────────────────────────────────────

    def _reset_undo_state(self):
        # Push initial state as history[0] so undo can return to it
        snap = self._make_snapshot("initial state")
        self._undo_history = [snap]
        self._undo_index = 0
        self._saved_undo_index = 0
        self._undo_last_edit_time = 0.0
        self._undo_char_count = 0
        self._undo_boundary = True
        self._in_edit = False

    def _make_snapshot(self, summary=""):
        return {
            "lines": [l for l in self.lines],
            "cursor_line": self.cursor_line,
            "cursor_col": self.cursor_col,
            "sel_anchor": self.sel_anchor,
            "summary": summary,
            "time": time.time(),
        }

    def _restore_snapshot(self, snap):
        self.lines = [l for l in snap["lines"]]
        self.cursor_line = snap["cursor_line"]
        self.cursor_col = snap["cursor_col"]
        self.sel_anchor = snap["sel_anchor"]
        self._clamp_cursor()
        self._ensure_cursor_visible()

    def _push_undo_snapshot(self, summary=""):
        """Capture current state and append to history (for history dialog)."""
        snap = self._make_snapshot(summary)
        del self._undo_history[self._undo_index + 1:]
        self._undo_history.append(snap)
        self._undo_index = len(self._undo_history) - 1

    def _before_edit(self, char=None, summary=""):
        """Call before any mutation. Determines if a new undo group starts."""
        if self._in_edit:
            return
        self._in_edit = True
        now = time.time()
        need_boundary = False
        if self._undo_boundary:
            need_boundary = True
        elif char is None:
            need_boundary = True
        elif len(char) > 1:
            need_boundary = True
        elif now - self._undo_last_edit_time > 2.0:
            need_boundary = True
        elif len(char) == 1 and not char.isalnum() and char != ' ':
            need_boundary = True
        elif self._undo_char_count >= 80:
            need_boundary = True

        if need_boundary:
            if not summary:
                if char is not None and len(char) > 1:
                    summary = "paste" if '\n' in char or len(char) > 4 else f"typed '{char}'"
                elif char is not None:
                    summary = "typed"  # will be updated with typed buf
                else:
                    summary = "typed text"
            self._pending_summary = summary
            self._new_group = True
            self._undo_char_count = 0
            self._undo_typed_buf = ""
        else:
            self._new_group = False

        # Accumulate typed characters for summary
        if char is not None and len(char) >= 1:
            self._undo_typed_buf += char

        self._undo_last_edit_time = now
        if char is not None and len(char) == 1 and (char.isalnum() or char == ' '):
            self._undo_char_count += 1

    def _after_edit(self):
        """Call after any mutation. Pushes post-edit state for new groups."""
        summary = self._pending_summary
        # Update "typed" summaries with the last 16 chars from the buffer
        if self._undo_typed_buf and summary == "typed":
            buf = self._undo_typed_buf[-16:]
            summary = f"typed '{buf}'"
        if self._new_group:
            # Push the post-edit state as a new undo point
            snap = self._make_snapshot(summary)
            del self._undo_history[self._undo_index + 1:]
            self._undo_history.append(snap)
            self._undo_index = len(self._undo_history) - 1
        else:
            # Same group — update the tip snapshot in place
            if self._undo_index >= 0 and self._undo_index == len(self._undo_history) - 1:
                snap = self._undo_history[self._undo_index]
                snap["lines"] = [l for l in self.lines]
                snap["cursor_line"] = self.cursor_line
                snap["cursor_col"] = self.cursor_col
                snap["sel_anchor"] = self.sel_anchor
                if self._undo_typed_buf and snap["summary"].startswith("typed"):
                    buf = self._undo_typed_buf[-16:]
                    snap["summary"] = f"typed '{buf}'"
        self._in_edit = False
        self._undo_boundary = False

    def _undo(self):
        if self._undo_index <= 0:
            return
        self._undo_index -= 1
        self._restore_snapshot(self._undo_history[self._undo_index])
        self._undo_boundary = True

    def _redo(self):
        if self._undo_index >= len(self._undo_history) - 1:
            return
        self._undo_index += 1
        self._restore_snapshot(self._undo_history[self._undo_index])
        self._undo_boundary = True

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
        self._clamp_cursor()
        return True

    # ── Text insertion ────────────────────────────────────────

    def _insert_text(self, text):
        self._before_edit(text)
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
        self._clamp_cursor()
        self._ensure_cursor_visible()
        self._after_edit()

    # ── Key dispatch ──────────────────────────────────────────

    def handle_key(self, data):
        """Process a key event. Returns 'quit', 'copy', 'force_quit', or None."""
        key = data.get("key", "")

        # ── 4× Escape within 2s → force quit without saving ──
        if key == "Escape":
            now = time.time()
            self._escape_times.append(now)
            # Keep only presses within last 2 seconds
            self._escape_times = [t for t in self._escape_times if now - t <= 1.0]
            if len(self._escape_times) >= 4:
                self._escape_times = []
                return "force_quit"
        else:
            self._escape_times = []

        # Dialog intercepts all keys when open
        if self.dialog is not None:
            return self._handle_dialog_key(data)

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
            if lk == "z":
                if shift:
                    self._redo()
                else:
                    self._undo()
                return None
            if lk == "y":
                self._redo()
                return None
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
                    self._before_edit(None, "cut")
                    self._delete_selection()
                    self._after_edit()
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
            self._before_edit(None, "new line")
            self._delete_selection()
            line = self.lines[self.cursor_line]
            self.lines[self.cursor_line] = line[:self.cursor_col]
            self.lines.insert(self.cursor_line + 1, line[self.cursor_col:])
            self.cursor_line += 1
            self.cursor_col = 0
            self._ensure_cursor_visible()
            self._after_edit()
            return None

        # ── Backspace ──
        if key == "Backspace":
            self._before_edit(None, "backspace")
            if self._delete_selection():
                self._ensure_cursor_visible()
                self._after_edit()
                return None
            if self.cursor_col > 0:
                line = self.lines[self.cursor_line]
                self.lines[self.cursor_line] = (
                    line[:self.cursor_col - 1] + line[self.cursor_col:]
                )
                self.cursor_col -= 1
            elif self.cursor_line > 0:
                prev = self.lines[self.cursor_line - 1]
                self.cursor_col = len(prev)
                self.lines[self.cursor_line - 1] = prev + self.lines[self.cursor_line]
                del self.lines[self.cursor_line]
                self.cursor_line -= 1
            self._ensure_cursor_visible()
            self._after_edit()
            return None

        # ── Delete ──
        if key == "Delete":
            self._before_edit(None, "delete")
            if self._delete_selection():
                self._ensure_cursor_visible()
                self._after_edit()
                return None
            line = self.lines[self.cursor_line]
            if self.cursor_col < len(line):
                self.lines[self.cursor_line] = (
                    line[:self.cursor_col] + line[self.cursor_col + 1:]
                )
            elif self.cursor_line < len(self.lines) - 1:
                self.lines[self.cursor_line] = line + self.lines[self.cursor_line + 1]
                del self.lines[self.cursor_line + 1]
            self._after_edit()
            return None

        # ── Tab / Shift+Tab ──
        if key == "Tab":
            if shift:
                self._before_edit(None, "outdent")
                # Outdent: remove up to 4 leading spaces
                line = self.lines[self.cursor_line]
                removed = 0
                while removed < 4 and line.startswith(" "):
                    line = line[1:]
                    removed += 1
                self.lines[self.cursor_line] = line
                self.cursor_col = max(0, self.cursor_col - removed)
                self._after_edit()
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
        if action == "undo":
            self._undo()
        elif action == "redo":
            self._redo()
        elif action == "history":
            self._open_history_dialog()
        elif action == "new":
            self.new_file()
        elif action == "open":
            self.open_file()
        elif action == "save":
            self.save()
        elif action == "save_as":
            self.save_as()
        elif action == "quit":
            return "quit"
        elif action == "suspend":
            return "suspend"
        elif action == "select_all":
            self.sel_anchor = (0, 0)
            self.cursor_line = len(self.lines) - 1
            self.cursor_col = len(self.lines[-1])
        elif action == "cut":
            txt = self._get_selected_text()
            if txt:
                self.clipboard = txt
                self._before_edit(None, "cut")
                self._delete_selection()
                self._after_edit()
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
        mod = " [modified]" if self.is_dirty else ""
        status = f"Ln {self.cursor_line + 1}, Col {self.cursor_col + 1} | {name}{mod}"

        # Menu structure for JS
        menus_data = []
        for m_name, m_accel, m_items in self.menus:
            menus_data.append({
                "name": m_name,
                "accel": m_accel,
                "items": [{"name": i[0], "accel": i[1]} for i in m_items],
            })

        # Compute dialog payload — for file dialogs, send only visible entries
        dialog_payload = self.dialog
        if self.dialog and self.dialog["type"] == "file":
            d = self.dialog
            lr = self._file_dialog_list_rows()
            st = d.get("scrollTop", 0)
            visible_entries = d["entries"][st:st + lr]
            dialog_payload = {k: v for k, v in d.items() if k != "entries"}
            dialog_payload["visibleEntries"] = visible_entries
            dialog_payload["listRows"] = lr
            dialog_payload["totalEntries"] = len(d["entries"])
        elif self.dialog and self.dialog["type"] == "history":
            d = self.dialog
            lr = self._history_dialog_list_rows()
            st = d.get("scrollTop", 0)
            total = len(self._undo_history)
            visible_items = []
            for i in range(st, min(st + lr, total)):
                snap = self._undo_history[i]
                t = time.localtime(snap["time"])
                visible_items.append({
                    "index": i,
                    "summary": snap["summary"] or f"edit #{i + 1}",
                    "time": time.strftime("%H:%M:%S", t),
                    "current": (i == self._undo_index),
                })
            dialog_payload = {
                "type": "history",
                "selectedIndex": d["selectedIndex"],
                "scrollTop": st,
                "focusZone": d.get("focusZone", "list"),
                "listRows": lr,
                "totalEntries": total,
                "undoIndex": self._undo_index,
                "visibleItems": visible_items,
            }

        return {
            "lines": visible,
            "lineNumbers": line_numbers,
            "scrollTop": self.scroll_top,
            "totalLines": len(self.lines),
            "cursorLine": self.cursor_line - self.scroll_top,
            "cursorCol": self.cursor_col,
            "selStart": sel_start,
            "selEnd": sel_end,
            "dirty": self.is_dirty,
            "wordWrap": self.word_wrap,
            "statusText": status,
            "bodyRows": body_rows,
            "menuOpen": self.menu_open,
            "menuIndex": self.menu_index,
            "menuItemIndex": self.menu_item_index,
            "menus": menus_data,
            "dialog": dialog_payload,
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

    /* ── Confirm bar (inline bottom panel) ── */
    .confirm-bar {
        flex-shrink: 0;
        background: #000;
        color: #fff;
        font: 12pt Consolas, 'Courier New', monospace;
    }
    .cb-line {
        height: 1.4em;
        line-height: 1.4em;
        white-space: pre;
        padding: 0 4px;
        overflow: hidden;
    }
    .cb-sep { color: #555; }
    .cb-btn {
        cursor: pointer;
        padding: 0 2px;
    }
    .cb-btn:hover { background: #333; }
    .cb-btn.focused {
        background: #094771;
        color: #fff;
    }

    /* ── File dialog (inline, replaces body) ── */
    .file-dialog {
        flex-direction: column;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        font: 12pt Consolas, 'Courier New', monospace;
        background: #000;
        color: #fff;
    }
    .fd-line {
        height: 1.4em;
        line-height: 1.4em;
        white-space: nowrap;
        padding: 0 4px;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .fd-title { color: #888; }
    .fd-path .fd-part {
        color: #80bfff;
        cursor: pointer;
    }
    .fd-path .fd-part:hover { text-decoration: underline; }
    .fd-path .fd-sep { color: #555; }
    .fd-toolbar {
        display: flex;
        align-items: center;
    }
    .fd-tbtn {
        cursor: pointer;
        color: #aaa;
        margin-right: 4px;
    }
    .fd-tbtn:hover { color: #fff; }
    .fd-header { color: #888; user-select: none; }
    .fd-hcol { cursor: pointer; }
    .fd-hcol:hover { color: #fff; }
    .fd-entry { cursor: pointer; }
    .fd-entry:hover { background: #222; }
    .fd-entry.selected { background: #094771; color: #fff; }
    .fd-entry.current .fd-marker { color: #4fc3f7; font-weight: bold; }
    .fd-input-row { display: flex; align-items: center; }
    .fd-input-row input {
        background: #111;
        border: 1px solid #555;
        color: #fff;
        font: 12pt Consolas, 'Courier New', monospace;
        padding: 0 4px;
        outline: none;
        height: 1.4em;
        line-height: 1.4em;
        flex: 1;
    }
    .fd-input-row input:focus { border-color: #0078d4; }
    .fd-actions {
        display: flex;
        align-items: center;
    }
    .fd-abtn {
        cursor: pointer;
        color: #aaa;
        margin-right: 4px;
    }
    .fd-abtn:hover { color: #fff; }
    .fd-abtn.primary { color: #4fc3f7; }
    .fd-error { color: #f88; background: #2a0000; }
    .fd-nf-input {
        background: #111;
        border: 1px solid #555;
        color: #fff;
        font: 12pt Consolas, 'Courier New', monospace;
        padding: 0 4px;
        outline: none;
        height: 1.4em;
        line-height: 1.4em;
        width: 150px;
    }
    .fd-nf-input:focus { border-color: #0078d4; }
    .fd-filter-input {
        background: #111;
        border: 1px solid #555;
        color: #fff;
        font: 12pt Consolas, 'Courier New', monospace;
        padding: 0 4px;
        outline: none;
        height: 1.4em;
        line-height: 1.4em;
        width: 100px;
    }
    .fd-filter-input:focus { border-color: #0078d4; }
    .fd-hcol.focused,
    .fd-tbtn.focused, .fd-abtn.focused {
        background: #094771;
        color: #fff;
    }
    .fd-list-area { /* wrapper for file entries */ }
    .fd-list-area.focused {
        box-shadow: inset 2px 0 0 #0078d4;
    }
</style>

<div class="editor">
    <div class="body" id="body">
        <div class="gutter" id="gutter"></div>
        <div class="content" id="content"></div>
    </div>
    <div class="file-dialog" id="filedialog" style="display:none"></div>
    <div class="confirm-bar" id="confirmbar" style="display:none"></div>
    <div class="menu-bar" id="menubar"></div>
    <div class="status-bar" id="status"></div>
</div>

<script>
(function() {
    var gutterEl = document.getElementById('gutter');
    var contentEl = document.getElementById('content');
    var statusEl = document.getElementById('status');
    var menubarEl = document.getElementById('menubar');
    var bodyEl = document.getElementById('body');
    var fileDialogEl = document.getElementById('filedialog');
    var confirmBarEl = document.getElementById('confirmbar');

    termpaper.trapEscape(false);

    function escapeHtml(s) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function formatSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
        return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    }

    function sortIndicator(dialog, col) {
        if (dialog.sortColumn !== col) return '';
        return dialog.sortAscending ? ' \\u25B2' : ' \\u25BC';
    }

    var SEP = '\\u2500';

    function renderView(data) {
        if (data.dialog && data.dialog.type === 'file') {
            // File dialog replaces entire body
            bodyEl.style.display = 'none';
            fileDialogEl.style.display = 'flex';
            confirmBarEl.style.display = 'none';
            renderFileDialogInline(data.dialog);
        } else if (data.dialog && data.dialog.type === 'history') {
            bodyEl.style.display = 'none';
            fileDialogEl.style.display = 'flex';
            confirmBarEl.style.display = 'none';
            renderHistoryDialog(data.dialog);
        } else {
            // Normal editor view
            bodyEl.style.display = 'flex';
            fileDialogEl.style.display = 'none';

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

            // Confirm bar
            if (data.dialog && data.dialog.type === 'confirm') {
                confirmBarEl.style.display = 'block';
                renderConfirmBarInline(data.dialog);
            } else {
                confirmBarEl.style.display = 'none';
            }
        }

        statusEl.textContent = data.statusText || '';

        // Menu bar rendering
        if (data.menuOpen && data.menus) {
            menubarEl.classList.add('visible');
            var mhtml = '';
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

    // ── Inline confirm bar ──

    function renderConfirmBarInline(dialog) {
        var sepLine = SEP.repeat(120);
        var html = '';
        html += '<div class="cb-line cb-sep">' + sepLine + '</div>';
        html += '<div class="cb-line"> ' + escapeHtml(dialog.message) + '</div>';
        html += '<div class="cb-line"> ';
        for (var i = 0; i < dialog.buttons.length; i++) {
            var btn = dialog.buttons[i];
            var focused = (i === dialog.focused);
            if (i > 0) html += '  ';
            var cls = 'cb-btn' + (focused ? ' focused' : '');
            if (focused) {
                html += '<span class="' + cls + '" data-value="' + escapeHtml(btn.value) + '">[&gt;' + escapeHtml(btn.label) + '&lt;]</span>';
            } else {
                html += '<span class="' + cls + '" data-value="' + escapeHtml(btn.value) + '">[' + escapeHtml(btn.label) + ']</span>';
            }
        }
        html += '</div>';
        confirmBarEl.innerHTML = html;

        confirmBarEl.querySelectorAll('.cb-btn').forEach(function(b) {
            b.addEventListener('click', function(e) {
                e.stopPropagation();
                termpaper.send('dialog_action', { action: 'confirm', value: this.dataset.value });
            });
        });
    }

    // ── Inline file dialog ──

    function renderFileDialogInline(dialog) {
        var sepLine = SEP.repeat(120);
        var html = '';
        var fz = dialog.focusZone || 'list';

        function zfCls(base, zone) {
            return base + (fz === zone ? ' focused' : '');
        }

        // Row 1: Title
        var titleText = ' ' + dialog.title + ' ';
        html += '<div class="fd-line fd-title">' + SEP + SEP + escapeHtml(titleText);
        for (var s = 0; s < 80; s++) html += SEP;
        html += '</div>';

        // Row 2: Path breadcrumb
        html += '<div class="fd-line fd-path"> ';
        for (var p = 0; p < dialog.pathParts.length; p++) {
            if (p > 0) {
                html += '<span class="fd-sep"> &gt; </span>';
            }
            html += '<span class="fd-part" data-pidx="' + p + '">' + escapeHtml(dialog.pathParts[p]) + '</span>';
        }
        html += '</div>';

        // Row 3: Toolbar
        html += '<div class="fd-line fd-toolbar"> ';
        html += '<span class="' + zfCls('fd-tbtn', 'up') + '" data-action="up" data-focus="up">[\\u2191Up]</span> ';
        html += '<span class="' + zfCls('fd-tbtn', 'home') + '" data-action="home" data-focus="home">[\\u2302Home]</span> ';
        if (dialog.newFolderMode) {
            html += '<input class="fd-nf-input" type="text" placeholder="folder name" /> ';
        } else {
            html += '<span class="' + zfCls('fd-tbtn', 'folder') + '" data-action="new_folder_mode" data-focus="folder">[+Folder]</span> ';
        }
        html += '<span style="flex:1"></span>';
        if (!dialog.isWindows) {
            var hiddenLabel = dialog.showHidden ? '\\u25C9' : '\\u25CB';
            html += '<span class="' + zfCls('fd-tbtn', 'hidden') + '" data-action="toggle_hidden" data-focus="hidden">' + hiddenLabel + 'Hidden</span> ';
        }
        var filterPattern = dialog.filterPattern || '*.*';
        if (dialog.filterEditMode) {
            html += '<input class="fd-filter-input" type="text" value="' + escapeHtml(filterPattern) + '" />';
        } else {
            html += '<span class="' + zfCls('fd-tbtn', 'filter') + '" data-action="filter_edit_mode" data-focus="filter">[' + escapeHtml(filterPattern) + ']</span>';
        }
        html += '</div>';

        // Row 4: Column headers
        html += '<div class="fd-line fd-header"> ';
        html += '<span class="' + zfCls('fd-hcol', 'sort_name') + '" data-sort="name" data-focus="sort_name" style="display:inline-block;width:55%">Name' + sortIndicator(dialog, 'name') + '</span>';
        html += '<span class="' + zfCls('fd-hcol', 'sort_size') + '" data-sort="size" data-focus="sort_size" style="display:inline-block;width:20%;text-align:right">Size' + sortIndicator(dialog, 'size') + '</span>';
        html += '<span class="' + zfCls('fd-hcol', 'sort_modified') + '" data-sort="modified" data-focus="sort_modified" style="display:inline-block;width:20%;text-align:right">Modified' + sortIndicator(dialog, 'modified') + '</span>';
        html += '</div>';

        // Row 5: Separator
        html += '<div class="fd-line" style="color:#555">' + sepLine + '</div>';

        // Rows: File entries (wrapped in a list-area div for focus styling)
        var visibleEntries = dialog.visibleEntries || [];
        var scrollTop = dialog.scrollTop || 0;
        var listRows = dialog.listRows || 1;
        html += '<div class="fd-list-area' + (fz === 'list' ? ' focused' : '') + '" data-focus="list">';
        for (var i = 0; i < listRows; i++) {
            if (i < visibleEntries.length) {
                var entry = visibleEntries[i];
                var absIdx = scrollTop + i;
                var selClass = (absIdx === dialog.selectedIndex) ? ' selected' : '';
                var icon = entry.isDir ? '\\uD83D\\uDCC1' : '\\uD83D\\uDCC4';
                var size = entry.isDir ? '' : formatSize(entry.size);
                var modified = entry.modified.substring(5);
                html += '<div class="fd-line fd-entry' + selClass + '" data-aidx="' + absIdx + '">';
                html += ' ' + icon + ' ';
                html += '<span style="display:inline-block;width:52%;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(entry.name) + '</span>';
                html += '<span style="display:inline-block;width:20%;text-align:right;color:#888">' + escapeHtml(size) + '</span>';
                html += '<span style="display:inline-block;width:20%;text-align:right;color:#888">' + escapeHtml(modified) + '</span>';
                html += '</div>';
            } else {
                html += '<div class="fd-line">\\u200B</div>';
            }
        }
        html += '</div>';

        // Error row
        if (dialog.error) {
            html += '<div class="fd-line fd-error"> ' + escapeHtml(dialog.error) + '</div>';
        }

        // Separator
        html += '<div class="fd-line" style="color:#555">' + sepLine + '</div>';

        // Filename input row
        html += '<div class="fd-line fd-input-row" data-focus="filename"> File: <input type="text" id="fd-filename" value="' + escapeHtml(dialog.filename || '') + '" /></div>';

        // Actions row
        var totalEntries = dialog.totalEntries || 0;
        var posText = '';
        if (totalEntries > 0 && dialog.selectedIndex >= 0) {
            posText = (dialog.selectedIndex + 1) + ' of ' + totalEntries;
        } else if (totalEntries > 0) {
            posText = totalEntries + ' items';
        }
        html += '<div class="fd-line fd-actions"> ';
        html += '<span class="' + zfCls('fd-abtn primary', 'submit') + '" data-action="submit" data-focus="submit">[' + (dialog.mode === 'open' ? 'Open' : 'Save') + ']</span> ';
        html += '<span class="' + zfCls('fd-abtn', 'cancel') + '" data-action="cancel" data-focus="cancel">[Cancel]</span>';
        var searchBuf = dialog.searchBuffer || '';
        html += '<span style="flex:1"></span>';
        if (searchBuf) {
            html += '<span style="color:#4fc3f7">\\u2315 ' + escapeHtml(searchBuf) + '</span> ';
        }
        if (posText) {
            html += '<span style="color:#555">' + posText + '</span>';
        }
        html += '</div>';

        fileDialogEl.innerHTML = html;

        // ── Attach event handlers ──

        // Path parts
        fileDialogEl.querySelectorAll('.fd-part').forEach(function(part) {
            part.addEventListener('click', function(e) {
                e.stopPropagation();
                termpaper.send('dialog_action', { action: 'navigate_path', pathIndex: parseInt(this.dataset.pidx) });
            });
        });

        // Toolbar buttons
        fileDialogEl.querySelectorAll('.fd-tbtn').forEach(function(btn) {
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                termpaper.send('dialog_action', { action: this.dataset.action });
            });
        });

        // Column headers
        fileDialogEl.querySelectorAll('.fd-hcol').forEach(function(col) {
            col.addEventListener('click', function(e) {
                e.stopPropagation();
                termpaper.send('dialog_action', { action: 'sort', column: this.dataset.sort });
            });
        });

        // File entries
        fileDialogEl.querySelectorAll('.fd-entry').forEach(function(row) {
            row.addEventListener('click', function(e) {
                e.stopPropagation();
                var idx = parseInt(this.dataset.aidx);
                termpaper.send('dialog_action', { action: 'select', index: idx });
            });
            row.addEventListener('dblclick', function(e) {
                e.stopPropagation();
                var idx = parseInt(this.dataset.aidx);
                var visIdx = idx - scrollTop;
                if (visIdx >= 0 && visIdx < visibleEntries.length) {
                    var ent = visibleEntries[visIdx];
                    if (ent.isDir) {
                        termpaper.send('dialog_action', { action: 'navigate', index: idx });
                    } else {
                        termpaper.send('dialog_action', { action: 'submit', filename: ent.name });
                    }
                }
            });
        });

        // Action buttons
        fileDialogEl.querySelectorAll('.fd-abtn').forEach(function(btn) {
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                var action = this.dataset.action;
                if (action === 'submit') {
                    var fn = fileDialogEl.querySelector('#fd-filename');
                    termpaper.send('dialog_action', { action: 'submit', filename: fn ? fn.value : '' });
                } else {
                    termpaper.send('dialog_action', { action: action });
                }
            });
        });

        // Filename input — NO input event (avoids re-render on every keystroke
        // which caused cursor-reset / reversed-text bug).
        // Value is synced on Tab-away and on submit.
        var fnInput = fileDialogEl.querySelector('#fd-filename');
        if (fnInput) {
            fnInput.addEventListener('keydown', function(e) {
                // Tab is handled globally — let it through
                if (e.key === 'Tab') return;
                // ArrowLeft at start of text → act like Shift+Tab
                if (e.key === 'ArrowLeft' && this.selectionStart === 0 && this.selectionEnd === 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    termpaper.send('key', { key: 'Tab', shift: true, ctrl: false, alt: false, filename: this.value });
                    return;
                }
                // ArrowRight at end of text → act like Tab
                if (e.key === 'ArrowRight' && this.selectionStart === this.value.length && this.selectionEnd === this.value.length) {
                    e.preventDefault();
                    e.stopPropagation();
                    termpaper.send('key', { key: 'Tab', shift: false, ctrl: false, alt: false, filename: this.value });
                    return;
                }
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    termpaper.send('dialog_action', { action: 'submit', filename: this.value });
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    termpaper.send('dialog_action', { action: 'cancel' });
                }
            });
            // Focus the input when its zone is active
            if (fz === 'filename') {
                setTimeout(function() {
                    fnInput.focus();
                    // Place cursor at end
                    fnInput.selectionStart = fnInput.selectionEnd = fnInput.value.length;
                }, 0);
            }
        }

        // New folder input
        var nfInput = fileDialogEl.querySelector('.fd-nf-input');
        if (nfInput) {
            setTimeout(function() { nfInput.focus(); }, 0);
            nfInput.addEventListener('keydown', function(e) {
                if (e.key === 'Tab') return;
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    var name = nfInput.value.trim();
                    if (name) {
                        termpaper.send('dialog_action', { action: 'new_folder', name: name });
                    }
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    termpaper.send('dialog_action', { action: 'cancel_new_folder' });
                }
            });
        }

        // Filter pattern input
        var filtInput = fileDialogEl.querySelector('.fd-filter-input');
        if (filtInput) {
            setTimeout(function() {
                filtInput.focus();
                filtInput.selectionStart = filtInput.selectionEnd = filtInput.value.length;
            }, 0);
            filtInput.addEventListener('keydown', function(e) {
                if (e.key === 'Tab') return;
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    termpaper.send('dialog_action', { action: 'set_filter', pattern: filtInput.value });
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    termpaper.send('dialog_action', { action: 'cancel_filter_edit' });
                }
            });
        }
    }

    function renderHistoryDialog(dialog) {
        var sepLine = SEP.repeat(120);
        var html = '';
        var fz = dialog.focusZone || 'list';

        function zfCls(base, zone) {
            return base + (fz === zone ? ' focused' : '');
        }

        // Title
        html += '<div class="fd-line fd-title">' + SEP + SEP + ' Undo History ';
        for (var s = 0; s < 80; s++) html += SEP;
        html += '</div>';

        // Column headers
        html += '<div class="fd-line fd-header"> ';
        html += '<span style="display:inline-block;width:6ch">#</span>';
        html += '<span style="display:inline-block;width:60%">Summary</span>';
        html += '<span style="display:inline-block;width:20%;text-align:right">Time</span>';
        html += '</div>';

        // Separator
        html += '<div class="fd-line" style="color:#555">' + sepLine + '</div>';

        // List entries (shown in reverse order — newest first)
        var items = dialog.visibleItems || [];
        var listRows = dialog.listRows || 1;
        html += '<div class="fd-list-area' + (fz === 'list' ? ' focused' : '') + '">';
        for (var i = 0; i < listRows; i++) {
            if (i < items.length) {
                var item = items[i];
                var cls = 'fd-line fd-entry';
                if (item.index === dialog.selectedIndex) cls += ' selected';
                if (item.current) cls += ' current';
                var marker = item.current ? '\\u2192 ' : '  ';
                html += '<div class="' + cls + '" data-hidx="' + item.index + '">';
                html += '<span class="fd-marker" style="display:inline-block;width:6ch">' + marker + (item.index + 1) + '</span>';
                html += '<span style="display:inline-block;width:60%;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(item.summary) + '</span>';
                html += '<span style="display:inline-block;width:20%;text-align:right;color:#888">' + escapeHtml(item.time) + '</span>';
                html += '</div>';
            } else {
                html += '<div class="fd-line">\\u200B</div>';
            }
        }
        html += '</div>';

        // Separator
        html += '<div class="fd-line" style="color:#555">' + sepLine + '</div>';

        // Actions row
        var total = dialog.totalEntries || 0;
        var posText = '';
        if (total > 0 && dialog.selectedIndex >= 0) {
            posText = (dialog.selectedIndex + 1) + ' of ' + total;
        }
        html += '<div class="fd-line fd-actions"> ';
        html += '<span class="' + zfCls('fd-abtn primary', 'submit') + '" data-action="submit">[Restore]</span> ';
        html += '<span class="' + zfCls('fd-abtn', 'cancel') + '" data-action="cancel">[Cancel]</span>';
        html += '<span style="flex:1"></span>';
        if (posText) {
            html += '<span style="color:#555">' + posText + '</span>';
        }
        html += '</div>';

        fileDialogEl.innerHTML = html;

        // Click handlers for entries
        fileDialogEl.querySelectorAll('.fd-entry').forEach(function(row) {
            row.addEventListener('click', function(e) {
                e.stopPropagation();
                var idx = parseInt(this.dataset.hidx);
                termpaper.send('dialog_action', { action: 'select', index: idx });
            });
            row.addEventListener('dblclick', function(e) {
                e.stopPropagation();
                var idx = parseInt(this.dataset.hidx);
                termpaper.send('dialog_action', { action: 'select', index: idx });
                termpaper.send('dialog_action', { action: 'submit' });
            });
        });

        // Action buttons
        fileDialogEl.querySelectorAll('.fd-abtn').forEach(function(btn) {
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                termpaper.send('dialog_action', { action: this.dataset.action });
            });
        });
    }

    termpaper.on('view', renderView);

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' ||
            e.key === 'Meta') {
            return;
        }

        // Tab/Shift+Tab always go to Python for focus zone cycling,
        // even when an input is focused.  Sync filename value if needed.
        if (e.key === 'Tab') {
            e.preventDefault();
            var payload = {
                key: 'Tab',
                ctrl: e.ctrlKey || e.metaKey,
                shift: e.shiftKey,
                alt: e.altKey
            };
            var fnEl = document.getElementById('fd-filename');
            if (fnEl && document.activeElement === fnEl) {
                payload.filename = fnEl.value;
            }
            termpaper.send('key', payload);
            return;
        }

        // When focus is in an input, let native typing work
        var active = document.activeElement;
        var isInput = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA');
        if (isInput) {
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

    // Mouse wheel scrolling for file dialog
    fileDialogEl.addEventListener('wheel', function(e) {
        e.preventDefault();
        var delta = e.deltaY > 0 ? 3 : -3;
        termpaper.send('dialog_action', { action: 'scroll', delta: delta });
    }, { passive: false });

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

    @tp.on("ready")
    def on_ready(data):
        send_view()

    def _handle_quit():
        if editor.is_dirty:
            def on_quit_confirm(value):
                if value == "save":
                    if editor.filename is None:
                        # Need Save As first
                        def on_save_as_result(path):
                            if path:
                                editor.filename = os.path.abspath(path)
                                editor.save()
                                tp.close()
                                tp._running = False
                            else:
                                send_view()
                        editor._open_file_dialog("save", on_save_as_result)
                        send_view()
                    else:
                        editor.save()
                        tp.close()
                        tp._running = False
                elif value == "dontsave":
                    tp.close()
                    tp._running = False
                else:
                    # Cancel or None
                    send_view()

            editor._open_confirm_dialog(
                "Unsaved Changes",
                "Do you want to save changes before quitting?",
                [
                    {"label": "Save", "value": "save", "style": "primary"},
                    {"label": "Don't Save", "value": "dontsave", "style": "danger"},
                    {"label": "Cancel", "value": "cancel", "style": "default"},
                ],
                on_quit_confirm,
            )
            send_view()
        else:
            tp.close()
            tp._running = False

    if sys.platform != "win32":
        import signal
        signal.signal(signal.SIGTTIN, signal.SIG_IGN)

        def _on_tstp(signum, frame):
            # Teardown
            tp.close()
            sys.stdout.flush()
            # Actually stop
            signal.signal(signal.SIGTSTP, signal.SIG_DFL)
            os.kill(os.getpid(), signal.SIGTSTP)
            # ---- process stopped, resumes here on fg/bg ----
            signal.signal(signal.SIGTSTP, _on_tstp)
            # If backgrounded, keep stopping until actually foregrounded
            try:
                while os.tcgetpgrp(sys.stdin.fileno()) != os.getpgrp():
                    signal.signal(signal.SIGTSTP, signal.SIG_DFL)
                    os.kill(os.getpid(), signal.SIGTSTP)
                    signal.signal(signal.SIGTSTP, _on_tstp)
            except OSError:
                pass
            # Rebuild with original size
            tp._stdin_reader.reapply_raw_mode()
            tp.set_content(HTML, rows=args.lines)
            send_view()

        signal.signal(signal.SIGTSTP, _on_tstp)

    def _handle_suspend():
        if sys.platform != "win32":
            import signal
            os.kill(os.getpid(), signal.SIGTSTP)

    @tp.on("dialog_action")
    def on_dialog_action(data):
        editor._handle_dialog_action(data)
        send_view()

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
        if result == "force_quit":
            tp.close()
            tp._running = False
            return
        if result == "suspend":
            _handle_suspend()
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
                if result == "suspend":
                    _handle_suspend()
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
