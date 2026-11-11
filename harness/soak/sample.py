#!/usr/bin/env python3
"""The soak test's sampler on Linux (WSL included) and macOS (harness/src-tauri/src/soak/,
reference/designs/soak-test.md): one sample of the system and of a Termpaper run's processes, as one line
of JSON on standard output. Built on scripts/repro/sample.py: the run is the process --pid and its
descendants, and on macOS the WebKit services it is responsible for (WebContent, Networking, GPU:
launchd's children, not the app's). It only reads: it stops nothing.

  python3 -I harness/soak/sample.py --pid <termpaper pid> [--span 10] [--harness-pid <pid>]

macOS: a WebKit service is the run's when Termpaper is responsible for it, or when the harness is
(--harness-pid: Termpaper, spawned by the harness, can inherit it as its responsible process) and it
started after Termpaper did (the harness's own web view's services started before). Once the root has
gone (a crash), what is left of the run is its process group, which the harness made Termpaper's own.

Each process: its name, id, parent, cumulative CPU seconds, CPU over --span (percent of one core; null
without one), resident and private memory (MB: Linux its private pages from smaps_rollup, macOS its
footprint, as Activity Monitor's Memory), open files (fds) and threads. The system: memory (MB), CPU over
--span (percent of all cores) and the logical CPUs. Without the root process (a crash), `root` is false
and the list holds what is left of its process group.
"""
import argparse
import ctypes
import json
import os
import subprocess
import sys
import time

MAC = sys.platform == 'darwin'
MB = 1048576


# --- Linux -------------------------------------------------------------------------------------------

def linux_table():
    """pid -> (ppid, name, cpu seconds, threads, start ticks, process group), from /proc/<pid>/stat."""
    ticks = os.sysconf('SC_CLK_TCK')
    table = {}
    for d in os.listdir('/proc'):
        if not d.isdigit():
            continue
        try:
            with open(f'/proc/{d}/stat') as f:
                stat = f.read()
        except OSError:
            continue
        try:
            name = stat[stat.index('(') + 1:stat.rindex(')')]
            fields = stat.rsplit(')', 1)[1].split()
            table[int(d)] = (int(fields[1]), name, (int(fields[11]) + int(fields[12])) / ticks, int(fields[17]), int(fields[19]), int(fields[2]))
        except (IndexError, ValueError):
            continue
    return table


def linux_memory(pid):
    """Resident and private MB (smaps_rollup's Private_Clean + Private_Dirty, else statm's resident)."""
    rss = private = None
    try:
        with open(f'/proc/{pid}/smaps_rollup') as f:
            values = {}
            for line in f:
                parts = line.split()
                if len(parts) >= 2 and parts[0].endswith(':') and parts[1].isdigit():
                    values[parts[0][:-1]] = int(parts[1])
        rss = values.get('Rss', 0) / 1024
        private = (values.get('Private_Clean', 0) + values.get('Private_Dirty', 0)) / 1024
    except OSError:
        try:
            with open(f'/proc/{pid}/statm') as f:
                rss = int(f.read().split()[1]) * os.sysconf('SC_PAGE_SIZE') / MB
        except (OSError, IndexError, ValueError):
            pass
    return rss, private


def linux_fds(pid):
    try:
        return len(os.listdir(f'/proc/{pid}/fd'))
    except OSError:
        return None


def linux_cpu_total():
    """Busy and total jiffies of all cores, from /proc/stat."""
    with open('/proc/stat') as f:
        parts = f.readline().split()[1:]
    values = [int(v) for v in parts]
    idle = values[3] + (values[4] if len(values) > 4 else 0)
    return sum(values) - idle, sum(values)


def linux_system():
    info = {}
    with open('/proc/meminfo') as f:
        for line in f:
            key, _, rest = line.partition(':')
            info[key] = int(rest.split()[0])
    return info.get('MemTotal', 0) / 1024, info.get('MemAvailable', info.get('MemFree', 0)) / 1024


# --- macOS -------------------------------------------------------------------------------------------

_libc = None


def libc():
    global _libc
    if _libc is None:
        try:
            _libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
        except OSError:
            _libc = False
    return _libc


def responsible_for(pid):
    """macOS: the pid responsible for `pid` (an XPC service's app), or None."""
    lib = libc()
    fn = getattr(lib, 'responsibility_get_pid_responsible_for_pid', None) if lib else None
    if not fn:
        return None
    fn.argtypes = [ctypes.c_int]
    fn.restype = ctypes.c_int
    r = fn(pid)
    return r if r > 0 else None


