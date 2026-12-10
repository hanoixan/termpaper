// Termpaper's page runtime: line-feed-click (RFC Page Runtime), built into a string by vite/runtime-string.ts.
(function() {
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    var message = event.data || {};
    if (message.name !== '_click' || !message.data) return;
    var x = Number(message.data.x), y = Number(message.data.y);
    var target = document.elementFromPoint(x, y);
    if (!target) return;
    var init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
    var Pointer = window.PointerEvent || window.MouseEvent;
    target.dispatchEvent(new Pointer('pointerdown', init));
    var pressed = target.dispatchEvent(new MouseEvent('mousedown', init));
    if (pressed && typeof (target as HTMLElement).focus === 'function') (target as HTMLElement).focus();
    target.dispatchEvent(new Pointer('pointerup', init));
    target.dispatchEvent(new MouseEvent('mouseup', init));
    target.dispatchEvent(new MouseEvent('click', init));
  });
  // A pointer event the page claimed under first focus (RFC 7.4) reaches its document as the page's own
  // events, at the element under it, as the first click does above (not trusted).
  var PAIRS = {
    down: ['pointerdown', 'mousedown'], up: ['pointerup', 'mouseup', 'click'], cancel: ['pointercancel'],
    move: ['pointermove', 'mousemove'], enter: ['pointerover', 'mouseover'], leave: ['pointerout', 'mouseout'],
  };
  var last = null;
  window.termpaper._domInput = function(kind, ev) {
    var x = Number(ev.x), y = Number(ev.y);
    var target = ev.type === 'leave' ? last : document.elementFromPoint(x, y);
    if (!target) return;
    if (ev.type !== 'leave') last = target;
    var init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: ev.button || 0,
      buttons: ev.buttons || 0, ctrlKey: !!ev.ctrl, altKey: !!ev.alt, shiftKey: !!ev.shift, metaKey: !!ev.meta, view: window };
    if (kind === 'w') {
      target.dispatchEvent(new WheelEvent('wheel', Object.assign(init, { deltaX: ev.dx || 0, deltaY: ev.dy || 0, deltaMode: ev.mode || 0 })));
      return;
    }
    var Pointer = window.PointerEvent || window.MouseEvent;
    (PAIRS[ev.type] || []).forEach(function(type) {
      target.dispatchEvent(type.indexOf('pointer') === 0 ? new Pointer(type, init) : new MouseEvent(type, init));
    });
  };
})();
