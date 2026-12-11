import { FileSearch, Link2, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { parseWebUrl, secureCaptureUrl } from '../../src/link-import.ts';
import { App } from '../../web/src/App.tsx';
import { createHttpApi } from '../../web/src/api.ts';
import { collect } from './collect.ts';
import { authorize } from './authorize.ts';
import { resolveReadPermission } from './permission-client.ts';
import type { BrowserReadResult } from '../../src/contracts.ts';
import { highlightSelection, readPageSelection } from './highlight.ts';
import '../../web/src/styles.css';
import './panel.css';
import config from '../../config/default.json' with { type: 'json' };

declare const __TOSCAN_WEB_ORIGIN__: string;
const api = createHttpApi(__TOSCAN_WEB_ORIGIN__, {
  authorize: async urls => urls.filter(url => !!secureCaptureUrl(url)),
  confirmDestination: async (source, target) => (await resolveReadPermission(await chrome.runtime.sendMessage({
    type: 'permission-proposal', url: source, target: target.href,
  }))) === true,
  read: async (url, target, related) => (await resolveReadPermission(await chrome.runtime.sendMessage({ type: 'panel-capture', url, target, related }))) as BrowserReadResult | null,
});
const workspaceUrl = new URL(__TOSCAN_WEB_ORIGIN__);
const settingsUrl = ['localhost', '127.0.0.1', '[::1]'].includes(workspaceUrl.hostname)
  ? new URL('/?settings=1', workspaceUrl).href : undefined;
type Scan = { tabId: number; result: NonNullable<Awaited<ReturnType<typeof collect>>>; documents: string[] };

function SidePanel() {
  const [scan, setScan] = useState<Scan | null>(null);
  const [notice, setNotice] = useState('正在扫描当前页面…');
  const revision = useRef(0);
  const source = useRef<number | undefined>(undefined);
  const rescan = useCallback(async () => {
    const sequence = ++revision.current;
    setScan(null);
    setNotice('正在扫描当前页面…');
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (sequence !== revision.current) return;
      source.current = tab?.id;
      if (tab?.id === undefined || !tab.url || !parseWebUrl(tab.url)) throw Error();
      const result = await collect(tab.id, tab.url);
      if (!result) throw Error();
      const previous = await readPageSelection(tab.id, result.documentId);
      const documents = [...new Set([...previous.documentIds, ...[...result.targets.values()].flatMap(list => list.map(t => t.documentId))])];
      if (sequence === revision.current) setScan({ tabId: tab.id, result, documents });
    } catch {
      if (sequence === revision.current) setNotice('无法读取当前页面。请在普通网页上点击 ToScan 图标，再重新扫描。');
    }
  }, []);
  useEffect(() => {
    let active = true;
    let windowId: number | undefined;
    void chrome.windows.getCurrent().then(win => {
      if (active) { windowId = win.id; void rescan(); }
    });
    function activated(info: chrome.tabs.OnActivatedInfo) {
      if (info.windowId !== windowId || info.tabId === source.current) return;
      void chrome.tabs.get(info.tabId).then(tab => {
        if (!tab.url?.startsWith(chrome.runtime.getURL('popup.html') + '?')) void rescan();
      }).catch(() => {});
    }
    function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
      if (id === source.current && (change.url || change.status === 'complete' || change.status === 'loading')) void rescan();
    }
    chrome.tabs.onActivated.addListener(activated);
    chrome.tabs.onUpdated.addListener(updated);
    return () => {
      active = false;
      revision.current++;
      chrome.tabs.onActivated.removeListener(activated);
      chrome.tabs.onUpdated.removeListener(updated);
    };
  }, [rescan]);
  if (!scan) return <main className="panel-notice"><p role="status">{notice}</p><button onClick={rescan}>重新扫描</button></main>;
  const key = 'toscan.panel.' + scan.tabId + '.' + scan.result.documentId;
  return <App key={key} api={api} settingsUrl={settingsUrl} storageKey={key} linkPicker={(rows, change) =>
    <Picker scan={scan} selected={rows} change={change} rescan={rescan} />} />;
}

