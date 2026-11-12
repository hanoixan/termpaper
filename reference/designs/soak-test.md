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
| The focus taken (macOS) | Termpaper or the harness coming to the front with no input of the user's in the 3 s before (watched once a second, from before Termpaper starts); after the user's input, a warning |

Warnings, which never fail it: a trend over its limits while it is provisional; a single spike of idle CPU; a loop's few failed cycles; a loop's pace halved since the warm-up; termpaper.log growing over 20 MB a day; the system's free memory under 10%.

## What runs

The harness (`--soak harness/soak/soak.json`) starts Termpaper from a scratch profile under the temp folder, never the user's, with the harness's address and token, unfocused: no window of it, nor the harness's own, takes the focus or is activated (Windows refuses every activation, as a self-test does). It sets Show this window at start off and the run's shell as the default, and starts Termpaper again so that it opens straight in that shell. It opens windows 2 and 3 from the main window, tiles the three to the left of its own window (not on Wayland without KWin, where the compositor places them), and takes a baseline sample. Then each window's loop runs on a thread of its own, its next cycle as soon as the last ends:

- **Window 1, the main window, never closed: the self test's kinds of action.** The workload in its pane; a search for the cycle's tag through every pane of the window (`pane.text` with `match`: Termpaper itself has no find bar, so this is the search there is); a new tab, split, the workload in the new pane, the pane and the tab closed; the font size and the pane's change time changed and put back; Settings opened and closed; another window opened, a command run in it, and closed; the mini split dragged (the hand check's drag, `pane.miniSplitDrag`).
- **Window 2: tabs and splits built up and torn down.** Three new tabs, split into three, three and two panes, with the workload in some; a split in the first tab closed again; then every tab but the first closed.
- **Window 3: one tab, never cleared.** The workload with 3000 lines, and the pane's whole text read back; nothing ever clears it.

The workload (`harness/soak/workload.ps1` in Windows PowerShell, `workload.sh` in bash on Linux, WSL and the Mac) is the same mix everywhere: its lines with 16-colour, 256-colour and 24-bit colours, bold and underline, wide characters (CJK, Hangul, an emoji) and every tenth line long enough to wrap; then a question the harness answers by typing, a character at a time; then, in windows 1 and 3, the full-screen program (`less`, Git for Windows' on Windows) on a file the workload wrote, paged to its end and quit. A cycle that fails (a command's error, or a result that does not match) is counted with its error, the window's recovery runs (Escape, `q`, Ctrl+C, tabs and panes closed back to one, the settings put back, an echo waited for), and the next cycle starts.

