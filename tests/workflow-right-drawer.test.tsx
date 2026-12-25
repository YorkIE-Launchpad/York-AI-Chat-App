/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { WorkflowRightDrawer } from '../src/renderer/components/workflows/WorkflowRightDrawer';

describe('WorkflowRightDrawer', () => {
  it('renders panel with slide-in-right when open and calls onClose on Escape', async () => {
    const onClose = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WorkflowRightDrawer open onClose={onClose} ariaLabel="Test drawer">
          <div data-testid="drawer-body">Body</div>
        </WorkflowRightDrawer>
      );
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute('aria-label')).toBe('Test drawer');
    const panel = container.querySelector('.animate-slide-in-right');
    expect(panel).toBeTruthy();
    expect(container.querySelector('[data-testid="drawer-body"]')?.textContent).toBe('Body');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    document.body.removeChild(container);
  });

  it('renders nothing when closed', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WorkflowRightDrawer open={false} onClose={() => {}} ariaLabel="Hidden">
          <div>Hidden</div>
        </WorkflowRightDrawer>
      );
    });

    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
    document.body.removeChild(container);
  });
});
