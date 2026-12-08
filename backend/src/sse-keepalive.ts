import type { Response } from 'express';

/**
 * Idle gap before we inject an SSE comment. Must stay under the shortest idle
 * cut we still see in practice (~5s socket timers, ALB 60s, Cloudflare ~100s,
 * undici's 300s body timeout). York LLM often sends nothing during prompt
 * prefill; without these bytes the client aborts and the turn looks dropped.
 */
export const SSE_KEEPALIVE_IDLE_MS = 4_000;

const SSE_KEEPALIVE_CHUNK = Buffer.from(': ping\n\n');

interface KeepaliveState {
  lastByteAt: number;
  stop: () => void;
}

const keepalives = new WeakMap<Response, KeepaliveState>();

export function resolveSseKeepaliveIdleMs(): number {
  const raw = process.env.YORK_SSE_KEEPALIVE_MS?.trim();
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 20) return parsed;
  return SSE_KEEPALIVE_IDLE_MS;
}

/** Mark the stream active so a keepalive is not inserted into a live chunk. */
export function noteSseActivity(res: Response): void {
  const state = keepalives.get(res);
  if (state) state.lastByteAt = Date.now();
}

/**
 * Write `: ping` comments only after the stream has been idle, so we never
 * split an in-flight SSE event. Safe for OpenAI and Anthropic parsers, which
 * ignore comment lines.
 */
export function ensureSseKeepalive(res: Response): void {
  if (keepalives.has(res)) return;

  const state: KeepaliveState = {
    lastByteAt: Date.now(),
    stop: () => undefined,
  };
  const idleMs = resolveSseKeepaliveIdleMs();
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      state.stop();
      return;
    }
    if (Date.now() - state.lastByteAt < idleMs) return;
    try {
      res.write(SSE_KEEPALIVE_CHUNK);
      const socket = res.socket as { uncork?: () => void } | null;
      socket?.uncork?.();
      state.lastByteAt = Date.now();
    } catch {
      state.stop();
    }
  }, idleMs);
  timer.unref?.();

  state.stop = () => {
    clearInterval(timer);
    keepalives.delete(res);
  };
  keepalives.set(res, state);
  res.once('close', state.stop);
  res.once('finish', state.stop);
}

export function stopSseKeepalive(res: Response): void {
  keepalives.get(res)?.stop();
}

/** Commit a streaming response before upstream bytes exist (queue wait / prefill). */
export function beginSseResponse(res: Response): void {
  if (res.headersSent || res.writableEnded) return;
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  ensureSseKeepalive(res);
}
