import { captureSelected } from './browser-read.ts';
import { buildImportUrl } from '../../src/link-import.ts';
declare const __TOSCAN_WEB_ORIGIN__: string;
const key = (id: number) => 'import-' + id;
chrome.action.onClicked.addListener(tab => {
  if (tab.id !== undefined) void chrome.sidePanel.open({ tabId: tab.id });
});
chrome.tabs.onRemoved.addListener(id => { void chrome.storage.session.remove(key(id)); });

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  async function handle() {
    const panel = sender.url === chrome.runtime.getURL('panel.html');
    if (panel && m?.type === 'panel-capture') return captureSelected(m.url, m.target);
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
    const storageKey = key(sender.tab.id);
    const allowed = (await chrome.storage.session.get(storageKey))[storageKey];
    if (!Array.isArray(allowed)) return;
    if (m?.type === 'capture-linked' && allowed.includes(m.parent) && typeof m.url === 'string' &&
        new URL(m.url).origin === new URL(m.parent).origin) return captureSelected(m.url, m.url);
    if (m?.type === 'available') return allowed;
    if (m?.type === 'capture' && typeof m.url === 'string' && allowed.includes(m.url)) return captureSelected(m.url, m.target);
  }
  void handle().then(value => reply(value ?? null), () => reply(null));
  return true;
});
