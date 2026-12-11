import { ArrowUpRight, BookOpen, CircleAlert, FileSearch, Link2, LoaderCircle, MessageSquare, Plus, Send, Settings, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Citation, Source } from '../../src/contracts.ts';
import { parseWebUrl, reviewLinks } from '../../src/link-import.ts';
import { errorCode, requestMessage } from './api.ts';
import type { AnalysisApi } from './api.ts';
import { AnswerView } from './AnswerView.tsx';
import { EvidencePane } from './EvidencePane.tsx';
import { ReadPermissionPrompts } from './ReadPermissionPrompts.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';
import { defaultFeedbackUrl } from './feedback.ts';
import { emptyDraft, emptyWorkspace, loadWorkspace, saveWorkspace, selectCitation } from './workspace.ts';
import type { EvidenceSelection } from './workspace.ts';

export function App({ api, mockControls, feedbackUrl, storageKey, linkPicker, openSettings }: {
  api: AnalysisApi; mockControls?: React.ReactNode; feedbackUrl?: string; storageKey?: string;
  linkPicker?: (rows: string[], change: (rows: string[]) => void) => React.ReactNode;
  openSettings?: boolean;
}) {
  const [initial] = useState(() => loadWorkspace(storageKey));
  const [workspace, setWorkspace] = useState(initial.workspace);
  const [storageFailed, setStorageFailed] = useState(initial.storageFailed);
  const [pending, setPending] = useState<'submit' | 'clear' | null>(null);
  const [pendingSince, setPendingSince] = useState<number | null>(null);
  const [pendingSeconds, setPendingSeconds] = useState(0);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'chat' | 'evidence'>('chat');
  const [importNotice, setImportNotice] = useState(initial.imported?.error ?? '');
  const [settingsOpen, setSettingsOpen] = useState(openSettings ?? false);
  const mutation = useRef(false);
  const latestTurn = workspace.turns.at(-1);
  const analysisId = latestTurn?.answer.analysisId;
  const expired = workspace.expired === true;
  const draft = workspace.draft;
  const evidence = workspace.evidence;
  const evidenceTurn = evidence?.turn ?? workspace.turns.length - 1;
  const sources = workspace.turns[evidenceTurn]?.answer.sources ?? [];
  const { urls, invalid } = reviewLinks(draft.rows);
  const linkRequired = (!analysisId || expired) && !urls.length && !invalid.length;
  const feedback = parseWebUrl(feedbackUrl?.trim() || import.meta.env.VITE_TOSCAN_FEEDBACK_URL?.trim() || defaultFeedbackUrl);

  useEffect(() => {
    if (!pendingSince) {
      setPendingSeconds(0);
      return;
    }
    const update = () => setPendingSeconds(Math.floor((Date.now() - pendingSince) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [pendingSince]);

  useEffect(() => {
    if (initial.imported) history.replaceState(history.state, '', location.pathname + location.search);
    if (!initial.imported?.urls.length || initial.imported.error) return;
    function showReadAccess() {
      const connected = document.documentElement.dataset.toscanBrowserReader === 'available';
      setImportNotice(connected ? '' : '尚未连接 ToScan 扩展，当前将使用后端读取。若需浏览器补读，请启用扩展后刷新页面。');
    }
    const observer = new MutationObserver(showReadAccess);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-toscan-browser-reader'] });
    showReadAccess();
    return () => observer.disconnect();
  }, [initial]);

  useEffect(() => {
    try {
      saveWorkspace(workspace, storageKey);
    } catch {
      setStorageFailed(true);
    }
  }, [workspace, storageKey]);

  function updateRow(index: number, value: string) {
    setWorkspace((current) => ({ ...current, draft: { ...current.draft, rows: current.draft.rows.map((row, rowIndex) => rowIndex === index ? value : row) } }));
  }

  function changeRows(rows: string[]) {
    setWorkspace((current) => ({ ...current, draft: { ...current.draft, rows } }));
  }

  function showEvidence(selection: EvidenceSelection) {
    setWorkspace((current) => ({ ...current, evidence: selection }));
    const narrow = window.matchMedia('(max-width: 800px)').matches;
    setMobilePanel('evidence');
    if (narrow) {
      requestAnimationFrame(() => {
        const heading = document.getElementById('evidence-title');
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({ block: 'nearest' });
      });
    }
  }

  function chooseSource(turn: number, source: Source) {
    showEvidence({ turn, documentId: source.id });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.current) return;
    setChecked(true);
    setError('');
    const question = draft.question.trim();
    if (invalid.length || linkRequired || !question) {
      const form = event.currentTarget;
      const field = invalid.length ? 'url-' + invalid[0] : linkRequired ? 'url-0' : 'question';
      const target = linkRequired && linkPicker
        ? form.querySelector<HTMLElement>('.picker input[type="checkbox"]') ?? form.querySelector<HTMLElement>('.picker button')
        : form.elements.namedItem(field) as HTMLElement | null;
      target?.focus();
      return;
    }

    mutation.current = true;
    setPending('submit');
    setPendingSince(Date.now());
    const input = { rows: urls, question };
    const continuing = analysisId && !expired;
    try {
      const answer = continuing
        ? await api.followUp(analysisId, { question, ...(urls.length ? { additionalUrls: urls } : {}), consentToModel: true })
        : await api.create({ urls, question, consentToModel: true });
      const turnIndex = continuing ? workspace.turns.length : 0;
      const firstCitation = answer.citations[0];
      setWorkspace((current) => ({
        turns: [...(continuing ? current.turns : []), { input, answer }],
        draft: emptyDraft(),
        evidence: (continuing ? current.evidence : null) ?? (firstCitation ? selectCitation(turnIndex, firstCitation) : null),
      }));
      setChecked(false);
      setImportNotice('');
      requestAnimationFrame(() => document.getElementById('turn-' + turnIndex)?.scrollIntoView({ block: 'start' }));
    } catch (failure) {
      if (continuing && errorCode(failure) === 'NOT_FOUND') {
        setWorkspace((current) => {
          const prior = current.turns.flatMap(({ input: item }) => item.rows);
          const rows = reviewLinks([...prior, ...urls]).urls;
          return { ...current, expired: true, draft: { ...current.draft, rows: rows.length ? rows : [''] } };
        });
      }
      setError(requestMessage(failure));
    } finally {
      mutation.current = false;
      setPending(null);
      setPendingSince(null);
    }
  }

  function reset() {
    setWorkspace(emptyWorkspace());
    setError('');
    setChecked(false);
    setImportNotice('');
    setMobilePanel('chat');
    window.scrollTo(0, 0);
  }

  async function clear() {
    if (!analysisId || mutation.current || !window.confirm('清除当前对话及其原文快照？')) return;
    mutation.current = true;
    setPending('clear');
    setPendingSince(Date.now());
    setError('');
    setMobilePanel('chat');
    try {
      await api.clear(analysisId);
      reset();
    } catch (failure) {
      if (errorCode(failure) === 'NOT_FOUND') reset();
      else setError(requestMessage(failure));
    } finally {
      mutation.current = false;
      setPending(null);
      setPendingSince(null);
    }
  }

  const form = <form onSubmit={submit} className={analysisId ? 'composer follow-up' : 'composer'} noValidate>
    <header className="composer-heading">
      {analysisId ? <h2>{expired ? '重新分析' : '继续追问'}</h2> : <h1>分析用户协议</h1>}
    </header>
    <fieldset disabled={pending !== null}>
      <legend className={linkPicker ? 'sr-only' : undefined}>{analysisId && !expired ? '补充协议链接（可选）' : '协议链接'}</legend>
      {linkPicker ? <>
        {analysisId && !expired ? <details className="additional-agreements">
          <summary>补充协议（可选）{urls.length > 0 && ` · 已选 ${urls.length} 项`}</summary>
          {linkPicker(draft.rows, changeRows)}
        </details> : linkPicker(draft.rows, changeRows)}
        {checked && linkRequired && <small role="alert" className="field-error">请先勾选协议。</small>}
      </> : <>
      <div className="url-list">
        {draft.rows.map((row, index) => {
          const fieldError = (checked && invalid.includes(index)) || (checked && linkRequired && index === 0);
          return <div key={index} className="url-item">
            <div className="url-row">
              <div className={'url-field' + (fieldError ? ' invalid' : '')}>
                <Link2 size={17} aria-hidden="true" />
                <input id={'url-' + index} name={'url-' + index} type="text" inputMode="url" autoComplete="off"
                  aria-label={'协议链接 ' + (index + 1)} placeholder="https://example.org/terms"
                  value={row} onChange={(event) => updateRow(index, event.target.value)} aria-invalid={fieldError || undefined}
                  aria-describedby={fieldError ? 'link-error-' + index : undefined} />
              </div>
              <button type="button" className="icon-button" aria-label={'移除链接 ' + (index + 1)} title="移除链接"
                disabled={draft.rows.length === 1 && !row} onClick={() => changeRows(draft.rows.length === 1 ? [''] : draft.rows.filter((_, i) => i !== index))}>
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            {fieldError && <small id={'link-error-' + index} className="field-error">{linkRequired ? '请填写协议链接。' : '请输入完整的 HTTP 或 HTTPS 地址，地址中不能含有用户名或密码。'}</small>}
          </div>;
        })}
      </div>
      <button type="button" className="text-button add-link" onClick={() => {
        changeRows([...draft.rows, '']);
        requestAnimationFrame(() => document.getElementById('url-' + draft.rows.length)?.focus());
      }}><Plus size={17} aria-hidden="true" /> 添加链接</button>
      </>}
      {importNotice && <p className="notice" role="status">{importNotice}</p>}
      <label htmlFor="question" className="question-label">你的问题</label>
      <textarea id="question" name="question" rows={analysisId ? 3 : 4} value={draft.question}
        aria-invalid={checked && !draft.question.trim() || undefined}
        aria-describedby={checked && !draft.question.trim() ? 'question-error' : undefined}
        placeholder={analysisId && !expired ? '例如：平台可以把作品用于付费广告吗？' : '例如：上传原创插画后，平台可以把它用于付费广告吗？'}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
          // Some browsers report key code 229 when Enter confirms an IME selection.
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.form?.requestSubmit();
        }}
        onChange={(event) => setWorkspace((current) => ({ ...current, draft: { ...current.draft, question: event.target.value } }))} />
      {checked && !draft.question.trim() && <small id="question-error" className="field-error">请填写问题。</small>}
    </fieldset>
    {pending === 'submit' && <p className="analysis-progress" role="status">
      已用时 {pendingSeconds >= 60 ? `${Math.floor(pendingSeconds / 60)} 分 ${pendingSeconds % 60} 秒` : `${pendingSeconds} 秒`}。正在读取协议并整理可核对的原文，请耐心等待。
    </p>}
    {error && <p className="error-banner" role="alert"><CircleAlert size={17} aria-hidden="true" />{error}</p>}
    <div className="composer-footer">
      <p>提交即同意将问题、协议材料及本次对话历史发送给托管模型。当前标签页会暂存对话。</p>
      <button type="submit" className="button primary" disabled={pending !== null}>
        {pending === 'submit' ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <Send size={17} aria-hidden="true" />}
        {pending === 'submit' ? '分析中…' : expired ? '同意并重新分析' : analysisId ? '同意并追问' : '同意并分析'}
      </button>
    </div>
    {pending === 'submit' && <p className="sr-only">正在分析，请稍候。</p>}
    <ReadPermissionPrompts />
  </form>;

  return <>
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand"><span className="brand-icon"><FileSearch size={21} aria-hidden="true" /></span><span>ToScan</span></div>
        <div className="topbar-actions">
          {mockControls}
          <a className="top-link project-link" href="https://github.com/Bocchi7/ToScan" target="_blank" rel="noopener noreferrer" title="在新标签页打开项目主页">
            <span>项目主页</span><ArrowUpRight size={15} aria-hidden="true" />
          </a>
          {feedback && <a className="top-link feedback-link" href={feedback.href} target="_blank" rel="noopener noreferrer" title="在新标签页打开问题反馈"><span>问题反馈</span><ArrowUpRight size={15} aria-hidden="true" /></a>}
          {api.getSettings && api.updateSettings && <button className="top-link settings-link" type="button"
            onClick={() => setSettingsOpen(true)} title="修改模型设置" aria-haspopup="dialog">
            <Settings size={16} aria-hidden="true" /><span>设置</span>
          </button>}
          {analysisId && <button className="top-link clear-button" type="button" onClick={clear} disabled={pending !== null} title="清除对话">
            <Trash2 size={16} aria-hidden="true" /><span>{pending === 'clear' ? '清除中…' : '清除对话'}</span>
          </button>}
        </div>
      </div>
    </header>
    {settingsOpen && api.getSettings && api.updateSettings &&
      <SettingsPanel api={{ getSettings: api.getSettings, updateSettings: api.updateSettings }} onClose={() => setSettingsOpen(false)} />}
    {storageFailed && <p className="storage-warning" role="status">此标签页无法保存草稿或恢复对话。</p>}
    {!analysisId ? <main className="start">{form}</main> : <main className="workspace" data-panel={mobilePanel}>
      <h1 className="sr-only">协议分析</h1>
      <nav className="mobile-panels" aria-label="结果视图">
        <button type="button" aria-pressed={mobilePanel === 'chat'} aria-controls="conversation" onClick={() => setMobilePanel('chat')}><MessageSquare size={16} aria-hidden="true" />问答</button>
        <button type="button" aria-pressed={mobilePanel === 'evidence'} aria-controls="evidence" onClick={() => setMobilePanel('evidence')}><BookOpen size={16} aria-hidden="true" />原文</button>
        <button type="button" disabled={pending !== null} aria-controls="question" onClick={() => {
          setMobilePanel('chat');
          requestAnimationFrame(() => document.getElementById('question')?.focus());
        }}><MessageSquare size={16} aria-hidden="true" />{expired ? '重新提问' : '写追问'}</button>
      </nav>
      <div className="conversation" id="conversation">
        {workspace.turns.map((turn, index) => <AnswerView key={index} index={index} turn={turn}
          onCitation={(citation: Citation) => showEvidence(selectCitation(index, citation))}
          onSource={(source) => chooseSource(index, source)} />)}
        {form}
      </div>
      <EvidencePane api={api} analysisId={analysisId} selection={evidence} sources={sources}
        onSource={(source) => chooseSource(evidenceTurn, source)} />
    </main>}
  </>;
}
