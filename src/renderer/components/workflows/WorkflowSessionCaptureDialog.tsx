/**
 * Preview chat → workflow capture before saving a draft.
 */
import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { SessionCapturePreview } from '../../../shared/workflow-session-capture';

function formatStepTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function WorkflowSessionCaptureDialog(props: {
  sessionId: string;
  sessionTitle?: string;
  open: boolean;
  onClose: () => void;
  onSaved?: (workflowId: string) => void;
}) {
  const { sessionId, sessionTitle, open, onClose, onSaved } = props;
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SessionCapturePreview | null>(null);

  const loadPreview = useCallback(async () => {
    if (!window.electronAPI?.workflows?.previewCapture) return;
    setLoading(true);
    setError(null);
    try {
      const result = await window.electronAPI.workflows.previewCapture(sessionId);
      setPreview(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!open) return;
    void loadPreview();
  }, [open, loadPreview]);

  const handleSave = async () => {
    if (!window.electronAPI?.workflows?.captureFromSession || !preview) return;
    if (preview.validationErrors.length > 0) return;
    setSaving(true);
    setError(null);
    try {
      const { workflow } = await window.electronAPI.workflows.captureFromSession(sessionId);
      onClose();
      onSaved?.(workflow.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const chain = preview?.graph.nodes.map((n) => `${n.type}:${n.label}`).join(' → ');

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workflow-capture-title"
    >
      <div className="flex max-h-[min(640px,90vh)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-xl">
        <header className="flex items-start justify-between gap-3 border-b border-border-muted px-4 py-3">
          <div className="min-w-0">
            <h2 id="workflow-capture-title" className="text-sm font-semibold text-text-primary">
              Turn into workflow
            </h2>
            <p className="mt-0.5 text-xs text-text-muted">
              Review before you enable — this saves a <strong>draft</strong> from your chat.
            </p>
            {sessionTitle ? (
              <p className="mt-1 truncate text-xs text-text-secondary">{sessionTitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-text-muted hover:bg-surface-hover"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              Building draft from chat…
            </div>
          ) : null}

          {error ? (
            <p className="rounded-xl border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
              {error}
            </p>
          ) : null}

          {preview && !loading ? (
            <>
              <div className="rounded-xl border border-border-muted bg-surface/60 px-3 py-2 text-xs">
                <p className="font-medium text-text-primary">{preview.name}</p>
                <p className="mt-1 text-text-secondary">{preview.description}</p>
                {chain ? (
                  <p className="mt-2 font-mono text-[10px] leading-relaxed text-text-muted">
                    {chain}
                  </p>
                ) : null}
              </div>

              {preview.validationErrors.length > 0 ? (
                <ul className="rounded-xl border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
                  {preview.validationErrors.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}

              {preview.warnings.length > 0 ? (
                <ul className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-text-secondary">
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              ) : null}

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                  Inferred steps
                </p>
                <ul className="mt-2 space-y-2">
                  {preview.provenance.map((step, i) => (
                    <li
                      key={`${step.nodeId}-${i}`}
                      className="rounded-lg border border-border-muted px-2.5 py-2 text-xs"
                    >
                      <p className="font-medium text-text-primary">
                        {i + 1}. {step.label}
                      </p>
                      {step.detail ? (
                        <p className="mt-0.5 text-[11px] text-text-muted">{step.detail}</p>
                      ) : null}
                      {step.sourceTimestamp ? (
                        <p className="mt-0.5 text-[10px] text-text-muted">
                          From chat at {formatStepTime(step.sourceTimestamp)}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : null}
        </div>

        <footer className="flex justify-end gap-2 border-t border-border-muted px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={
              saving ||
              loading ||
              !preview ||
              preview.validationErrors.length > 0 ||
              preview.provenance.length === 0
            }
            onClick={() => void handleSave()}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save as draft'}
          </button>
        </footer>
      </div>
    </div>
  );
}