def mac_table():
    """pid -> (ppid, name, cpu seconds, rss MB, process group, start time), from ps."""
    env = dict(os.environ, LC_ALL='C')
    out = subprocess.run(['ps', '-axo', 'pid=,ppid=,pgid=,rss=,time=,lstart=,comm='], capture_output=True, text=True, env=env).stdout
    table = {}
    for line in out.splitlines():
        parts = line.split(None, 10)
        if len(parts) < 11:
            continue
        pid, ppid, pgid, rss, t = parts[:5]
        secs = 0.0
        try:
            for piece in t.replace('-', ':').split(':'):
                secs = secs * 60 + float(piece)
            started = time.mktime(time.strptime(' '.join(parts[5:10]), '%a %b %d %H:%M:%S %Y'))
            table[int(pid)] = (int(ppid), os.path.basename(parts[10]), secs, int(rss) / 1024, int(pgid), started)
        except ValueError:
            continue
    return table


# libproc's flavours and sizes (sys/proc_info.h, sys/resource.h).
PROC_PIDLISTFDS = 1
PROC_PIDTASKINFO = 4
PROC_FDINFO_SIZE = 8
TASKINFO_SIZE = 96
TASKINFO_THREADS_AT = 84
RUSAGE_INFO_V2 = 2
RUSAGE_FOOTPRINT_AT = 72


def mac_details(pid):
    """Footprint MB, open files and threads of `pid` (each None when it cannot be asked)."""
    lib = libc()
    if not lib:
        return None, None, None
    footprint = fds = threads = None
    buf = ctypes.create_string_buffer(512)
    try:
        if lib.proc_pid_rusage(ctypes.c_int(pid), ctypes.c_int(RUSAGE_INFO_V2), buf) == 0:
            footprint = int.from_bytes(buf.raw[RUSAGE_FOOTPRINT_AT:RUSAGE_FOOTPRINT_AT + 8], 'little') / MB
    except (AttributeError, OSError):
        pass
    try:
        size = 16384 * PROC_FDINFO_SIZE
        fdbuf = ctypes.create_string_buffer(size)
        got = lib.proc_pidinfo(ctypes.c_int(pid), ctypes.c_int(PROC_PIDLISTFDS), ctypes.c_uint64(0), fdbuf, ctypes.c_int(size))
        if got > 0:
            fds = got // PROC_FDINFO_SIZE
    except (AttributeError, OSError):
        pass
    try:
        tbuf = ctypes.create_string_buffer(TASKINFO_SIZE)
        got = lib.proc_pidinfo(ctypes.c_int(pid), ctypes.c_int(PROC_PIDTASKINFO), ctypes.c_uint64(0), tbuf, ctypes.c_int(TASKINFO_SIZE))
        if got == TASKINFO_SIZE:
            threads = int.from_bytes(tbuf.raw[TASKINFO_THREADS_AT:TASKINFO_THREADS_AT + 4], 'little')
    except (AttributeError, OSError):
        pass
    return footprint, fds, threads


def mac_system():
    total = int(subprocess.run(['sysctl', '-n', 'hw.memsize'], capture_output=True, text=True).stdout.strip() or 0) / MB
    out = subprocess.run(['vm_stat'], capture_output=True, text=True).stdout
    page = 4096
    pages = {}
    for line in out.splitlines():
        if 'page size of' in line:
            try:
                page = int(line.split('page size of')[1].split()[0])
            except (IndexError, ValueError):
                pass
            continue
        key, _, value = line.partition(':')
        try:
            pages[key.strip()] = int(value.strip().rstrip('.'))
        except ValueError:
            continue
    available = sum(pages.get(k, 0) for k in ('Pages free', 'Pages inactive', 'Pages speculative', 'Pages purgeable')) * page / MB
    return total, available


# --- Both --------------------------------------------------------------------------------------------

def descendants(root, parents):
    children = {}
    for pid, ppid in parents.items():
        children.setdefault(ppid, []).append(pid)
    out, todo, seen = [], [root], set()
    while todo:
        p = todo.pop()
        if p in seen or p not in parents:
            continue
        seen.add(p)
        out.append(p)
        todo.extend(children.get(p, []))
    return out


def webkit_is_runs(pid, started, root, root_started, harness, responsible=None):
    """macOS: whether WebKit service `pid` (started at `started`) serves the run of `root`."""
    by = (responsible or responsible_for)(pid)
    if by == root:
        return True
    return harness is not None and by == harness and root_started is not None and started > root_started