function Picker({ scan, selected, change, rescan }: {
  scan: Scan; selected: string[]; change: (urls: string[]) => void; rescan: () => void;
}) {
  const [query, setQuery] = useState('');
  const [scanNotice, setScanNotice] = useState('');
  useEffect(() => {
    void highlightSelection(scan.tabId, scan.result.documentId, selected.filter(Boolean), scan.result.targets, scan.documents);
  }, [scan, selected]);
  function select(url: string, checked: boolean) {
    if (checked && selected.filter(Boolean).length >= config.limits.maxInitialUrls) {
      setScanNotice('首次分析最多选择 ' + config.limits.maxInitialUrls + ' 个协议，请取消一个后再选择。');
      return;
    }
    setScanNotice('');
    change(checked ? [...selected.filter(Boolean), url] : selected.filter(item => item !== url));
  }
  async function scanFrames(origin: string, tabId: number) {
    try {
      if (await chrome.permissions.contains({ origins: [origin] })) {
        setScanNotice('当前嵌入页面无法读取。');
      } else {
        await openPermissionPage(tabId, origin);
      }
    } catch {
      setScanNotice('无法读取嵌入页面。');
    }
  }

  const candidates = scan.result.candidates;
  const controls = scan.result.controls;
  const search = query.trim().toLocaleLowerCase();
  const visibleCandidates = candidates.filter(({ label, url }) => !search || (label + '\n' + url).toLocaleLowerCase().includes(search));

  return <section className="picker">
    <header>
      <span className="logo"><FileSearch size={20} aria-hidden="true" /></span>
      <strong>本页协议</strong>
      <span className="count" role="status">已选 {selected.filter(Boolean).length} 项</span>
      <button className="icon-button" title="重新扫描" aria-label="重新扫描" type="button"
        onClick={() => void rescan()}><RotateCw size={17} aria-hidden="true" /></button>
    </header>
    {candidates.length === 0 && controls.length === 0 && <p className="status" role="status">未找到可见的协议或隐私链接。</p>}
    {candidates.length > 0 && <div className="search"><input type="search" aria-label="搜索协议链接" placeholder="搜索链接名称或地址" value={query} onChange={(event) => setQuery(event.target.value)} /></div>}
    {candidates.length > 0 && visibleCandidates.length === 0 && <p className="status" role="status">没有匹配的链接。</p>}
    {visibleCandidates.length > 0 && <ul className="link-list" aria-label="协议链接">
      {visibleCandidates.map((item) => <li key={item.url}>
        <label>
          <input type="checkbox" checked={selected.includes(item.url)}
            onChange={(event) => select(item.url, event.target.checked)} />
          <Link2 size={16} aria-hidden="true" />
          <strong>{item.label}</strong>
        </label>
        <a className="link-address" dir="ltr" href={item.url} target="_blank" rel="noopener noreferrer">{item.url}</a>
      </li>)}
    </ul>}
    {controls.length > 0 && <details className="scan-details" open={!candidates.length || undefined}>
      <summary>未能获取地址的条款 · {controls.length}</summary>
      <ul>{controls.map((label) => <li key={label}>{label}</li>)}</ul>
      <p>可在原网页展开条款后重新扫描。若条款打开在新页面，可复制该页面的地址到 ToScan。</p>
    </details>}
    {scan.result.origins.length > 0 && <details className="scan-details">
      <summary>还有未读取的嵌入页面</summary>
      <ul>{scan.result.origins.map((origin) => <li key={origin}>
        <button type="button" className="secondary" onClick={() => void scanFrames(origin, scan.tabId)}>读取 {new URL(origin).host}</button>
      </li>)}</ul>
    </details>}
    {selected.some(Boolean) && <button type="button" className="secondary" onClick={async () => {
      const urls = selected.filter(Boolean);
      const allowed = await authorize(urls);
      if (!await chrome.runtime.sendMessage({ type: 'import', urls, allowed })) setScanNotice('无法打开工作台。');
    }}>在工作台打开</button>}
    {scanNotice && <p className="status compact" role="status">{scanNotice}</p>}
  </section>;
}

async function openPermissionPage(tabId: number, origin: string) {
  const url = new URL(chrome.runtime.getURL('popup.html'));
  url.search = new URLSearchParams({ tab: String(tabId), origin }).toString();
  await chrome.tabs.create({ url: url.href });
}

createRoot(document.getElementById('root')!).render(<SidePanel />);
