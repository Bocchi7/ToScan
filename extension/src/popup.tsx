import { ArrowUpRight, FileSearch, Link2, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { buildImportUrl, parseWebUrl } from '../../src/link-import.ts';
import { collect } from './collect.ts';
import { highlightSelection, readPageSelection } from './highlight.ts';
import './popup.css';

declare const __TOSCAN_WEB_ORIGIN__: string;

type ScanState =
  | { status: 'scanning' }
  | { status: 'unsupported' }
  | {
    status: 'ready';
    result: NonNullable<Awaited<ReturnType<typeof collect>>>;
    tabId: number;
    documents: string[];
  };

function Popup() {
  const [scan, setScan] = useState<ScanState>({ status: 'scanning' });
  const [selected, setSelected] = useState<string[]>([]);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [scanNotice, setScanNotice] = useState('');

  async function rescan() {
    setScan({ status: 'scanning' });
    setFailed(false);
    setScanNotice('');
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const sourceUrl = tab?.url && parseWebUrl(tab.url)?.href;
      if (tab?.id === undefined || !sourceUrl) {
        setScan({ status: 'unsupported' });
        return;
      }
      const result = await collect(tab.id, sourceUrl);
      if (!result) {
        setScan({ status: 'unsupported' });
        return;
      }
      const urls = new Set(result.candidates.map((item) => item.url));
      const previous = await readPageSelection(tab.id, result.documentId);
      const selection = previous.urls.filter((url) => urls.has(url));
      const documents = [...new Set([
        ...previous.documentIds,
        ...[...result.targets.values()].flatMap((targets) => targets.map(({ documentId }) => documentId)),
      ])];
      if (previous.urls.length) {
        await highlightSelection(tab.id, result.documentId, selection, result.targets, documents);
      }
      setSelected(selection);
      setScan({ status: 'ready', result, tabId: tab.id, documents });
    } catch {
      setScan({ status: 'unsupported' });
    }
  }

  useEffect(() => { void rescan(); }, []);

  function select(url: string, checked: boolean) {
    if (scan.status !== 'ready') return;
    const next = checked ? [...selected, url] : selected.filter((item) => item !== url);
    setSelected(next);
    setFailed(false);
    void highlightSelection(scan.tabId, scan.result.documentId, next, scan.result.targets, scan.documents);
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

  async function open(urls: string[]) {
    setOpening(true);
    setFailed(false);
    try {
      const secure = urls.map(value => new URL(value)).filter(url => url.protocol === 'https:');
      const origins = [...new Set(secure.map(url => url.origin + '/*'))];
      const granted = origins.length > 0 && await chrome.permissions.request({ origins }).catch(() => false);
      if (granted) {
        const opened = await chrome.runtime.sendMessage({ type: 'import', urls, allowed: secure.map(url => url.href) });
        if (!opened) throw new Error('Import failed');
      } else {
        await chrome.tabs.create({ url: buildImportUrl(__TOSCAN_WEB_ORIGIN__, urls) });
      }
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  }

  const candidates = scan.status === 'ready' ? scan.result.candidates : [];
  const controls = scan.status === 'ready' ? scan.result.controls : [];
  const search = query.trim().toLocaleLowerCase();
  const visibleCandidates = candidates.filter(({ label, url }) => !search || (label + '\n' + url).toLocaleLowerCase().includes(search));

  return <main>
    <header>
      <span className="logo"><FileSearch size={20} aria-hidden="true" /></span>
      <h1>协议与隐私链接</h1>
      <button className="icon-button" title="重新扫描" aria-label="重新扫描" type="button"
        disabled={scan.status === 'scanning' || opening} onClick={() => void rescan()}><RotateCw size={17} aria-hidden="true" /></button>
    </header>
    {scan.status === 'scanning' && <p className="status" role="status">正在扫描当前页面…</p>}
    {scan.status === 'unsupported' && <p className="status" role="status">无法扫描此页面。</p>}
    {scan.status === 'ready' && candidates.length === 0 && controls.length === 0 && <p className="status" role="status">未找到可见的协议或隐私链接。</p>}
    {candidates.length > 0 && <div className="search"><input type="search" aria-label="搜索协议链接" placeholder="搜索链接名称或地址" value={query} onChange={(event) => setQuery(event.target.value)} /></div>}
    {candidates.length > 0 && visibleCandidates.length === 0 && <p className="status" role="status">没有匹配的链接。</p>}
    {visibleCandidates.length > 0 && <ul className="link-list" aria-label="协议链接">
      {visibleCandidates.map((item) => <li key={item.url}>
        <label>
          <input type="checkbox" checked={selected.includes(item.url)} disabled={opening}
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
    {scan.status === 'ready' && scan.result.origins.length > 0 && <details className="scan-details">
      <summary>还有未读取的嵌入页面</summary>
      <ul>{scan.result.origins.map((origin) => <li key={origin}>
        <button type="button" className="secondary" onClick={() => void scanFrames(origin, scan.tabId)}>读取 {new URL(origin).host}</button>
      </li>)}</ul>
    </details>}
    {scanNotice && <p className="status compact" role="status">{scanNotice}</p>}
    {failed && <div className="failed" role="alert">
      <p>未能打开 ToScan 网页。</p>
      {selected.length > 0 && <textarea readOnly aria-label="可复制的协议链接" rows={3} value={selected.join('\n')} />}
    </div>}
    {selected.length > 0 && <p className="status compact">授权所选网站后，若服务端读取失败，扩展会在你提交问题后从后台标签页读取协议正文。</p>}
    <footer>
      {candidates.length > 0 && <span className="count" aria-live="polite">已选 {selected.length} 项 · 共 {candidates.length} 条</span>}
      <button type="button" className={selected.length ? 'primary' : 'secondary'} disabled={opening}
        onClick={() => void open(selected)}>
        {selected.length ? '导入到 ToScan' : '打开 ToScan'}<ArrowUpRight size={16} aria-hidden="true" />
      </button>
    </footer>
  </main>;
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

function RedirectPermission({ source, target }: { source: URL; target: URL }) {
  const close = () => window.close();
  async function authorize() {
    try { await chrome.permissions.request({ origins: [target.origin + '/*'] }); }
    finally { close(); }
  }
  return <main className="permission-page">
    <header><h1>读取跳转后的协议</h1></header>
    <p>所选链接从 {source.host} 跳转到了 {target.host}。允许扩展读取目标网站的协议正文吗？</p>
    <footer><button type="button" onClick={close}>跳过</button>
      <button type="button" className="primary" onClick={() => void authorize()}>授权读取 {target.host}</button></footer>
  </main>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing extension root');
const params = new URLSearchParams(location.search);
const origin = parseWebUrl(params.get('origin') ?? '');
const tabId = Number(params.get('tab'));
const permissionPage = params.has('tab') && Number.isSafeInteger(tabId) && origin;
const target = parseWebUrl(params.get('redirect') ?? '');
const source = parseWebUrl(params.get('source') ?? '');
createRoot(root).render(target?.protocol === 'https:' && source?.protocol === 'https:'
  ? <RedirectPermission source={source} target={target} /> : permissionPage ? <PermissionPage tabId={tabId} origin={origin.href} /> : <Popup />);