def snapshot(root, harness=None):
    """The run's pids and each one's (ppid, name, cpu seconds, rss MB or None, private MB, fds, threads),
    and the system's busy and total CPU (all cores, seconds) where it can be read."""
    procs = {}
    if MAC:
        table = mac_table()
        if root in table:
            pids = descendants(root, {p: v[0] for p, v in table.items()})
            root_started = table[root][5]
            for pid, (_, name, _, _, _, started) in table.items():
                if pid not in pids and name.startswith('com.apple.WebKit') and webkit_is_runs(pid, started, root, root_started, harness):
                    pids.append(pid)
        else:
            # Gone: what is left of its process group.
            pids = [p for p, v in table.items() if v[4] == root]
        for pid in pids:
            ppid, name, cpu, rss = table[pid][:4]
            footprint, fds, threads = mac_details(pid)
            procs[pid] = (ppid, name, cpu, rss, footprint, fds, threads)
        busy = sum(v[2] for v in table.values())
        return procs, busy, None
    table = linux_table()
    # A child started before its parent is an id reused: not the run's.
    parents = {p: v[0] for p, v in table.items() if v[0] not in table or v[4] >= table[v[0]][4] or p == root}
    pids = descendants(root, parents) if root in table else [p for p, v in table.items() if v[5] == root]
    for pid in pids:
        ppid, name, cpu, threads = table[pid][:4]
        rss, private = linux_memory(pid)
        procs[pid] = (ppid, name, cpu, rss, private, linux_fds(pid), threads)
    busy, total = linux_cpu_total()
    ticks = os.sysconf('SC_CLK_TCK')
    return procs, busy / ticks, total / ticks


def r(v):
    return None if v is None else round(v, 2)


def check():
    """--check: the rule for macOS's WebKit services, on made-up pids (any platform)."""
    by = {50: 7, 51: 3, 52: 3, 53: 9}.get
    assert webkit_is_runs(50, 100.0, 7, 90.0, 3, by)          # Termpaper is responsible
    assert webkit_is_runs(51, 100.0, 7, 90.0, 3, by)          # the harness is, started after Termpaper
    assert not webkit_is_runs(52, 80.0, 7, 90.0, 3, by)       # the harness's own, started before
    assert not webkit_is_runs(53, 100.0, 7, 90.0, 3, by)      # another app's
    assert not webkit_is_runs(51, 100.0, 7, 90.0, None, by)   # no harness named
    print('ok')


def main():
    if sys.argv[1:] == ['--check']:
        check()
        return
    ap = argparse.ArgumentParser()
    ap.add_argument('--pid', type=int, required=True)
    ap.add_argument('--span', type=float, default=0.0)
    ap.add_argument('--harness-pid', type=int, default=None)
    args = ap.parse_args()
    cores = os.cpu_count() or 1
    started = time.monotonic()
    first, busy0, total0 = snapshot(args.pid, args.harness_pid)
    second = None
    if args.span > 0:
        time.sleep(args.span)
        second, busy1, total1 = snapshot(args.pid, args.harness_pid)
    elapsed = time.monotonic() - started if second is not None else 0.0
    now = second if second is not None else first
    procs = []
    for pid, (ppid, name, cpu, rss, private, fds, threads) in sorted(now.items()):
        pct = None
        if second is not None and pid in first and elapsed > 0:
            pct = round((cpu - first[pid][2]) / elapsed * 100, 2)
        procs.append({'pid': pid, 'ppid': ppid, 'name': name, 'cpuS': round(cpu, 3), 'cpuPct': pct,
                      'rssMb': r(rss), 'privateMb': r(private), 'handles': fds, 'threads': threads})
    system_cpu = None
    if second is not None and elapsed > 0:
        if total0 is not None:
            span_total = total1 - total0
            system_cpu = (busy1 - busy0) / span_total * 100 if span_total > 0 else None
        else:
            system_cpu = (busy1 - busy0) / (elapsed * cores) * 100
        if system_cpu is not None:
            system_cpu = round(min(100.0, max(0.0, system_cpu)), 2)
    total, available = mac_system() if MAC else linux_system()
    sample = {
        'sampler': 'macos' if MAC else 'linux',
        'root': args.pid in now,
        'span': round(elapsed, 2),
        'system': {'cores': cores, 'cpuPct': system_cpu, 'memTotalMb': round(total, 1), 'memAvailableMb': round(available, 1)},
        'procs': procs,
    }
    sys.stdout.write(json.dumps(sample, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    main()
