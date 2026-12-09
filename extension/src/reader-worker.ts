import { captureSelected, DestinationPermissionNeeded } from './browser-read.ts';
import { buildImportUrl, secureCaptureUrl } from '../../src/link-import.ts';
import { preparePermission, grantPermission, takePermission, cancelPermission, connectPermission } from './permission-requests.ts';
declare const __TOSCAN_WEB_ORIGIN__: string;
const key = (id: number) => 'import-' + id;
interface ReadTurn { documentId?: string; turn: string; urls: string[]; remaining: number; expires: number }
chrome.action.onClicked.addListener(tab => {
  if (tab.id !== undefined) void chrome.sidePanel.open({ tabId: tab.id });
});
chrome.tabs.onRemoved.addListener(id => { void chrome.storage.session.remove([key(id), 'read-turn-' + id]); });
chrome.runtime.onConnect.addListener(connectPermission);

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.type === 'permission-grant' && typeof m.id === 'string') {
    void grantPermission(m.id, sender).then(reply);
    return true;
  }
  async function capture(url: string, target?: string) {
    try { return await captureSelected(url, target); }
    catch (error) {
      if (error instanceof DestinationPermissionNeeded) return preparePermission(url, error.target, sender, false, target,
        new URL(error.target).origin === secureCaptureUrl(url)?.origin ? 'source' : 'redirect');
      throw error;
    }
  }
  async function handle() {
    const panel = sender.url === chrome.runtime.getURL('panel.html');
    if (m?.type === 'permission-cancel' && typeof m.id === 'string') { cancelPermission(m.id, sender); return; }
    if (m?.type === 'permission-resume' && typeof m.id === 'string') {
      const item = takePermission(m.id, sender);
      if (!item || !await chrome.permissions.contains({ origins: [new URL(item.request.target).origin + '/*'] })) return;
      return item.proposal ? true : capture(item.request.url, item.captureTarget);
    }
    if (panel && m?.type === 'permission-proposal') {
      const source = URL.parse(m.url);
      const target = URL.parse(m.target);
      if (!source || !target || source.protocol !== 'https:' || target.protocol !== 'https:' || target.username || target.password) return false;
      if (await chrome.permissions.contains({ origins: [target.origin + '/*'] })) return true;
      return preparePermission(source.href, target.href, sender, true);
    }
    if (panel && m?.type === 'panel-capture') {
      const source = secureCaptureUrl(m.url);
      if (!source) return;
      return m.related ? preparePermission(m.url, source.href, sender, false, m.target, 'related') : capture(m.url, m.target);
    }
    if (m?.type === 'import' && (panel || sender.url?.split('?')[0] === chrome.runtime.getURL('popup.html'))) {
      const tab = await chrome.tabs.create({ url: 'about:blank' });
      if (tab.id === undefined) throw new Error();
      try {
        await chrome.storage.session.set({ [key(tab.id)]: m.allowed });
        await chrome.tabs.update(tab.id, { url: buildImportUrl(__TOSCAN_WEB_ORIGIN__, m.urls) });
      } catch (error) { await chrome.tabs.remove(tab.id); throw error; }
      return true;
    }
    if (sender.frameId !== 0 || sender.origin !== __TOSCAN_WEB_ORIGIN__ || sender.tab?.id === undefined) return;
    if (m?.type === 'available') return true;
    const storageKey = 'read-turn-' + sender.tab.id;
    if (m?.type === 'begin-read-turn' && typeof m.turn === 'string' && Array.isArray(m.urls) && m.urls.length <= 3) {
      const urls = m.urls.filter((url: unknown) => typeof url === 'string' && url.length <= 2048 && secureCaptureUrl(url));
      await chrome.storage.session.set({ [storageKey]: { documentId: sender.documentId, turn: m.turn, urls,
        remaining: 2, expires: Date.now() + 240_000 } });
      return true;
    }
    const scope = (await chrome.storage.session.get(storageKey))[storageKey] as ReadTurn | undefined;
    if (!scope || scope.documentId !== sender.documentId || scope.turn !== m?.turn || scope.expires < Date.now()) return;
    if (m?.type === 'capture-linked' && scope.remaining > 0 && typeof m.url === 'string') {
      const source = secureCaptureUrl(m.url);
      if (!source || source.protocol !== 'https:' || !scope.urls.includes(m.parent) ||
          source.origin !== URL.parse(m.parent)?.origin || m.target !== m.url) return;
      scope.remaining--;
      await chrome.storage.session.set({ [storageKey]: scope });
      // A model-discovered URL is confirmed in the workbench even when the
      // browser already has this host permission. It cannot silently read a new site.
      return preparePermission(m.url, source.href, sender, false, m.target ?? m.url, 'related');
    }
    if (m?.type === 'capture' && typeof m.url === 'string' && scope.urls.includes(m.url)) return capture(m.url, m.target);
  }
  void handle().then(value => reply(value ?? null), () => reply(null));
  return true;
});
