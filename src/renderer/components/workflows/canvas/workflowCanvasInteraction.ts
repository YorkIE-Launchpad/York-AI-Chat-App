/**
 * Pure rules for workflow canvas pointer gestures (unit-tested).
 */

/** Squared px movement above which a node gesture is a drag, not a click. */
export const WORKFLOW_NODE_DRAG_CLICK_THRESHOLD_SQ = 6 * 6;

export function nodeDragExceededClickThreshold(
  start: { x: number; y: number },
  current: { x: number; y: number },
  thresholdSq = WORKFLOW_NODE_DRAG_CLICK_THRESHOLD_SQ
): boolean {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  return dx * dx + dy * dy > thresholdSq;
}

/** Step inspector opens on click only — never on drag-to-reposition. */
export function shouldOpenStepInspectorAfterNodeGesture(input: {
  dragExceededThreshold: boolean;
}): boolean {
  return !input.dragExceededThreshold;
}
