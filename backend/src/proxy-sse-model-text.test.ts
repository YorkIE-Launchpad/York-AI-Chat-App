import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  nonStreamingBodyHasModelText,
  openAiEmptyStreamErrorSse,
  sseBufferHasModelText,
} from './proxy-sse-model-text.js';

describe('proxy-sse-model-text', () => {
  it('detects OpenAI-style delta content', () => {
    const chunk = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n';
    assert.equal(sseBufferHasModelText(chunk), true);
  });

  it('rejects empty choice arrays and bare DONE', () => {
    assert.equal(sseBufferHasModelText('data: {"choices":[]}\n\n'), false);
    assert.equal(sseBufferHasModelText('data: [DONE]\n\n'), false);
    assert.equal(sseBufferHasModelText(': ping\n\n'), false);
  });

  it('detects non-streaming message content', () => {
    const body = JSON.stringify({
      choices: [{ message: { content: 'hello' } }],
    });
    assert.equal(nonStreamingBodyHasModelText(body), true);
    assert.equal(
      nonStreamingBodyHasModelText(JSON.stringify({ choices: [{ message: { content: '' } }] })),
      false
    );
  });

  it('emits parseable empty stream error SSE', () => {
    const frame = openAiEmptyStreamErrorSse();
    assert.match(frame, /empty_success_result/);
    assert.match(frame, /\[DONE\]/);
  });
});
