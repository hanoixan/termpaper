// Run in a WKWebView's own Web Inspector frontend (dev harness only, dev_harness.rs `window.jsHeap`): the
// inspected page's JS heap collected, then snapshotted (the Heap domain), and its objects counted by class,
// with, for the classes with the most objects, what holds them (the holder's class and the edge's name). The
// answer goes in window.__tpHeap[id], a JSON string, for the caller to poll. Returns "wait" until the
// frontend has its target, then "started".
(id) => {
  if (typeof WI === 'undefined' || !WI.mainTarget || !WI.mainTarget.HeapAgent) return 'wait';
  window.__tpHeap = window.__tpHeap || {};
  if (id in window.__tpHeap) return 'started';
  window.__tpHeap[id] = '';
  const heap = WI.mainTarget.HeapAgent;
  const analyze = (data) => {
    const s = JSON.parse(data);
    const names = s.nodeClassNames;
    const nodes = s.nodes;
    const classes = {};
    const classOf = new Map();
    for (let i = 0; i < nodes.length; i += 4) {
      const name = names[nodes[i + 2]];
      classOf.set(nodes[i], name);
      const c = classes[name] || (classes[name] = [0, 0]);
      c[0] += 1;
      c[1] += nodes[i + 1];
    }
    const top = Object.entries(classes).sort((a, b) => b[1][0] - a[1][0]).slice(0, 8).map(([k]) => k);
    const want = new Set(top);
    const holders = {};
    const edges = s.edges;
    const types = s.edgeTypes;
    const edgeNames = s.edgeNames;
    for (let i = 0; i < edges.length; i += 4) {
      const to = classOf.get(edges[i + 1]);
      if (!want.has(to)) continue;
      const type = types[edges[i + 2]];
      const label = type === 'Property' || type === 'Variable' ? edgeNames[edges[i + 3]] : type;
      const key = `${classOf.get(edges[i])}.${label}`;
      const h = holders[to] || (holders[to] = {});
      h[key] = (h[key] || 0) + 1;
    }
    for (const k of Object.keys(holders)) {
      holders[k] = Object.entries(holders[k]).sort((a, b) => b[1] - a[1]).slice(0, 15);
    }
    return JSON.stringify({ nodes: nodes.length / 4, classes, holders });
  };
  heap.gc();
  heap.snapshot().then(
    ({ snapshotData }) => {
      try {
        window.__tpHeap[id] = analyze(snapshotData);
      } catch (e) {
        window.__tpHeap[id] = JSON.stringify({ error: String(e) });
      }
    },
    (e) => {
      window.__tpHeap[id] = JSON.stringify({ error: String(e) });
    },
  );
  return 'started';
}
