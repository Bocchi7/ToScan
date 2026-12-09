import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export type TraceEvent = {
  time: string; traceId: string; spanId: string; scope: string; event: string; elapsedMs: number;
  [key: string]: unknown;
};
export type TraceSink = (event: TraceEvent) => void;
const storage = new AsyncLocalStorage<{ traceId: string; spanId: string; scope: string; started: number; sink: TraceSink }>();
const stderr: TraceSink = event => console.error('[toscan]', JSON.stringify(event));

/** Request-local correlation without changing the analysis/service contracts. */
export function withTrace<T>(scope: string, work: () => T, sink?: TraceSink): T {
  const parent = storage.getStore();
  if (!parent && !sink && process.env.TOSCAN_DEBUG_LOG !== '1') return work();
  return storage.run({ traceId: parent?.traceId ?? randomUUID(), spanId: randomUUID(), scope,
    started: performance.now(), sink: sink ?? parent?.sink ?? stderr }, work);
}

export function tracing() { return !!storage.getStore(); }

/** Callers pass bounded diagnostic fields, never raw questions, evidence, errors or credentials. */
export function trace(event: string, fields: Record<string, unknown> = {}) {
  const context = storage.getStore();
  if (!context) return;
  try {
    context.sink({ ...fields, time: new Date().toISOString(), traceId: context.traceId,
      spanId: context.spanId, scope: context.scope, event, elapsedMs: Math.round(performance.now() - context.started) });
  } catch { /* Observability must not change an analysis result. */ }
}

export function safeUrl(address: string) {
  try { const url = new URL(address); return (url.origin + url.pathname).slice(0, 300); }
  catch { return '[invalid URL]'; }
}
