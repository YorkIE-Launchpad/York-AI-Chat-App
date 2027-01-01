export const COMPOSER_TEXTAREA_MAX_HEIGHT_PX = 200;

/** Single-line grow-up textarea sizing; `height: 0` reset avoids a tall empty box after width changes. */
export function adjustComposerTextareaHeight(textarea: HTMLTextAreaElement): void {
  textarea.style.height = '0px';
  const next = Math.min(textarea.scrollHeight, COMPOSER_TEXTAREA_MAX_HEIGHT_PX);
  textarea.style.height = `${next}px`;
  textarea.style.overflowY =
    textarea.scrollHeight > COMPOSER_TEXTAREA_MAX_HEIGHT_PX ? 'auto' : 'hidden';
}
