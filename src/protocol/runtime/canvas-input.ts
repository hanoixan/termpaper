// Termpaper's page runtime: canvas-input (RFC Page Runtime), built into a string by vite/runtime-string.ts.
(() => {
  const api = window.termpaper;
  const TYPES = new Set(['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerenter', 'pointerleave', 'wheel']);
  // A pointer event the page claimed under first focus (RFC 7.4) is dispatched as an _input would be.
  const POINTER = { down: 'pointerdown', up: 'pointerup', cancel: 'pointercancel', move: 'pointermove', enter: 'pointerenter', leave: 'pointerleave' };
  api._domInput = (kind, ev) => dispatch({
    type: kind === 'w' ? 'wheel' : POINTER[ev.type], x: ev.x, y: ev.y, button: ev.button || 0, buttons: ev.buttons || 0,
    ctrlKey: !!ev.ctrl, altKey: !!ev.alt, shiftKey: !!ev.shift, metaKey: !!ev.meta,
    deltaX: ev.dx || 0, deltaY: ev.dy || 0, deltaMode: ev.mode || 0, pointerId: 1, pointerType: ev.pointerType || 'mouse',
  });
  api.on('_input', (d) => dispatch(d));
  function dispatch(d) {
    if (!d || !TYPES.has(d.type)) return;
    const init = {
      bubbles: d.type !== 'pointerenter' && d.type !== 'pointerleave',
      cancelable: true,
      clientX: d.x, clientY: d.y, screenX: d.x, screenY: d.y,
      button: d.button, buttons: d.buttons,
      ctrlKey: d.ctrlKey, altKey: d.altKey, shiftKey: !!d.shiftKey, metaKey: d.metaKey,
    };
    const event = d.type === 'wheel'
      ? new WheelEvent('wheel', Object.assign(init, { deltaX: d.deltaX, deltaY: d.deltaY, deltaMode: d.deltaMode }))
      : new PointerEvent(d.type, Object.assign(init, { pointerId: d.pointerId, pointerType: d.pointerType, isPrimary: true }));
    Object.defineProperty(event, 'offsetX', { value: d.x });
    Object.defineProperty(event, 'offsetY', { value: d.y });
    window.dispatchEvent(event);
  }
})();
