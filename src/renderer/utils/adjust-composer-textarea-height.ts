export const COMPOSER_TEXTAREA_MIN_HEIGHT_PX = 64;
export const COMPOSER_TEXTAREA_HUB_MIN_HEIGHT_PX = 80;
export const COMPOSER_TEXTAREA_MAX_HEIGHT_PX = 200;

/** Single-line grow-up textarea sizing; `height: 0` reset avoids a tall empty box after width changes. */
export function adjustComposerTextareaHeight(
  textarea: HTMLTextAreaElement,
  options?: { minHeightPx?: number }
): void {
  const minHeight = options?.minHeightPx ?? COMPOSER_TEXTAREA_MIN_HEIGHT_PX;
  textarea.style.height = '0px';
  const next = Math.min(
    Math.max(textarea.scrollHeight, minHeight),
    COMPOSER_TEXTAREA_MAX_HEIGHT_PX
  );
  textarea.style.height = `${next}px`;
  textarea.style.overflowY =
    textarea.scrollHeight > COMPOSER_TEXTAREA_MAX_HEIGHT_PX ? 'auto' : 'hidden';
}
