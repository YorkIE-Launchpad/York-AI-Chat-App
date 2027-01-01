/**
 * Detect OpenAI-compatible SSE chunks that carry non-empty assistant text.
 * Used by the York LLM proxy to reject silent empty completions.
 */

export function sseBufferHasModelText(buffer: string): boolean {
  if (!buffer) return false;
  for (const line of buffer.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice('data:'.length).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{
          delta?: { content?: unknown; reasoning_content?: unknown };
          message?: { content?: unknown };
          text?: unknown;
        }>;
        message?: { content?: unknown };
      };
      const choice = parsed.choices?.[0];
      if (choice && textish(choice.delta?.content)) return true;
      if (choice && textish(choice.delta?.reasoning_content)) return true;
      if (choice && textish(choice.message?.content)) return true;
      if (choice && textish(choice.text)) return true;
      if (textish(parsed.message?.content)) return true;
    } catch {
      // ignore malformed SSE lines
    }
  }
  return false;
}

function textish(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function openAiEmptyStreamErrorSse(): string {
  return `data: ${JSON.stringify({
    error: { message: 'empty_success_result', type: 'upstream_error' },
  })}\n\ndata: [DONE]\n\n`;
}

export function nonStreamingBodyHasModelText(body: string): boolean {
  if (!body.trim()) return false;
  try {
    const parsed = JSON.parse(body) as {
      choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
      message?: { content?: unknown };
    };
    const choice = parsed.choices?.[0];
    if (textish(choice?.message?.content)) return true;
    if (textish(choice?.text)) return true;
    if (textish(parsed.message?.content)) return true;
  } catch {
    return body.trim().length > 0;
  }
  return false;
}

export function openAiEmptyCompletionJson(): string {
  return JSON.stringify({
    error: {
      message: 'empty_success_result',
      type: 'upstream_error',
    },
  });
}
