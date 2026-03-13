* # Create a template for client libs in other languages.
* # Create header-only client libs for C

* # Add multiple panes per terminal tab

* # Create kb accelerator design for creating history bar, panes, and navigating among them.
    * alt-arrows navigates from panes to the tabs back to the panes
    * shift-alt-arrow pushes the splitter in the direction of the arrow

* # Tabs should show data for current tab/window title OSCs, as well as retain current path OSCs. Current path should show when hovered over a tab, and in tiny text beneath it.

P1

* # Add best customization settings from MS Terminal, with editor, persisted in well-commented .json (including opacity, bg color, default text color, override palette, override brightness)

* # Escape by itself should be passed through to the terminal. What's using it (unmodified)?
    * Red herring, same behavior as Windows Terminal

* # If another Termpaper process starts, tell existing Termpaper process to create the window, and kill second process. There will only be one process for now.

* # Audit multithreading

* # Tabs should show received text activity

* # Create release build script for Windows

* # Create release build script for Linux, and MacOS

* Add option to persist last window and pane state whenever started. Will likely involve guid per console, and saving window, tab, pane, guid, restart info. Uses default preset name. Allow to save as preset, and load presets. Last preset is always loaded.

* Add font and font size configuration in settings, showing the selected font live. ctrl-mousewheel should increase (up) and decrease (down) font size in the pane, for all panes.

* Add setting that dynamically resizes the focused pane to be some minimum width and height of the window. When a pane is focused, all other panes resize so the focused pane can achieve the desired min width and height.

* Add setting that dynamically fits all new panes to be equal divisions among like-oriented splitters.

* When scrolling up either with the mouse wheel or in selection mode, show a temporary mini split with the command line at the bottom (not in selection mode). alt-arrow will navigate to it.

* Mousing over a tab should show the full text of the shell type, current path, and tab/window title, in a tooltip below the tab.

* Bug: When dragging and dropping a tab as a new window, the window's origin should be relative to the origin of the tab when it was clicked to drag.

* Bug: Let any pane in a tab set the tab title, not just the toppest leftest

* Bug: When dragging tabs between windows, seems to not work when dragged horizontally sometimes

* Rewrite all .md files to be up to date.

* Create github automation for release builds

* Expose on github under its own project

P2

* Create header-only client libs for C++, Rust, NodeJS.

* Add ability for client SDK to expose its application path, and ask that it be started automatically when the terminal is restarted, if it was still running at shutdown.

* RDP example