Every 5 minutes the sampler asks each loop to park at the end of its cycle, waits up to 3 minutes for them all, lets the windows settle (15 s), and samples over 10 s: so its CPU reading is Termpaper idle, and each sample finds the windows in the same state (window 2 at one tab, window 1's other window closed). The loops then go on. A loop that has not parked in 3 minutes is left running, and that sample's CPU is marked busy and left out of the idle readings.

A watchdog looks every 10 s: Termpaper's exit, a window of the test gone, `app.info` and each window's `ui.state` answered within 20 s, each loop's progress, the STOP file, and SIGINT or SIGTERM (Linux, macOS; heard during the setup too). Its decisions are a pure function of what it sees (`Judge`), tested on its own. At each park any window open that is not one of the loops' (opened by a cycle that failed after, or too late to be its) is closed, so that it is not counted from then on.

The machine is kept awake, its display on, for the run's life: Windows by the run thread's execution state (`SetThreadExecutionState`, let go at the end), the Mac by `caffeinate -dims -w <harness>`, WSL by a Windows PowerShell holding the same execution state until the harness closes its input, perfbox by `kde-inhibit` (run.sh). With the display off, windows are occluded and their pages throttled, and a Mac asleep stops the run's clock.

## Decisions

**A soak mode of the harness, not a check list.** A check list is steps in order, for a hand check; a soak is three loops at once for a day, with a sampler and a watchdog beside them. The harness already starts Termpaper from a scratch profile, holds it in a job object or process group so that nothing outlives it, connects over the bridge on every platform, keeps windows unfocused, and has a results folder and a window with Finish. *Alternatives:* a check list with a loop step (it would have to grow concurrency and timing it has no use for elsewhere); a separate headless driver (it would repeat all that, and on the Mac a program started over ssh outside LaunchServices does not get the user's session as `open` gives it).

**The loops are a plan in JSON; the mechanics are in Rust.** `harness/soak/soak.json` names each window's cycle and recovery in the check lists' command format (Termpaper's methods, with `expect`, `platforms`, `optional`), plus a few of the soak's own (`soak.workload`, `soak.openWindow`, `soak.closeTabsTo`...), so the mix can change without a rebuild. What differs by platform (the workload's command line, the full-screen program's, the shell) is in the engine and the workload scripts. *Alternative:* the loops written in Rust (shorter, but every change to the mix a rebuild of the harness on four machines).

**The app suite's scenes are ported to bridge calls, not run.** The app suite drives Windows only (cmd.exe, DevTools input) and resets the app between scenes; the soak needs the same kinds of action on every platform in windows that never close. Their kinds of action (typing and output in shells, tabs, splits, other windows, Settings, the mini split, a full-screen program) are the bridge's, with three methods added for it: `pane.split`, `pane.close` and `app.shells`. *Alternative:* looping `--self-test app` itself (Windows only, and it closes its windows between scenes).

**The sampler is a script per platform, run once per sample.** `harness/soak/sample.ps1` (Windows: one `Win32_Process` query gives every process's CPU, working set, private bytes, handles and threads) and `sample.py` (Linux: `/proc`, private memory from `smaps_rollup`, open files; macOS: `ps`, the footprint and open files from libproc, and the WebKit services of the run), built on `scripts/repro/sample-procs.ps1` and `sample.py`. They only read: unlike the repro samplers they stop nothing. Termpaper's processes are its pid's descendants (each started after its parent, so a reused id is not taken), as the harness started it. PowerShell is started with no window of its own, which could take the focus. On macOS the web views' processes (WebContent, Networking, GPU) are launchd's children, not Termpaper's: a service is the run's when Termpaper is its responsible process. A process spawned by another inherits the spawner's, so the soak's harness spawns Termpaper with its responsibility disclaimed (`posix_spawn` with `responsibility_spawnattrs_setdisclaim`, as Terminal starts what it runs): Termpaper is its own responsible process, as when the user starts it, and so its services name it, never the harness. Should the rule ever miss them, a sample of Termpaper with no web view process fails the run, and each sample's row names its web view processes. After a crash the samplers list what is left: the process group on Linux and macOS (the harness makes Termpaper its own), what still names it as its parent on Windows. *Alternatives:* counting the services the harness is responsible for that started after Termpaper (a relaunch of the harness's own web view's would be counted as Termpaper's); counting every one the harness is responsible for (its own window's too). The disclaim is a private but stable API; the check lists' runs keep the plain spawn. sampling in Rust (one more implementation of what the scripts already read, and per-platform FFI the scripts have); the job object's process list on Windows (exact, but not on the other three).

**Memory is private memory; CPU while idle is read with the loops parked.** Private bytes (Windows), private pages (Linux) and the footprint (macOS) are what a leak grows; the resident set goes up and down with the system's paging. A soak run flat out is never idle, so the sampler parks the loops at a cycle's end and reads the CPU over a span: CPU high then is CPU no window needs. Parking also makes every sample see the same layout, which keeps the memory series free of the cycle's own ups and downs. The CPU between samples (the loops at work) is reported, not judged. The trends are read from the parked samples only (when there are three or more); a sample whose loops did not park in time is shown, marked busy. *Alternative:* sampling mid-cycle (no idle reading at all, and noisier memory).

**Trends after a warm-up, by Theil–Sen, with limits a day's leak would break.** The first hour is left out (the caches filling, window 3's scrollback filling up to its 1000 rows). The slope is the median of every pair's slope, so a spike or a garbage collection moves it little; a series fails only when its slope is over its limit, its growth over the trend is over a least amount, and its second half is higher than its first: steady growth, not noise. The limits are set so that a day at the limit is a leak worth a bug (10 MB/h in all is 240 MB a day). Before the warm-up and its first half hour are over the trends are provisional and warn at most: the 1-hour proof run's report is provisional. *Alternative:* a least-squares fit (pulled by a single spike).

**A crash or a hang ends the run on that platform at once.** The report then shows when, why, and the last samples (with one taken at that moment, of what is left), and the profile is kept with its WebView2 crash reports. *Alternative:* restarting Termpaper and going on (the harness's check lists do, but a soak's question is whether it lasts).

**Window 3's scrollback is the terminal's 1000 rows.** Termpaper has no scrollback setting: xterm.js's default, 1000 rows, is the only and so the largest value (the saved history, 5000 rows, is apart). The report says so.

**Logs.** Termpaper logs only to its termpaper.log, in the scratch profile. The harness hears each line but keeps only the count in log.jsonl over a day (the log itself is copied at the end), and of a loop's errors the first of each kind and the 10th, 100th and 1000th. termpaper.log is moved aside only at a start (applog.rs, over 1 MiB), so over a day it only grows; its frontend lines are bounded by frontend_log.rs (512 KB an hour of warnings and errors, 64 KB of info), the Rust side's are not: the report warns past 20 MB a day.

**Focus and processes.** Nothing of the run takes the focus: Termpaper starts unfocused (the harness's mode), the harness's window too, and on Windows activation is refused. `scripts\soak.ps1 -Wait` adds the self-test's foreground watch. On macOS the harness starts through `open -g` (in the background), and both it and Termpaper are accessory apps in a run that takes no focus (`ActivationPolicy::Accessory`), so neither is brought to the front; the harness watches the frontmost app once a second, from before Termpaper's first start, and fails the run when Termpaper or the harness comes to the front with no input of the user's in the 3 s before: the run's own activation. One that follows the user's click or key (CoreGraphics' seconds since the last input event) is the user's look, and only a warning in the report; Finish asks for the end as it is pressed, before its click's activation is judged. Neither activates itself as it finishes launching, which tao does by default: tauri 2.12's `Builder::activate_ignoring_other_apps(false)`, in Termpaper for any run that takes no focus (a self-test, the soak and the harness's automatic steps), in the harness when unfocused. The run's log.jsonl says so at its start (`soak.activation`). The harness stops only the Termpaper it started, through its own job object or process group, after asking it to quit; the samplers stop nothing; the scripts stop only the harness they started, by its id.
