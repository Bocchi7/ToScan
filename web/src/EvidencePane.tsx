import { BookOpen, FileText, RotateCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DocumentSnapshot, Source } from '../../src/contracts.ts';
import type { AnalysisApi } from './api.ts';
import { ExternalSource } from './AnswerView.tsx';
import type { EvidenceSelection } from './workspace.ts';

type ReadState = { key: string; document: DocumentSnapshot | null };

function highlight(text: string, quote?: string) {
  const start = quote ? text.indexOf(quote) : -1;
  if (start < 0 || !quote) return text;
  const end = start + quote.length;
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

export function EvidencePane({ api, analysisId, selection, sources, onSource }: {
  api: AnalysisApi;
  analysisId?: string;
  selection: EvidenceSelection | null;
  sources: Source[];
  onSource: (source: Source) => void;
}) {
  const [read, setRead] = useState<ReadState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const paragraph = useRef<HTMLDivElement>(null);
  const documentId = selection?.documentId;
  const key = JSON.stringify([analysisId, documentId, attempt]);
  const current = read?.key === key ? read : null;
  const snapshot = current?.document;
  const source = sources.find(({ id }) => id === documentId);
  const citation = selection?.citation;

  useEffect(() => {
    if (!analysisId || !documentId) return;
    const controller = new AbortController();
    api.document(analysisId, documentId, controller.signal).then(
      (document) => { if (!controller.signal.aborted) setRead({ key, document }); },
      () => { if (!controller.signal.aborted) setRead({ key, document: null }); },
    );
    return () => controller.abort();
  }, [api, analysisId, documentId, key]);

  useLayoutEffect(() => {
    if (!snapshot || !scroll.current) return;
    const container = scroll.current;
    const target = paragraph.current;
    container.scrollTop = target
      ? target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12
      : 0;
  }, [snapshot, selection]);

  const target = snapshot?.paragraphs.find(({ id }) => id === citation?.paragraphId);

  return <aside className="evidence" id="evidence" aria-labelledby="evidence-title">
    <header className="evidence-header">
      <h2 id="evidence-title" tabIndex={-1}><BookOpen size={19} aria-hidden="true" />协议原文</h2>
      {source && <ExternalSource url={source.url}>打开原网页</ExternalSource>}
    </header>
    {sources.length > 0 && <div className="document-select">
      <label htmlFor="document">引用文档</label>
      <select id="document" value={documentId ?? ''} onChange={(event) => {
        const selected = sources.find(({ id }) => id === event.target.value);
        if (selected) onSource(selected);
      }}>
        {!documentId && <option value="">选择文档</option>}
        {sources.map((item) => <option value={item.id} key={item.id}>{item.title || item.url}</option>)}
      </select>
    </div>}
    <div className="evidence-scroll" ref={scroll} tabIndex={0} aria-label="原文内容">
      {!selection && <div className="evidence-empty"><FileText size={28} aria-hidden="true" /><p>本轮没有可回查的原文。</p></div>}
      {selection && !current && <p className="muted" role="status">正在读取原文…</p>}
      {current && !snapshot && <div role="status" className="evidence-status">
        <p>暂时无法读取原文快照。</p>
        <button className="button secondary" type="button" onClick={() => setAttempt(attempt + 1)}>
          <RotateCw size={15} aria-hidden="true" />重试
        </button>
      </div>}
      {snapshot && <>
        <h3>{snapshot.title || source?.title || '协议正文'}</h3>
        {snapshot.readBy === 'browser' && <p>扩展读取的完整正文。长协议按提问选取原段落供模型分析。</p>}
        {citation && (!target || !target.text.includes(citation.quote)) && <p className="notice" role="status">未能在这份快照中定位引用。</p>}
        {!snapshot.paragraphs.length && <p className="muted">该快照没有可显示的段落。</p>}
        {snapshot.paragraphs.map((item, i) => {
          const selected = item.id === citation?.paragraphId;
          const showSection = item.section && item.section !== snapshot.paragraphs[i - 1]?.section;
          return <div className={selected ? 'paragraph selected' : 'paragraph'} key={item.id} ref={selected ? paragraph : undefined}>
            {showSection && <h4>{item.section}</h4>}
            <p>{highlight(item.text, selected ? citation?.quote : undefined)}</p>
          </div>;
        })}
      </>}
    </div>
  </aside>;
}
