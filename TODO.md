* Create a template for client libs in other languages.
* Create header-only client libs for C, C++, Rust, NodeJS.

* Tabs should show data for current tab/window title OSCs, as well as retain current path OSCs. Current path should show when hovered over a tab, and in tiny text beneath it.

* Tabs should show received text activity using random single braille dots

* Add best customization settings from MS Terminal, with editor, persisted in well-commented .json (including opacity, bg color, default text color, override palette, override brightness)

* If another Termpaper process starts, tell existing Termpaper process to create the window, and kill second process. There will only be one process for now. Multithread if necessary.

* Add option to persist last window state whenever started. Will likely involve guid per console, and saving window, tab, pane, guid, restart info

* Add history bar which shows past history above the draggable line, and can be dragged with mouse or kb
* Add multiple panes per terminal tab
* Create kb accelerator design for creating history bar, panes, and navigating among them.

* Create release build for Windows

* Create release build for Linux, and MacOS

* Expose on github under its own project

* Add ability for client SDK to expose its application path, and ask that it be started automatically when the terminal is restarted, if it was still running at shutdown.

* RDP example