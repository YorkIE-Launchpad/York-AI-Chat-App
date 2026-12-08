/**
 * Legacy fetch interceptor — disabled.
 *
 * pi-ai routes York LLM via the OpenAI SDK. Wrapping `response.body` to hold a
 * concurrency slot until the stream ends broke streaming / leaked slots, which
 * made later chats wait minutes for "Connected to York LLM".
 *
 * Concurrency is now gated at the agent-turn / one-shot level instead
 * (see `acquireYorkLlmSlot` in agent-runner + sdk-one-shot).
 *
 * The OpenAI SDK still aborts a stream at 10 minutes even while tokens are
 * arriving. York turns legitimately run longer; the agent activity timeout
 * (and its AbortSignal) is the real cap.
 */

import OpenAI from 'openai';
import { YORK_LLM_PROMPT_TIMEOUT_MS } from '../../shared/york-llm-config';

type FetchFn = typeof fetch;

let installed = false;
let originalFetch: FetchFn | null = null;

export function installYorkLlmFetchGate(_fetchImpl: FetchFn = globalThis.fetch): void {
  OpenAI.DEFAULT_TIMEOUT = YORK_LLM_PROMPT_TIMEOUT_MS;
  installed = true;
}

export function uninstallYorkLlmFetchGate(): void {
  if (!installed) return;
  if (originalFetch) {
    globalThis.fetch = originalFetch;
    originalFetch = null;
  }
  installed = false;
}

export function isYorkLlmFetchGateInstalled(): boolean {
  return installed;
}

/** @internal test helper — passthrough (no acquire) */
export async function yorkLlmGatedFetchForTests(
  fetchFn: FetchFn,
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  return fetchFn(input, init);
}
