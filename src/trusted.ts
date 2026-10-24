/**
 * Whether an input event is the user's own (the engine's, not made by a
 * script). A page is given the keyboard, or a press, only by one of these
 * (RFC 11.3): a replayed event (an edge handle's) never grants either.
 * Its own module, so tests that send made-up presses can stand in for the user.
 */
export function trustedInput(e: Event): boolean {
  return e.isTrusted;
}
