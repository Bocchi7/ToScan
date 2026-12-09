import { needsReadPermission } from '../../src/browser-permission.ts';
import { requestReadPermission } from '../../web/src/read-permission.ts';
import { permissionChannel } from './permission-channel.ts';

export async function resolveReadPermission(result: unknown, remaining = 2): Promise<unknown> {
  if (!needsReadPermission(result)) return result;
  if (!remaining) {
    void chrome.runtime.sendMessage({ type: 'permission-cancel', id: result.id }).catch(() => {});
    return null;
  }
  const close = await permissionChannel(result.id);
  if (!close) return null;
  try {
    const granted = await requestReadPermission(result,
      () => chrome.runtime.sendMessage({ type: 'permission-grant', id: result.id }));
    if (!granted) return null;
    const resumed = await chrome.runtime.sendMessage({ type: 'permission-resume', id: result.id });
    return needsReadPermission(resumed) ? resolveReadPermission(resumed, remaining - 1) : resumed;
  } finally {
    void chrome.runtime.sendMessage({ type: 'permission-cancel', id: result.id }).catch(() => {});
    close();
  }
}
