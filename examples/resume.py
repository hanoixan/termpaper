#!/usr/bin/env python3
"""Shows the scope, the heartbeat's hash check and a rebuild from state.

Run it in WSL inside Termpaper, press Ctrl+Z, wait, then type fg: the scope
lapsed while the program was stopped, so it rebuilds with a new short id,
and the counter carries on from the program's own value.
"""
import threading
import time

from termpaper import Termpaper

HTML = """
<style>
  body { margin: 0; padding: 6px 10px; background: #1e1e2e; color: #cdd6f4; font: 13px ui-monospace, monospace; }
  b { color: #f9e2af; font-size: 22px; }
</style>
<div>count <b id="count">0</b></div>
<div id="status"></div>
<script>
  termpaper.on('state', (d) => {
    document.getElementById('count').textContent = d.count;
    document.getElementById('status').textContent =
      `key ${d.status.key}  short id ${d.status.short}  confirmed ${d.status.confirmed || '-'}  unconfirmed ${d.status.unconfirmed}`;
  });
</script>
"""


def main() -> None:
    tp = Termpaper()
    if not tp.available:
        print("resume needs to run in Termpaper.")
        return
    count = 0
    rebuilds = [0]

    def push(_=None) -> None:
        tp.send(0, "state", {"count": count, "status": tp.status()})

    @tp.on_rebuild
    def rebuilt() -> None:
        if rebuilds[0]:
            print(f"\rrebuilt: new short id {tp.status()['short']}, count {count}")
        rebuilds[0] += 1

    tp.content(0, HTML, rows=3, lifetime="con")
    tp.on("loaded", push, item=0)
    closed = threading.Event()
    tp.on("closed", lambda _: closed.set(), item=0)  # the user closed the pane's item
    try:
        while not closed.is_set():
            time.sleep(1.0)
            if closed.is_set():
                break
            count += 1
            push()
    except KeyboardInterrupt:
        pass
    finally:
        tp.close()


if __name__ == "__main__":
    main()
