import type { BrowserReadResult } from './contracts.ts';

// Extension/workbench protocol only; never sent to the model or analysis API.
export interface ReadPermissionRequest {
  kind: 'permission-required';
  id: string;
  url: string;
  target: string;
  expires: number;
  reason?: 'source' | 'redirect' | 'related';
}

export type BrowserCaptureResult = BrowserReadResult | ReadPermissionRequest;

export function needsReadPermission(value: unknown): value is ReadPermissionRequest {
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'permission-required') return false;
  const p = value as ReadPermissionRequest;
  return typeof p.id === 'string' && typeof p.url === 'string' && typeof p.target === 'string' &&
    Number.isFinite(p.expires) && URL.canParse(p.url) && URL.canParse(p.target) && new URL(p.target).protocol === 'https:';
}
