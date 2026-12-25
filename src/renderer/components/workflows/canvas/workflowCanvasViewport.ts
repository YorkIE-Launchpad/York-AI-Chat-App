/**
 * ResizeObserver refit — skip when the user has panned/zoomed so we do not reset their framing.
 */
export function shouldAutoFitViewportOnCanvasResize(input: {
  userLockedViewport: boolean;
  canvasGrew: boolean;
}): boolean {
  return input.canvasGrew && !input.userLockedViewport;
}

/** Extra ms after animated fitView so late onMoveEnd from the library does not count as user pan/zoom. */
export const PROGRAMMATIC_VIEWPORT_LOCK_GRACE_MS = 50;

/**
 * Whether pan/zoom/scroll should mark the viewport user-locked (vs programmatic fitView).
 */
export function shouldRecordUserViewportLock(input: {
  suppressProgrammatic: boolean;
  nowMs: number;
  ignoreUserGesturesUntilMs: number;
}): boolean {
  if (input.suppressProgrammatic) return false;
  if (input.nowMs < input.ignoreUserGesturesUntilMs) return false;
  return true;
}
