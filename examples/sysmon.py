#!/usr/bin/env python3
"""Live CPU and memory sparklines in a Termpaper pane (Windows and Linux).

The program owns the history; the page only draws it. The history length
follows the pane's width through a metadata subscription (ms), and after a
rebuild the page is redrawn from the program's history.
"""
import ctypes
import sys
import threading
import time

from termpaper import Termpaper

HTML = """
<style>
  body { margin: 0; background: #1e1e2e; color: #cdd6f4; font: 12px system-ui, sans-serif; }
  .row { display: flex; align-items: center; gap: 8px; padding: 2px 8px; }
  .label { width: 7em; }
  canvas { flex: 1; min-width: 0; height: 36px; }
</style>
<div class="row"><span class="label" id="cpu">CPU</span><canvas id="cpuc"></canvas></div>
<div class="row"><span class="label" id="mem">Memory</span><canvas id="memc"></canvas></div>
<script>
  let history = [];
  function line(id, values, colour) {
    const c = document.getElementById(id);
    c.width = c.clientWidth * devicePixelRatio;
    c.height = c.clientHeight * devicePixelRatio;
    const g = c.getContext('2d');
    g.strokeStyle = colour;
    g.lineWidth = devicePixelRatio;
    g.beginPath();
    values.forEach((v, i) => {
      const x = (i / Math.max(1, values.length - 1)) * c.width;
      const y = c.height - (v / 100) * c.height;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    });
    g.stroke();
  }
  function draw() {
    const last = history[history.length - 1] || [0, 0];
    document.getElementById('cpu').textContent = `CPU ${last[0].toFixed(0)}%`;
    document.getElementById('mem').textContent = `Memory ${last[1].toFixed(0)}%`;
    line('cpuc', history.map((s) => s[0]), '#89b4fa');
    line('memc', history.map((s) => s[1]), '#a6e3a1');
  }
  termpaper.on('history', (data) => { history = data; draw(); });
  termpaper.on('sample', (data) => { history.push(data.sample); history = history.slice(-data.keep); draw(); });
  window.addEventListener('resize', draw);
</script>
"""


def _mach():
    """macOS: libSystem, for the host's statistics."""
    import ctypes.util

    return ctypes.CDLL(ctypes.util.find_library("System") or "/usr/lib/libSystem.B.dylib")


def cpu_sampler():
    if sys.platform == "win32":
        class FILETIME(ctypes.Structure):
            _fields_ = [("lo", ctypes.c_uint32), ("hi", ctypes.c_uint32)]

        def times():
            def value(t):
                return (t.hi << 32) | t.lo

            idle, kernel, user = FILETIME(), FILETIME(), FILETIME()
            ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
            return value(idle), value(kernel) + value(user)  # kernel time includes idle time
    elif sys.platform == "darwin":
        def times():
            # host_statistics(HOST_CPU_LOAD_INFO): ticks in user, system, idle and nice (macOS has no /proc).
            ticks = (ctypes.c_uint32 * 4)()
            count = ctypes.c_uint32(4)
            _mach().host_statistics(_mach().mach_host_self(), 3, ticks, ctypes.byref(count))
            return ticks[2], sum(ticks)
    else:
        def times():
            with open("/proc/stat", encoding="ascii") as f:
                fields = [int(x) for x in f.readline().split()[1:]]
            return fields[3] + fields[4], sum(fields)

    last = times()

    def sample() -> float:
        nonlocal last
        now = times()
        idle, total = now[0] - last[0], now[1] - last[1]
        last = now
        return 0.0 if total <= 0 else 100.0 * (1 - idle / total)

    return sample


def memory_percent() -> float:
    if sys.platform == "win32":
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32)] + [
                (name, ctypes.c_uint64) for name in ("total", "avail", "page_total", "page_avail", "virt_total", "virt_avail", "ext")
            ]
        status = MEMORYSTATUSEX()
        status.length = ctypes.sizeof(status)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
        return float(status.load)
    if sys.platform == "darwin":
        # The pages free or inactive (host_statistics64 HOST_VM_INFO64) of all memory (hw.memsize).
        libc = _mach()
        total = ctypes.c_uint64()
        size = ctypes.c_size_t(ctypes.sizeof(total))
        libc.sysctlbyname(b"hw.memsize", ctypes.byref(total), ctypes.byref(size), None, 0)
        stats = (ctypes.c_uint32 * 64)()  # vm_statistics64: free_count, active_count, inactive_count, ... (in pages)
        count = ctypes.c_uint32(38)
        libc.host_statistics64(libc.mach_host_self(), 4, stats, ctypes.byref(count))
        page = ctypes.c_size_t()
        libc.host_page_size(libc.mach_host_self(), ctypes.byref(page))
        available = (stats[0] + stats[2]) * page.value
        return 0.0 if total.value == 0 else 100.0 * (1 - available / total.value)
    info = {}
    with open("/proc/meminfo", encoding="ascii") as f:
        for line in f:
            key, value = line.split(":", 1)
            info[key] = int(value.split()[0])
    return 100.0 * (1 - info["MemAvailable"] / info["MemTotal"])


def main() -> None:
    tp = Termpaper()
    if not tp.available:
        print("sysmon needs to run in Termpaper.")
        return
    history: list[list[float]] = []
    keep = [80]  # samples kept: one per column of the pane

    def on_size(values: dict) -> None:
        keep[0] = max(10, values.get("c", keep[0]))
        del history[:-keep[0]]
        tp.send(0, "history", history)

    tp.content(0, HTML, rows=5, lifetime="r")
    tp.on("loaded", lambda _: tp.send(0, "history", history), item=0)  # also after every rebuild
    tp.subscribe(on_size, "c")

    closed = threading.Event()
    tp.on("closed", lambda _: closed.set(), item=0)  # the user closed the pane's item

    sample_cpu = cpu_sampler()
    try:
        while not closed.is_set():
            time.sleep(1.0)
            if closed.is_set():
                break
            sample = [round(sample_cpu(), 1), round(memory_percent(), 1)]
            history.append(sample)
            del history[:-keep[0]]
            tp.send(0, "sample", {"sample": sample, "keep": keep[0]})
    except KeyboardInterrupt:
        pass
    finally:
        tp.close()


if __name__ == "__main__":
    main()
