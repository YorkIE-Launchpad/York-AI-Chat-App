import { describe, expect, it } from 'vitest';
import {
  nodeDragExceededClickThreshold,
  shouldOpenStepInspectorAfterNodeGesture,
  WORKFLOW_NODE_DRAG_CLICK_THRESHOLD_SQ,
} from '../src/renderer/components/workflows/canvas/workflowCanvasInteraction';
import {
  shouldAutoFitViewportOnCanvasResize,
  shouldRecordUserViewportLock,
} from '../src/renderer/components/workflows/canvas/workflowCanvasViewport';

describe('workflow canvas interaction', () => {
  it('treats small movement as click', () => {
    expect(
      nodeDragExceededClickThreshold(
        { x: 0, y: 0 },
        { x: 3, y: 3 },
        WORKFLOW_NODE_DRAG_CLICK_THRESHOLD_SQ
      )
    ).toBe(false);
    expect(shouldOpenStepInspectorAfterNodeGesture({ dragExceededThreshold: false })).toBe(true);
  });

  it('does not record user lock during programmatic fit grace window', () => {
    expect(
      shouldRecordUserViewportLock({
        suppressProgrammatic: false,
        nowMs: 1000,
        ignoreUserGesturesUntilMs: 1100,
      })
    ).toBe(false);
    expect(
      shouldRecordUserViewportLock({
        suppressProgrammatic: true,
        nowMs: 2000,
        ignoreUserGesturesUntilMs: 0,
      })
    ).toBe(false);
    expect(
      shouldRecordUserViewportLock({
        suppressProgrammatic: false,
        nowMs: 2000,
        ignoreUserGesturesUntilMs: 0,
      })
    ).toBe(true);
  });

  it('skips resize auto-fit when user locked viewport', () => {
    expect(
      shouldAutoFitViewportOnCanvasResize({ userLockedViewport: true, canvasGrew: true })
    ).toBe(false);
    expect(
      shouldAutoFitViewportOnCanvasResize({ userLockedViewport: false, canvasGrew: true })
    ).toBe(true);
    expect(
      shouldAutoFitViewportOnCanvasResize({ userLockedViewport: false, canvasGrew: false })
    ).toBe(false);
  });

  it('treats real drag as non-click', () => {
    expect(
      nodeDragExceededClickThreshold(
        { x: 10, y: 10 },
        { x: 30, y: 10 },
        WORKFLOW_NODE_DRAG_CLICK_THRESHOLD_SQ
      )
    ).toBe(true);
    expect(shouldOpenStepInspectorAfterNodeGesture({ dragExceededThreshold: true })).toBe(false);
  });
});
