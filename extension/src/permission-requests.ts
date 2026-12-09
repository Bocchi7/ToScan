import type { ReadPermissionRequest } from '../../src/browser-permission.ts';

interface Pending {
  request: ReadPermissionRequest;
  owner: string;
  proposal: boolean;
  captureTarget?: string;
  timer: ReturnType<typeof setTimeout>;
}
const pending = new Map<string, Pending>();

function owner(sender: chrome.runtime.MessageSender) {
  return JSON.stringify([sender.id, sender.tab?.id, sender.frameId, sender.documentId, sender.url]);
}

function find(id: string, sender: chrome.runtime.MessageSender) {
  const item = pending.get(id);
  return item && item.owner === owner(sender) && item.request.expires > Date.now() ? item : undefined;
}

function discard(id: string) {
  const item = pending.get(id);
  if (item) clearTimeout(item.timer);
  pending.delete(id);
}

export function preparePermission(url: string, target: string, sender: chrome.runtime.MessageSender, proposal = false,
  captureTarget: string | undefined = target, reason: ReadPermissionRequest['reason'] = 'redirect'): ReadPermissionRequest {
  const id = crypto.randomUUID();
  const request: ReadPermissionRequest = { kind: 'permission-required', id, url, target, reason, expires: Date.now() + 60_000 };
  pending.set(id, { request, owner: owner(sender), proposal, captureTarget, timer: setTimeout(() => discard(id), 60_000) });
  return request;
}

// This must be called directly from onMessage, before any await. An async
// storage/permission lookup here loses Chrome's propagated user gesture.
export function grantPermission(id: string, sender: chrome.runtime.MessageSender): Promise<boolean> {
  const item = find(id, sender);
  if (!item) return Promise.resolve(false);
  return chrome.permissions.request({ origins: [new URL(item.request.target).origin + '/*'] }).catch(() => false);
}

export function cancelPermission(id: string, sender: chrome.runtime.MessageSender) {
  if (find(id, sender)) discard(id);
}

export function takePermission(id: string, sender: chrome.runtime.MessageSender) {
  const item = find(id, sender);
  if (item) discard(id);
  return item;
}

export function connectPermission(port: chrome.runtime.Port) {
  if (!port.name.startsWith('read-permission:')) return;
  const id = port.name.slice('read-permission:'.length);
  if (!port.sender || !find(id, port.sender)) { port.disconnect(); return; }
  // Client heartbeats keep this short-lived request alive across service-worker
  // idling. Closing the UI disconnects the port and releases the request.
  port.onMessage.addListener(() => { if (!port.sender || !find(id, port.sender)) port.disconnect(); });
  port.onDisconnect.addListener(() => discard(id));
  port.postMessage({ ready: true });
}
