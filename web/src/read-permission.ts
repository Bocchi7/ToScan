import type { ReadPermissionRequest } from '../../src/browser-permission.ts';

export interface Prompt {
  request: ReadPermissionRequest;
  grant: () => Promise<boolean>;
  status: 'waiting' | 'requesting' | 'declined' | 'expired';
  finish: (granted: boolean, status?: 'declined' | 'expired') => void;
  promise: Promise<boolean>;
}
let prompts: Prompt[] = [];
const listeners = new Set<() => void>();
const declinedOrigins = new Set<string>();
export function resetReadPermissionDecisions() { declinedOrigins.clear(); }
export function readPermissionDeclined(url: string, target?: string) {
  return [url, target].some(value => value && URL.canParse(value) && declinedOrigins.has(new URL(value).origin));
}
function publish() { prompts = [...prompts]; for (const notify of listeners) notify(); }

export function requestReadPermission(request: ReadPermissionRequest, grant: () => Promise<boolean>): Promise<boolean> {
  const origin = new URL(request.target).origin;
  if (declinedOrigins.has(origin)) return Promise.resolve(false);
  const existing = prompts.find(p => ['waiting', 'requesting'].includes(p.status) && new URL(p.request.target).origin === origin);
  if (existing) return existing.promise;
  const result = Promise.withResolvers<boolean>();
  let finished = false;
  const timer = setTimeout(() => prompt.finish(false, 'expired'), Math.max(0, Math.min(60_000, request.expires - Date.now())));
  const prompt: Prompt = { request, grant, status: 'waiting', promise: result.promise, finish(granted, status = 'declined') {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (granted) prompts = prompts.filter(p => p !== prompt);
    else { prompt.status = status; declinedOrigins.add(origin); }
    publish();
    result.resolve(granted);
  } };
  prompts.push(prompt);
  publish();
  return result.promise;
}

export function cancelReadPermissions() {
  for (const prompt of prompts) prompt.finish(false);
  prompts = [];
  publish();
}

export function cancelReadPermission(id: string) {
  prompts.find(p => p.request.id === id)?.finish(false);
}

export const getReadPermissions = () => prompts;
export function subscribeReadPermissions(callback: () => void) {
  listeners.add(callback);
  return () => { listeners.delete(callback); };
}
export function dismissReadPermission(prompt: Prompt) {
  prompts = prompts.filter(p => p !== prompt);
  publish();
}
export function grantReadPermission(prompt: Prompt) {
  if (prompt.status !== 'waiting') return;
  prompt.status = 'requesting';
  publish();
  // Keep the permission request in the original click's synchronous stack.
  try {
    void prompt.grant().then(granted => prompt.finish(granted), () => prompt.finish(false));
  } catch { prompt.finish(false); }
}
