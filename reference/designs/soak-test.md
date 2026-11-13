# The load and soak test

Termpaper under load for a day on each platform (Windows, WSL, perfbox's KDE Wayland, the Mac): three windows, each looping as fast as it can, the system and every Termpaper process sampled every 5 minutes, and a report on pathological trends after an hour, every hour after, at the end, and on an early stop. A crash or a hang is recorded and ends the run on that platform. The user's prompt is NEXT.md's "Load test"; the user added that it is a soak stability test too.

## How to run it

| Platform | Start (builds first unless told not to) | Stop early |
|---|---|---|
| Windows | `powershell -File scripts\soak.ps1 [-Minutes 1440]` (`-Wait` waits, under the foreground watch) | Finish in the harness's window, `scripts\soak.ps1 -Stop`, or Ctrl+C in a `-Wait` run (it writes the STOP file and waits for the report) |
| WSL | `scripts\harness\build.ps1` on Windows first (WSL has no Node), then `wsl bash scripts/soak.sh --detach [--minutes 1440]` | `wsl bash scripts/soak.sh --stop`; Ctrl+C or SIGTERM to the harness in a run not detached (a second one ends it at once) |
| perfbox, the Mac | `scripts\harness\remote.ps1 -Target perfbox -Action push`, `-Action build`, then `-Action start -Soak [-SoakMinutes 1440]` (`-Target mac` likewise) | `-Action stop`; `-Action collect` copies the results back |
| Linux at the desk | `bash scripts/soak.sh [--minutes 1440]` | `bash scripts/soak.sh --stop`, Finish, or Ctrl+C (a second one ends it at once) |
| macOS at the desk | `bash scripts/soak.sh [--minutes 1440]` (the harness starts in the background, through `open -g`) | `bash scripts/soak.sh --stop`, or Finish (Ctrl+C reaches only `open`, not the harness) |

The options, in minutes, are the same everywhere: `-Minutes`/`--minutes` (1440: a day), `-SampleMinutes` (5), `-FirstReportMinutes` (60), `-ReportMinutes` (60) and `-WarmupMinutes` (60). A short run for checking the test itself: `scripts\soak.ps1 -Minutes 6 -SampleMinutes 1 -FirstReportMinutes 3 -ReportMinutes 2 -WarmupMinutes 2 -Wait`.

It takes what it is given: a day by default, plus about a minute to start (Termpaper is started twice, so that it opens straight in the run's shell) and up to two to end (the loops finish their command, a last idle sample, the report). The harness then closes by itself, with exit status 0 when the run passed and 1 when it failed.

The results are in `harness-results/<platform>/soak/<stamp>/`:

- `report.md`: the report, replaced at each report time and at the end;
- `samples.jsonl`: every sample, a line each;
- `soak-run.json` and `analysis.json`: the run and the analysis the report was made from;
- `log.jsonl`: the harness's events (setup, samples, reports, the first of each kind of error, the end);
- `termpaper.log` (copied at the end) and `termpaper-output.txt` (Termpaper's standard output and errors: a panic's backtrace);
- `STOP`, when `--stop` asked the run to end.

`termpaper-harness --soak-report <run folder>` (`scripts\soak.ps1 -Report`, `scripts/soak.sh --report`) writes the report again from a folder, with no window, and exits 1 if it fails: for a run copied from another machine, or after a change to the analysis.

## How to read the report

The title says the verdict: **PASS**, **PASS so far** (the run is still going), or **FAIL**, and *(provisional)* while the trends are not yet past the warm-up and the half hour after it. Below it:

- **Findings**, failures first. Each says what, with its evidence: the samples it was read over, the values at the start and the end, the slope an hour and the limit it broke.
- **The crash** or **the hang**, when there was one: when, why, and the last samples.
- **Trends**: each series read over the samples after the warm-up, with its slope an hour (Theil–Sen), its growth over the trend, its limits, and *over* where it broke them. The series: all Termpaper's private memory, the number of processes, handles (Windows) or open files (Linux, macOS), threads, and each process alive through the whole trend.
- **By kind of process**: Termpaper itself (main), its web views' processes, the pseudo console, the shells and what they run (other), at the trend's first and last sample: where the memory went.
- **Renderer by window**: each loop's window at the trend's first and last sample: WebGL contexts held, contexts lost since the window's page started, canvas pages running, live pages (canvases and line feed content), pages made, textures and the MB of the canvases they show, the glyph atlas's pages and MB, and blob storage. Each count is also a trend (`Window <loop>: <count>`).
- **Samples**, every one in a short run, one an hour in a long one: processes, private and resident memory, handles, threads, Termpaper's CPU while idle, its CPU since the sample before (the loops at work), the system's CPU and free memory, termpaper.log's size, and each loop's cycles passed and failed.
- **The windows' loops**: each one's cycles passed and failed, how long a cycle takes, and its errors by kind (numbers aside), with how often and when.
- **Thresholds**: what fails, as below.

What fails the run (exit 1):

| Finding | Limit |
|---|---|
| A crash | Termpaper exits by itself, a window of the test is gone (its page not listening) for 60 s, or the sampler finds no Termpaper |
| A hang | Termpaper (`app.info`) or a window's page (`ui.state`) does not answer for 180 s, or a loop finishes no cycle for 15 min (its parked time aside) |
| The setup did not finish | Termpaper's page never ready, no shell of the plan's, a window that does not open |
| Steady memory growth | all Termpaper's private memory rising over 10 MB/h and over 1% of its median an hour, by 30 MB or more, and higher in each third of the trend than in the one before (a single step is not a leak) |
| The web views missed | a sample of Termpaper with none of its web view processes: the sampler missing them, so every number is short |
| One process growing | a process alive the whole trend rising over 5 MB/h, by 20 MB or more |
| Processes, handles, threads growing | over 0.5 processes/h (2 or more), 100 handles/h (300 or more), 20 threads/h (60 or more) |
| CPU while idle | Termpaper's processes over 10% of a core, the median of the idle readings, or the last three |
| A loop failing | over half its cycles failed (10 or more run), or none passed in the last 30 minutes (from the samples' counts: a loop that broke late fails however many passed before) |
| A window's renderer growing | a count of a window's renderer (`renderer.health`) rising steadily: WebGL contexts over 1/h (4 or more), canvas pages or live pages over 2/h (8 or more), textures over 20/h (60 or more), the glyph atlas over 10 MB/h (40 MB or more). Each must level off: programs come and go, so pages and textures go up and down, but not up all day |
| A window's canvases or blobs over budget | the canvases a window holds (live and frozen stills) over 576 MB, or its blobs over 1024 MB: both are let go only when their budget needs room (512 MB of stills, 1 GB of blobs a window, src/protocol/limits.ts), so they climb by design until then, and are judged by the budget, not by a trend |
| WebGL contexts lost | more than 3 of a window's contexts lost over the trend (any loss warns) |
| A program failing | a loop's cycles fail with it, and so count under "a loop failing": a program that does not exit with its code, does not show its expected text, or makes no page of its own where it should |
| The focus taken (macOS) | Termpaper or the harness coming to the front with no input of the user's in the 3 s before (watched once a second, from before Termpaper starts); after the user's input, a warning |

Warnings, which never fail it: a trend over its limits while it is provisional; a WebGL context lost (up to 3); a single spike of idle CPU; a loop's few failed cycles; a loop's pace halved since the warm-up; termpaper.log growing over 20 MB a day; the system's free memory under 10%.

## What runs

The harness (`--soak harness/soak/soak.json`) starts Termpaper from a scratch profile under the temp folder, never the user's, with the harness's address and token, unfocused: no window of it, nor the harness's own, takes the focus or is activated (Windows refuses every activation, as a self-test does). It sets Show this window at start off and the run's shell as the default, and starts Termpaper again so that it opens straight in that shell. It opens windows 2 and 3 from the main window, tiles the three to the left of its own window (not on Wayland without KWin, where the compositor places them), and takes a baseline sample. Then each window's loop runs on a thread of its own, its next cycle as soon as the last ends:

- **Window 1, the main window, never closed: the self test's kinds of action.** The workload in its pane; a search for the cycle's tag through every pane of the window (`pane.text` with `match`: Termpaper itself has no find bar, so this is the search there is); a new tab, split, the workload in the new pane, the pane and the tab closed; the font size and the pane's change time changed and put back; Settings opened and closed; another window opened, a command run in it, and closed; the mini split dragged (the hand check's drag, `pane.miniSplitDrag`).
- **Window 2: tabs and splits built up and torn down.** Three new tabs, split into three, three and two panes, with the workload in some; a split in the first tab closed again; then every tab but the first closed.
- **Window 3: one tab, never cleared.** The workload with 3000 lines, and the pane's whole text read back; nothing ever clears it.
- **In every window's cycle: the next protocol program** (`soak.program`; window 1 after its workload, window 2 first in its first tab, window 3 after its workload). The plan lists 28: every example in the README (banner, viewer in text, canvas and mask modes, player, rogue, pacman, cube, calc, echo_test, edit, drop_demo, imgdrop, sysmon, resume) and every per-feature check in `examples/canvas/` (image_mask, custom_font, select_copy, zoom_seams, draw_html, blob_image, paint, animate, nine_canvases, disappear, sound, video, die_mid_run). One counter goes through them across the three loops, so each window runs every one in turn, each for a short spell (3 to 7 s). See "The protocol programs" below.

The workload (`harness/soak/workload.ps1` in Windows PowerShell, `workload.sh` in bash on Linux, WSL and the Mac) is the same mix everywhere: its lines with 16-colour, 256-colour and 24-bit colours, bold and underline, wide characters (CJK, Hangul, an emoji) and every tenth line long enough to wrap; then a question the harness answers by typing, a character at a time; then, in windows 1 and 3, the full-screen program (`less`, Git for Windows' on Windows) on a file the workload wrote, paged to its end and quit. A cycle that fails (a command's error, or a result that does not match) is counted with its error, the window's recovery runs (Escape, `q`, Ctrl+C, tabs and panes closed back to one, the settings put back, an echo waited for), and the next cycle starts.

Every 5 minutes the sampler asks each loop to park at the end of its cycle, waits up to 3 minutes for them all, lets the windows settle (15 s), and samples over 10 s: so its CPU reading is Termpaper idle, and each sample finds the windows in the same state (window 2 at one tab, window 1's other window closed). While they are still parked it reads each loop's window's renderer (`renderer.health`, below). The loops then go on. A loop that has not parked in 3 minutes is left running, and that sample's CPU is marked busy and left out of the idle readings.

A watchdog looks every 10 s: Termpaper's exit, a window of the test gone, `app.info` and each window's `ui.state` answered within 20 s, each loop's progress, the STOP file, and SIGINT or SIGTERM (Linux, macOS; heard during the setup too). Its decisions are a pure function of what it sees (`Judge`), tested on its own. At each park any window open that is not one of the loops' (opened by a cycle that failed after, or too late to be its) is closed, so that it is not counted from then on.

The machine is kept awake, its display on, for the run's life: Windows by the run thread's execution state (`SetThreadExecutionState`, let go at the end), the Mac by `caffeinate -dims -w <harness>`, WSL by a Windows PowerShell holding the same execution state until the harness closes its input, perfbox by `kde-inhibit` (run.sh). With the display off, windows are occluded and their pages throttled, and a Mac asleep stops the run's clock.

### The protocol programs

Each is run with the Python client, from a venv the soak owns: **`harness/soak/.venv`** in the clone the harness runs from (on perfbox and the Mac `~/termpaper-harness/harness/soak/.venv`; ignored by git). The setup makes it before Termpaper starts, with the first Python of the plan's `python` list that makes one (`python`, then `py` on Windows; `python3` on Linux and macOS), as `python -m venv --without-pip`, and writes a `.pth` file into its site-packages naming `clients/python/src`: the client imports, and nothing is fetched or installed system-wide. A venv that already imports the client is kept. A setup that cannot make one fails.

`harness/soak/program.py`, run with the venv's Python in the pane, prints `soak-program-<tag> start`, runs the program in the pane's terminal, waits through Ctrl+C (which is for the program), and prints `soak-program-<tag> exit=<code>`. The engine sends the program's keys at their times (player: mute, unmute, pause, play; rogue: moves and a rest), then its quit after its spell (Ctrl+C, `q`, or nothing for the programs that end by themselves: banner, viewer, the static canvas checks), waits for the exit line (Ctrl+C twice more after 30 s), and passes the run when:

- the exit code is the program's (0; `die_mid_run.py` ends like a killed program, 130);
- its expected text, a regular expression, shows after its start line: what each prints once it has content (`picture.png  64x48  canvas`, `You leave the dungeon. Score 12.`, a canvas check's `EXPECT:` line, which it prints only once the terminal has answered and allowed it); and
- where it shows content, the window's `pagesMade` (canvas pages and line feed content made) went up over the run.

A failure is the cycle's, with the program's id in its error, and the window's recovery runs.

The profile is set to **allow content from programs** (`alwaysAllowContent`), so no consent bar waits, and every window **starts muted** (`windowAudioStartsMuted`): sound.py's tones, player's soundtrack and the pages' audio contexts are made and played into muted windows, never heard. Media: the picture viewer shows is generated at setup (`program.py --media`: a 64x48 PNG, a gradient with a diagonal, in the profile's soak files); the video is `harness/soak/media/clip.webm` in the repository (3 s, 160x90, VP8 with an Opus 440 Hz tone, 38 KB, made with ffmpeg: `ffmpeg -f lavfi -i testsrc=size=160x90:rate=15:duration=3 -f lavfi -i sine=frequency=440:duration=3:sample_rate=48000 -c:v libvpx -b:v 120k -c:a libopus -b:a 24k -ac 1 -shortest clip.webm`). Programs that wait for a drop or a click (drop_demo, imgdrop, calc, echo_test, edit, pacman) run without one: their pages are made, drawn and ended, which is what the soak is after.

### The renderer's health

At each sample, with the loops parked, the engine asks each loop's window for `renderer.health` (the bridge; `src/renderer-health.ts`). Per window:

| Count | What it is |
|---|---|
| `webglContexts` | WebGL contexts the window's panes hold (its budget, at most 12) |
| `contextLosses` | contexts lost since the window's page started (`pane-renderer.ts`) |
| `canvasPages`, `livePages` | canvas pages running; every live page, canvases and line feed content (RFC 3.8's ledger) |
| `pagesMade` | pages programs' content ever made in the window (for the programs' checks) |
| `textures`, `textureBytes` | texture definitions, and the bytes of the canvases the panes hold (RGBA, as uploaded): live ones and frozen stills, which are let go only when the frozen budget needs room |
| `atlasPages`, `atlasBytes` | the glyph atlases' pages, each atlas once however many panes share it (xterm's WebGL renderer's, read only) |
| `blobBytes` | blob storage, stored and reserved |
| `frozenBytes` | frozen stills, canvas and line feed content together: the window's frozen budget (512 MB), let go as their rows leave the buffer (within a minute) or as the budget needs |

Each is kept in the sample (`renderer`, by loop id) and read as a trend like the processes' (the limits above): a count that rises in each third of the trend, faster and by more than its limits, fails; one that comes and goes with the programs and levels off passes. The canvases held and the blobs are the exception: Termpaper keeps frozen stills and blobs until a budget needs room (the 15-minute run of 2026-11-12: window 1's canvases 22 to 48 MB while no page ran), so they are checked against their budgets instead. The frozen stills are too (576 MB a window, the budget and the live canvases). A probe of each program alone on Windows (tmp/probe/mem, 2026-11-13) found the web view and GPU processes growing only while a program's output stays in the scrollback (viewer and player most, +100 to +150 MB of GPU in 2.5 min), and flat when each run's tab is closed after it: what grows is what the scrollback shows, let go as its rows leave the 1000-row buffer, not a leak. Contexts lost are counted over the trend: one to three warn, more fail. No screen capture is taken.

## Decisions

**A soak mode of the harness, not a check list.** A check list is steps in order, for a hand check; a soak is three loops at once for a day, with a sampler and a watchdog beside them. The harness already starts Termpaper from a scratch profile, holds it in a job object or process group so that nothing outlives it, connects over the bridge on every platform, keeps windows unfocused, and has a results folder and a window with Finish. *Alternatives:* a check list with a loop step (it would have to grow concurrency and timing it has no use for elsewhere); a separate headless driver (it would repeat all that, and on the Mac a program started over ssh outside LaunchServices does not get the user's session as `open` gives it).

**The loops are a plan in JSON; the mechanics are in Rust.** `harness/soak/soak.json` names each window's cycle and recovery in the check lists' command format (Termpaper's methods, with `expect`, `platforms`, `optional`), plus a few of the soak's own (`soak.workload`, `soak.openWindow`, `soak.closeTabsTo`...), so the mix can change without a rebuild. What differs by platform (the workload's command line, the full-screen program's, the shell) is in the engine and the workload scripts. *Alternative:* the loops written in Rust (shorter, but every change to the mix a rebuild of the harness on four machines).

**The app suite's scenes are ported to bridge calls, not run.** The app suite drives Windows only (cmd.exe, DevTools input) and resets the app between scenes; the soak needs the same kinds of action on every platform in windows that never close. Their kinds of action (typing and output in shells, tabs, splits, other windows, Settings, the mini split, a full-screen program) are the bridge's, with three methods added for it: `pane.split`, `pane.close` and `app.shells`. *Alternative:* looping `--self-test app` itself (Windows only, and it closes its windows between scenes).

**The sampler is a script per platform, run once per sample.** `harness/soak/sample.ps1` (Windows: one `Win32_Process` query gives every process's CPU, working set, private bytes, handles and threads) and `sample.py` (Linux: `/proc`, private memory from `smaps_rollup`, open files; macOS: `ps`, the footprint and open files from libproc, and the WebKit services of the run), built on `scripts/repro/sample-procs.ps1` and `sample.py`. They only read: unlike the repro samplers they stop nothing. Termpaper's processes are its pid's descendants (each started after its parent, so a reused id is not taken), as the harness started it. PowerShell is started with no window of its own, which could take the focus. On macOS the web views' processes (WebContent, Networking, GPU) are launchd's children, not Termpaper's: a service is the run's when Termpaper is its responsible process. A process spawned by another inherits the spawner's, so the soak's harness spawns Termpaper with its responsibility disclaimed (`posix_spawn` with `responsibility_spawnattrs_setdisclaim`, as Terminal starts what it runs): Termpaper is its own responsible process, as when the user starts it, and so its services name it, never the harness. Should the rule ever miss them, a sample of Termpaper with no web view process fails the run, and each sample's row names its web view processes. After a crash the samplers list what is left: the process group on Linux and macOS (the harness makes Termpaper its own), what still names it as its parent on Windows. *Alternatives:* counting the services the harness is responsible for that started after Termpaper (a relaunch of the harness's own web view's would be counted as Termpaper's); counting every one the harness is responsible for (its own window's too). The disclaim is a private but stable API; the check lists' runs keep the plain spawn. sampling in Rust (one more implementation of what the scripts already read, and per-platform FFI the scripts have); the job object's process list on Windows (exact, but not on the other three).

**Memory is private memory; CPU while idle is read with the loops parked.** Private bytes (Windows), private pages (Linux) and the footprint (macOS) are what a leak grows; the resident set goes up and down with the system's paging. A soak run flat out is never idle, so the sampler parks the loops at a cycle's end and reads the CPU over a span: CPU high then is CPU no window needs. Parking also makes every sample see the same layout, which keeps the memory series free of the cycle's own ups and downs. The CPU between samples (the loops at work) is reported, not judged. The trends are read from the parked samples only (when there are three or more); a sample whose loops did not park in time is shown, marked busy. *Alternative:* sampling mid-cycle (no idle reading at all, and noisier memory).

**Trends after a warm-up, by Theil–Sen, with limits a day's leak would break.** The first hour is left out (the caches filling, window 3's scrollback filling up to its 1000 rows). The slope is the median of every pair's slope, so a spike or a garbage collection moves it little; a series fails only when its slope is over its limit, its growth over the trend is over a least amount, and its second half is higher than its first: steady growth, not noise. The limits are set so that a day at the limit is a leak worth a bug (10 MB/h in all is 240 MB a day). Before the warm-up and its first half hour are over the trends are provisional and warn at most: the 1-hour proof run's report is provisional. *Alternative:* a least-squares fit (pulled by a single spike).

**A crash or a hang ends the run on that platform at once.** The report then shows when, why, and the last samples (with one taken at that moment, of what is left), and the profile is kept with its WebView2 crash reports. *Alternative:* restarting Termpaper and going on (the harness's check lists do, but a soak's question is whether it lasts).

**The programs run from a venv of the soak's own, without pip.** The client has no dependencies, so a path in the venv is all it needs; pip would fetch setuptools to build it, which perfbox or the Mac may not reach. The programs are the repository's own examples, run as they are, so a change to one is soaked the next run. *Alternatives:* installing the client system-wide (the user's machines changed); running the examples with the platform's Python and `PYTHONPATH` (works, but the user asked for a venv the soak owns, and it keeps the Python the runs use in one place).

**The renderer is counted, not captured.** The counts come from the page's own structures (the context budget, the canvas hosts, the live-page ledger, the blob caches, the atlas xterm's renderer keeps); a screen capture a sample would add work and judge nothing a count does not. The atlas and the bytes are read from xterm's internals, read only, as frame-trace.ts reads its renderer.

**Window 3's scrollback is the terminal's 1000 rows.** Termpaper has no scrollback setting: xterm.js's default, 1000 rows, is the only and so the largest value (the saved history, 5000 rows, is apart). The report says so.

**Logs.** Termpaper logs only to its termpaper.log, in the scratch profile. The harness hears each line but keeps only the count in log.jsonl over a day (the log itself is copied at the end), and of a loop's errors the first of each kind and the 10th, 100th and 1000th. termpaper.log is moved aside only at a start (applog.rs, over 1 MiB), so over a day it only grows; its frontend lines are bounded by frontend_log.rs (512 KB an hour of warnings and errors, 64 KB of info), the Rust side's are not: the report warns past 20 MB a day.

**Focus and processes.** Nothing of the run takes the focus: Termpaper starts unfocused (the harness's mode), the harness's window too, and on Windows activation is refused. `scripts\soak.ps1 -Wait` adds the self-test's foreground watch. On macOS the harness starts through `open -g` (in the background), and both it and Termpaper are accessory apps in a run that takes no focus (`ActivationPolicy::Accessory`), so neither is brought to the front; the harness watches the frontmost app once a second, from before Termpaper's first start, and fails the run when Termpaper or the harness comes to the front with no input of the user's in the 3 s before: the run's own activation. One that follows the user's click or key (CoreGraphics' seconds since the last input event) is the user's look, and only a warning in the report; Finish asks for the end as it is pressed, before its click's activation is judged. Neither activates itself as it finishes launching, which tao does by default: tauri 2.12's `Builder::activate_ignoring_other_apps(false)`, in Termpaper for any run that takes no focus (a self-test, the soak and the harness's automatic steps), in the harness when unfocused. The run's log.jsonl says so at its start (`soak.activation`). The harness stops only the Termpaper it started, through its own job object or process group, after asking it to quit; the samplers stop nothing; the scripts stop only the harness they started, by its id.
