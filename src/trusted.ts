/**
 * Whether an input event is the user's own (the engine's, not made by a
 * script). A page is given the keyboard, or a press, only by one of these
 * (RFC 11.3): a replayed event (an edge handle's) never grants either.
 * Its own module, so tests that send made-up presses can stand in for the user.
 */
export function trustedInput(e: Event): boolean {
  return e.isTrusted || asUser.has(e) || relayed.has(e);
}

/** Events Termpaper made of the user's own, to pass them on in another form (relayFromUser). */
const relayed = new WeakSet<Event>();

/**
 * `made`, Termpaper's own copy of `source` in another form (a Mac Ctrl+click as the right button's), counts as
 * the user's own when `source` was: it is the same act of theirs.
 */
export function relayFromUser(source: Event, made: Event): Event {
  if (trustedInput(source)) relayed.add(made);
  return made;
}

/** Events the dev harness made as the user's own presses: only its build ever adds one. */
const asUser = new WeakSet<Event>();

/**
 * The dev harness's hand checks press on pages as the user would (pane.pointer), with no window focused and
 * no system input. A no-op in every other build: __DEV_HARNESS__ is false there, and the call goes too.
 */
export function actAsUser(e: Event): Event {
  if (__DEV_HARNESS__) asUser.add(e);
  return e;
}
