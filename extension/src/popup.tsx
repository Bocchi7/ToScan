import { FileSearch, Link2, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { parseWebUrl } from '../../src/link-import.ts';
import { App } from '../../web/src/App.tsx';
import { createHttpApi } from '../../web/src/api.ts';
import { collect } from './collect.ts';
import { highlightSelection, readPageSelection } from './highlight.ts';
import '../../web/src/styles.css';
import './popup.css';

declare const __TOSCAN_WEB_ORIGIN__: string;
const api = createHttpApi(__TOSCAN_WEB_ORIGIN__);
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
      if (info.windowId === windowId) void rescan();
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
  return <App key={key} api={api} storageKey={key} linkPicker={(rows, change) =>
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
    {scanNotice && <p className="status compact" role="status">{scanNotice}</p>}
  </section>;
}

async function openPermissionPage(tabId: number, origin: string) {
  const url = new URL(chrome.runtime.getURL('popup.html'));
  url.search = new URLSearchParams({ tab: String(tabId), origin }).toString();
  await chrome.tabs.create({ url: url.href });
}

function PermissionPage({ tabId, origin }: { tabId: number; origin: string }) {
  const [notice, setNotice] = useState('');
  const [requesting, setRequesting] = useState(false);

  async function authorize() {
    setRequesting(true);
    setNotice('');
    try {
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) {
        setNotice('未获得权限。');
        return;
      }
      await chrome.tabs.update(tabId, { active: true });
      await chrome.tabs.getCurrent().then((tab) => tab?.id === undefined ? undefined : chrome.tabs.remove(tab.id));
    } catch {
      setNotice('无法返回原网页，请确认原标签页仍然打开。');
    } finally {
      setRequesting(false);
    }
  }
  return <main className="permission-page">
    <header><h1>读取嵌入页面</h1></header>
    <p>{new URL(origin).host}</p>
    <footer><button className="primary" type="button" disabled={requesting} onClick={() => void authorize()}>授权并返回</button></footer>
    {notice && <p className="status" role="status">{notice}</p>}
  </main>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing extension root');
const params = new URLSearchParams(location.search);
const origin = parseWebUrl(params.get('origin') ?? '');
const tabId = Number(params.get('tab'));
const permissionPage = params.has('tab') && Number.isSafeInteger(tabId) && origin;
createRoot(root).render(permissionPage ? <PermissionPage tabId={tabId} origin={origin.href} /> : <SidePanel />);
