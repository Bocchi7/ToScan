import { CircleAlert, ExternalLink, FileText, Link2 } from 'lucide-react';
import type { Citation, Gap, Section, Source } from '../../src/contracts.ts';
import { parseWebUrl } from '../../src/link-import.ts';
import type { Turn } from './workspace.ts';

const sections: Array<[Section, string]> = [
  ['conditions', '适用条件'], ['platformRights', '平台权利'],
  ['impact', '对你的影响'], ['choices', '可选行动'],
];

const readLabels = { backend: '后端已读取', browser: '扩展已补读', failed: '未取得正文',
  notAuthorized: '后端未读到 · 未授权扩展补读', captureFailed: '扩展补读未取得可用正文' };

const gapText = {
  BLOCKED_URL: '这个地址无法读取',
  LOGIN_REQUIRED: '读取该协议需要登录',
  ACCESS_DENIED: '网站拒绝读取此链接',
  DOCUMENT_NOT_FOUND: '网站已返回 404 或 410，原链接没有可读取的页面',
  POLICY_REDIRECTED: '协议链接跳转到了网站首页，未能确认对应条款',
  POLICY_INDEX: '这是协议目录。请打开它，选择适用的地区和语言，再提交具体协议链接。',
  FETCH_FAILED: '未能读取该协议',
  TEXT_UNAVAILABLE: '未找到可用的协议正文',
  MISSING_CLAUSE: '缺少相关条款',
  AMBIGUOUS_CLAUSE: '条款含义待确认',
  CONFLICTING_SOURCES: '材料之间存在冲突',
  BUDGET_EXHAUSTED: '已达到本次补查上限',
  CITATION_INVALID: '部分引文未通过核对',
} satisfies Record<Gap['code'], string>;

export function ExternalSource({ url, children }: { url: string; children?: React.ReactNode }) {
  const parsed = parseWebUrl(url);
  return parsed
    ? <a href={parsed.href} target="_blank" rel="noopener noreferrer">{children ?? url}<ExternalLink size={13} aria-hidden="true" /></a>
    : <span>{children ?? url}</span>;
}

export function AnswerView({ turn, index, onCitation, onSource }: {
  turn: Turn;
  index: number;
  onCitation: (citation: Citation) => void;
  onSource: (source: Source) => void;
}) {
  const { input, answer } = turn;
  const citations = new Map(answer.citations.map((citation, index) => [citation.id, { citation, index }]));
  const sources = new Map(answer.sources.map((source) => [source.id, source]));
  const direct = answer.findings.find(finding => /^简答[：:]/u.test(finding.text));
  const lead = direct ?? answer.findings.find(finding => finding.section === 'impact') ?? answer.findings[0];
  function findingContent(finding: typeof answer.findings[number]) {
    return <>{finding.text.replace(/^简答[：:]\s*/u, '')}{finding.citationIds.map(id => {
      const evidence = citations.get(id);
      if (!evidence) return null;
      const { citation, index } = evidence;
      const source = sources.get(citation.documentId);
      return <button className="citation" type="button" key={id} onClick={() => onCitation(citation)}
        aria-label={'查看引文 ' + (index + 1) + (source ? '：' + source.title : '')}>{index + 1}</button>;
    })}</>;
  }

  return <article className="turn" id={'turn-' + index}>
    <header className="turn-question">
      <p className="label">你的问题</p>
      <h2>{input.question}</h2>
      {input.rows.length > 0 && <details className="submitted">
        <summary>本轮提交的链接 · {input.rows.length}</summary>
        <ul>{input.rows.map(url => {
          const result = answer.documentReads?.find(item => item.url === parseWebUrl(url)?.href);
          return <li key={url}>{result && <span>{readLabels[result.status]} · </span>}<ExternalSource url={url} /></li>;
        })}</ul>
      </details>}
    </header>
    <div className="answer">
      <h3 className="major-label"><FileText size={17} aria-hidden="true" />{lead && !direct ? '协议要点' : '简答'}</h3>
      {lead && <p className="answer-lead">{findingContent(lead)}</p>}
      {!answer.findings.length && <p className="muted">当前材料不足以给出结论。</p>}
      {answer.findings.length > 1 && <details className="answer-details"><summary>查看详细分析</summary>{sections.map(([section, label]) => {
        const findings = answer.findings.filter((finding) => finding !== lead && finding.section === section);
        return findings.length > 0 && <section className="finding-group" key={section}>
          <h4>{label}</h4>
          <ul>{findings.map((finding, i) => <li key={i}>{findingContent(finding)}</li>)}</ul>
        </section>;
      })}</details>}
      {answer.gaps.length > 0 && <section className="gaps">
        <h4><CircleAlert size={16} aria-hidden="true" />待确认事项</h4>
        <ul>{answer.gaps.map((gap, index) => <li key={index}>
          <span>{gapText[gap.code]}</span>
          {'url' in gap && <ExternalSource url={gap.url} />}
          {'detail' in gap && <p>{gap.detail}</p>}
        </li>)}</ul>
      </section>}
      {answer.sources.length > 0 && <section className="turn-sources">
        <h4>引用来源</h4>
        <ul>{answer.sources.map((source) => <li key={source.id}>
          <button type="button" onClick={() => onSource(source)}><Link2 size={14} aria-hidden="true" />{source.title || source.url}</button>
        </li>)}</ul>
      </section>}
    </div>
  </article>;
}
