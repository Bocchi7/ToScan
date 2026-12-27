import { trace, safeUrl } from '../diagnostics.ts';
import { createHash } from 'node:crypto';
import { evidenceReview } from './evidence-review.ts';
import { modelInput } from './model-input.ts';
import { redactContent } from './privacy.ts';
import { TransferLog } from '../model-transfer.ts';
import { AnalysisContinuation } from '../analysis/errors.ts';
import type { Analyze, AnalysisInput, Candidate, DraftAnswer, Material, ReadResult, RelatedResult } from '../analysis/contracts.ts';
import type { AnswerResponse, BrowserReadOptions, Gap } from '../contracts.ts';
import type { PageReader } from './page-reader.ts';
import { hasBody } from './document-body.ts';
import { ReadError } from './public-web.ts';
import config from '../../config/default.json' with { type: 'json' };

type SavedMaterial = Material & { snapshot: { readAt: string; sha256: string } };

const missingAddress = /\[\s*e-?mail\s+protected\s*\]/iu;
const contactNote = '【此处邮箱地址未显示，无法确认】';

// Only annotate the analyzer's copy. Other clauses in the same paragraph
// remain quotable, and the original snapshot retains the exact page text.
function markMissingContacts({ document }: Material, gaps: Gap[]) {
  const affected = document.paragraphs.filter(p => missingAddress.test(p.text) || missingAddress.test(p.section ?? ''));
  if (!affected.length) return false;
  const pattern = new RegExp(missingAddress, 'giu');
  for (const p of affected) {
    p.text = p.text.replace(pattern, contactNote);
    if (p.section) p.section = p.section.replace(pattern, contactNote);
  }
  const location = affected.slice(0, 3).map(p => p.id).join('、') + (affected.length > 3 ? ' 等' : '');
  gaps.push({ code: 'MISSING_CLAUSE',
    detail: '材料 ' + document.id + '（' + location + '）中有邮箱地址未显示，无法确认完整联系方式，请打开原文核对。' });
  return true;
}

function claimsAddress(text: string) {
  return missingAddress.test(text) || text.includes(contactNote) || text.includes('【邮箱】') ||
    !!redactContent(text).counts.email;
}

export interface Conversation {
  id: string;
  history: AnalysisInput['history'];
  materials: Map<string, SavedMaterial>;
  byUrl: Map<string, SavedMaterial>;
  current?: { ids: Set<string>; urls: string[]; historyStart: number };
  pending?: AbortController;
}

function verifyAnswer(id: string, draft: DraftAnswer, materials: Map<string, Material>, gaps: Gap[],
  review: ReturnType<typeof evidenceReview>): AnswerResponse {
  const answer: AnswerResponse = { analysisId: id, findings: [], sources: [], citations: [], gaps: [] };
  const usedDocuments = new Set<string>();
  const citationIds = new Map<string, string>();
  for (const finding of draft.findings) {
    if (!review.accept(finding, gaps)) continue;
    const ids = finding.citations.map(ref => {
      const key = JSON.stringify([ref.documentId, ref.paragraphId, ref.quote]);
      const known = citationIds.get(key);
      if (known) return known;
      const id = 'q' + (citationIds.size + 1);
      citationIds.set(key, id);
      answer.citations.push({ ...ref, id });
      usedDocuments.add(ref.documentId);
      return id;
    });
    answer.findings.push({ section: finding.section, text: finding.text, citationIds: [...new Set(ids)] });
  }
  for (const id of usedDocuments) {
    const { title, url } = materials.get(id)!.document;
    answer.sources.push({ id, title, url });
  }
  answer.gaps = [...new Map([...gaps, ...draft.gaps].map(gap => [JSON.stringify(gap), gap])).values()];
  return answer;
}

type PageOutcome = { page: Awaited<ReturnType<PageReader>>; readAt: string } | { error: unknown };
export type SeedReads = Map<string, PageOutcome>;

export class BrowserReadNeeded extends AnalysisContinuation {
  readonly urls: string[];
  readonly targets: Record<string,string>;
  readonly proposals: Record<string,string>;
  readonly seedReads: SeedReads;
  constructor(urls: string[], targets: Record<string,string>, proposals: Record<string,string>, seedReads: SeedReads) {
    super('Browser read requested');
    this.urls = urls;
    this.targets = targets;
    this.proposals = proposals;
    this.seedReads = seedReads;
  }
}

// Match named disclosures only, with at most two distinct lookups before analysis.
function disclosureLinks(question: string, links: Candidate[]) {
  const matches = new Map<string, Candidate>();
  function select(pattern: RegExp) {
    const link = links.find(l => pattern.test(l.label));
    if (link && matches.size < 2) matches.set(link.url, link);
    return !!link;
  }
  if (/权限|相机|摄像头|麦克风|app permissions?/iu.test(question))
    select(/权限(?:申请与使用|使用|申请)?(?:情况)?(?:说明|清单|列表)|app permissions? list/iu);
  if (/未成年|儿童|未满\d+岁|children['’]s privacy/iu.test(question))
    select(/(?:未成年|儿童).{0,20}(?:隐私|个人信息保护)|children['’]s privacy/iu);
  const software = /第三方(?:软件|应用|程序)|sdks?|软件开发包/iu.test(question);
  const sharing = /共享|泄[露漏]|分享给|提供给|第三方|share[ds]? (?:with|my)|data recipients/iu.test(question);
  const sdk = /(?:SDK|软件开发包).{0,12}(?:详情|目录|清单|列表|使用说明|收集使用信息说明)|list of (?:third.party )?sdks/iu;
  const recipients = /(?:共享|对外提供|接收方).{0,20}(?:清单|列表|情况说明)|(?:数据合作方?|第三方合作).{0,8}(?:说明|清单|列表)|list of (?:data )?recipients/iu;
  if (software) {
    select(sdk);
    select(recipients);
  } else if (sharing && !select(recipients)) select(sdk);
  if (!software && !sharing && /收集.{0,12}(?:信息|数据)|(?:信息|数据).{0,8}收集/iu.test(question))
    select(/个人信息收集(?:与使用)?清单/u);
  return [...matches.values()];
}

export async function analyzeTurn(record: Conversation, question: string, urls: string[],
  signal: AbortSignal, analyze: Analyze, read: PageReader, limits: typeof config.limits, browser: BrowserReadOptions = {},
  resumed?: SeedReads, log = new TransferLog(), redactions: Record<string, number> = {}) {
  const requested: string[] = [];
  const targets: Record<string,string> = {};
  const proposals: Record<string,string> = {};
  const materials = new Map(record.materials);
  const byUrl = new Map(record.byUrl);
  const candidates = new Map<string, string>();
  const reads = new Map<string, ReadResult>();
  const gaps: Gap[] = [];
  const outcomes = new Map<string, ReadResult | undefined>();
  const selected = new Set(urls);
  // The selected batch and follow-up documents share a hard ceiling. Keep
  // small submissions from turning the larger batch allowance into a crawl.
  const turnBudget = Math.min(limits.maxNewUrlsPerTurn, urls.filter(url => !byUrl.has(url)).length + limits.maxRelatedUrlsPerTurn);
  let newUrls = 0;
  let rounds = 0;
  let renderAttempts = 0;
  let relatedRenderAttempts = 0;
  const seedReads: SeedReads = new Map();
  const related = new Set<string>();
  for (const parent of browser.browserDocuments ?? []) {
    if (!urls.includes(parent.url) || new URL(parent.url).origin !== new URL(parent.finalUrl).origin) continue;
    for (const link of parent.links ?? []) {
      if (new URL(link.url).origin === new URL(parent.url).origin && !urls.includes(link.url)) related.add(link.url);
    }
  }
  async function readUrl(url: string): Promise<PageOutcome> {
    const started = performance.now();
    trace('material.start', { url: safeUrl(url), source: urls.includes(url) ? 'selected' : 'related' });
    try {
      const browserAvailable = (browser.relatedRead && related.has(url)) || urls.includes(url) && (browser.browserReadUrls?.includes(url) ||
        browser.browserDocuments?.some(doc => doc.url === url));
      const claimRender = urls.includes(url)
        ? () => renderAttempts++ < limits.maxRenderAttempts
        : () => relatedRenderAttempts++ < Math.min(limits.maxRenderAttempts, limits.maxLookupRounds);
      const page = await read(url, signal, claimRender, !!browserAvailable);
      trace('material.end', { url: safeUrl(url), durationMs: Math.round(performance.now() - started),
        paragraphCount: page.paragraphs.length, textChars: page.paragraphs.reduce((sum, p) => sum + p.text.length, 0) });
      return { page, readAt: new Date().toISOString() };
    } catch (error) {
      trace('material.error', { url: safeUrl(url), durationMs: Math.round(performance.now() - started),
        code: signal.aborted ? 'CANCELLED_BY_HOST' : error instanceof ReadError ? error.code : 'FETCH_FAILED',
        browserFallbackEligible: error instanceof ReadError && !!error.browserSource });
      return { error };
    }
  }
  function register(material: Material) {
    for (const entry of material.candidates) candidates.set(entry.id, entry.url);
  }
  for (const material of materials.values()) register(material);
  async function load(url: string, allowNew = true) {
    const result = await resolve(url, allowNew);
    outcomes.set(url, result);
    return result;
  }
  async function resolve(url: string, allowNew: boolean): Promise<ReadResult | undefined> {
    signal.throwIfAborted();
    const cached = byUrl.get(url);
    if (cached) return { ok: true, material: cached };
    const previous = reads.get(url);
    if (previous) return previous;
    if (!allowNew || newUrls >= turnBudget) {
      gaps.push({ code: 'BUDGET_EXHAUSTED' });
      return undefined;
    }
    newUrls++;
    let result: ReadResult;
    try {
      let page;
      let readAt: string;
      let fromBrowser = false;
      try {
        const outcome = seedReads.get(url) ?? await readUrl(url);
        if ('error' in outcome) throw outcome.error;
        page = outcome.page;
        readAt = outcome.readAt;
      } catch (error) {
        signal.throwIfAborted();
        const linked = !!browser.relatedRead && related.has(url);
        if ((!urls.includes(url) && !linked) || !(error instanceof ReadError) || error.browserSource !== url ||
            (!url.startsWith('https://') && !error.browserTarget?.startsWith('https://'))) throw error;
        if (linked && (!['TEXT_UNAVAILABLE', 'FETCH_FAILED'].includes(error.code) || error.proposedSource ||
            (error.browserTarget && error.browserTarget !== url))) throw error;
        if (linked && browser.relatedRead === 'available') {
          requested.push(url);
          seedReads.set(url, { error });
        }
        if (browser.browserReadUrls?.includes(url)) requested.push(url);
        if (error.proposedSource) {
          proposals[url] = error.proposedSource;
          throw error;
        }
        const capture = browser.browserDocuments?.find(d => d.url === url);
        if (error.browserTarget) targets[url] = error.browserTarget;
        if (!capture || (error.browserTarget ? capture.finalUrl !== error.browserTarget || (error.browserTarget !== url && !capture.authorizedRedirect) :
          new URL(capture.finalUrl).origin !== new URL(url).origin)) throw error;
        const lines = capture.text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        page = { url: capture.finalUrl, title: capture.title, links: capture.links ?? [],
          paragraphs: lines.map((text, i) => ({ id: 'p' + (i + 1), section: null, text })) };
        if (!hasBody(page)) throw error;
        readAt = new Date().toISOString();
        fromBrowser = true;
        trace('material.browser', { url: safeUrl(url), paragraphCount: page.paragraphs.length, textChars: capture.text.length });
      }
      signal.throwIfAborted();
      const material = (!fromBrowser ? byUrl.get(page.url) : undefined) ?? {
        snapshot: { readAt, sha256: createHash('sha256').update(JSON.stringify(page.paragraphs)).digest('hex') },
        document: { id: 'd' + (materials.size + 1), url: page.url, title: page.title, paragraphs: page.paragraphs, ...(fromBrowser && { readBy: 'browser' as const }) },
        candidates: page.links.filter(link => link.url.length <= limits.maxUrlLength)
          .map((link, index) => ({ ...link, id: 'c' + (candidates.size + index + 1) })),
      };
      byUrl.set(url, material);
      // A browser-observed redirect is provenance for this capture. Never let it
      // authorize a different submitted URL or replace its independent read.
      if (!fromBrowser) byUrl.set(page.url, material);
      materials.set(material.document.id, material);
      register(material);
      result = { ok: true, material };
    } catch (error) {
      signal.throwIfAborted();
      const code = error instanceof ReadError ? error.code : 'FETCH_FAILED';
      gaps.push({ code, url });
      result = { ok: false, code, url };
    }
    reads.set(url, result);
    return result;
  }
  const seedResults: ReadResult[] = [];
  const documentReads: NonNullable<AnswerResponse['documentReads']> = [];
  // Fetch the bounded set of selected URLs concurrently. Register documents
  // below in submission order so citation IDs do not depend on network timing.
  const fresh = urls.filter(url => !byUrl.has(url)).slice(0, turnBudget);
  let next = 0;
  async function readSelected() {
    while (next < fresh.length) {
      signal.throwIfAborted();
      const url = fresh[next++];
      seedReads.set(url, resumed?.get(url) ?? await readUrl(url));
    }
  }
  await Promise.all(Array.from({length: Math.min(3, fresh.length)}, readSelected));
  // Retry isolated transport failures after the other selected pages finish.
  // A continuation already has its outcomes, including any authorized browser fallback.
  if (!resumed && fresh.length > 1 && [...seedReads.values()].some(result => 'page' in result)) {
    for (const url of fresh) {
      const outcome = seedReads.get(url);
      if (outcome && 'error' in outcome && outcome.error instanceof ReadError &&
          outcome.error.code === 'FETCH_FAILED' && !outcome.error.browserSource && !signal.aborted) {
        seedReads.set(url, await readUrl(url));
      }
    }
  }
  for (const url of urls) {
    const result = await load(url);
    if (result) seedResults.push(result);
    if (result?.ok && !result.material.document.readBy &&
        new URL(url).protocol === 'https:' && new URL(result.material.document.url).origin === new URL(url).origin) {
      for (const candidate of result.material.candidates) {
        if (!urls.includes(candidate.url) && new URL(candidate.url).origin === new URL(url).origin)
          related.add(candidate.url);
      }
    }
    documentReads.push({url, status: result?.ok ? result.material.document.readBy ?? 'backend' : 'failed'});
  }
  if (requested.length) throw new BrowserReadNeeded(requested, targets, proposals, seedReads);
  // Snapshots remain available for the user's original citations. A new
  // selection does not implicitly authorize old documents as new evidence.
  const prior = record.current;
  const sameSelection = !!prior && urls.length === prior.urls.length && urls.every(url => prior.urls.includes(url));
  const isolated = browser.evidenceScope === 'selected' || /只看|仅看|只依据|仅依据|不要对比|不要比较|only (?:use|consider)/iu.test(question);
  const compare = !isolated && (browser.evidenceScope === 'compare' ||
    /(?:之前|前一|上次|上一|此前|前面|刚才).{0,18}(?:对比|比较|相比|区别|不同|差异)|(?:对比|比较|相比).{0,18}(?:之前|前一|上次|上一|此前|前面|刚才)|compare.{0,30}(?:previous|earlier|prior)/iu.test(question));
  const selectedOk = seedResults.some(r => r.ok);
  const continuing = !urls.length || (sameSelection && !isolated);
  const usePrior = !!prior && (!urls.length || (selectedOk && (continuing || compare)));
  const historyStart = usePrior ? prior.historyStart : record.history.length;
  const active = usePrior ? [...record.materials.values()].filter(m => prior.ids.has(m.document.id)) : [];
  const input: AnalysisInput = { question, history: record.history.slice(historyStart), knownMaterials: active, seedResults };
  if (!urls.length && !active.length)
    gaps.push({ code: 'MISSING_CLAUSE', detail: '当前没有已读协议。请重新提交需要分析的链接。' });
  if (browser.relatedRead === 'complete' && resumed) {
    for (const doc of browser.browserDocuments ?? []) {
      if (!related.has(doc.url) || !resumed.has(doc.url) || ![...candidates.values()].includes(doc.url)) continue;
      seedReads.set(doc.url, resumed.get(doc.url)!);
      const result = await load(doc.url);
      if (result?.ok) input.knownMaterials.push(result.material);
    }
  }
  let disclosure: Material | undefined;
  if (limits.maxLookupRounds > 0) {
    // A follow-up with no new URL can still ask about a previous document.
    const parents = urls.length ? seedResults.flatMap(r => r.ok ? [r.material] : []) : input.knownMaterials;
    const attachments = disclosureLinks(question, parents.flatMap(m => m.candidates)
      .filter(link => !urls.includes(link.url)));
    for (const attachment of attachments) {
      // A speculative second attachment can be skipped without claiming
      // that an explicit request from the user or model was denied.
      if (newUrls >= turnBudget && !byUrl.has(attachment.url) && !reads.has(attachment.url)) {
        outcomes.set(attachment.url, undefined);
        continue;
      }
      const result = await load(attachment.url);
      if (result?.ok) {
        disclosure ??= result.material;
        if (!input.knownMaterials.includes(result.material)) input.knownMaterials.push(result.material);
      }
    }
    if (requested.length) throw new BrowserReadNeeded(requested, targets, proposals, seedReads);
  }
  input.relatedFailures = [...outcomes].flatMap(([url, r]) => !selected.has(url) && r && !r.ok ? [r] : []);
  const view = modelInput(input);
  let incompleteContact = false;
  for (const material of view.projected.values()) {
    if (markMissingContacts(material, gaps)) incompleteContact = true;
  }
  const draft = view.projected.size ? await log.run(() => analyze(view.input, {
    signal, resolveById: true,
    async readRelated(ids) {
      const allowNew = ++rounds <= limits.maxLookupRounds;
      const results: RelatedResult[] = [];
      for (const candidateId of ids) {
        const url = view.exposed.has(candidateId) ? candidates.get(candidateId) : undefined;
        if (!url) { results.push({ candidateId, code: 'UNKNOWN_CANDIDATE' }); continue; }
        const result = await load(url, allowNew);
        const projected = result && view.result(result);
        if (projected?.ok && markMissingContacts(projected.material, gaps)) incompleteContact = true;
        results.push(projected ? { candidateId, result: projected } : { candidateId, code: 'BUDGET_EXHAUSTED' });
      }
      if (requested.length) throw new BrowserReadNeeded(requested, targets, proposals, seedReads);
      return results;
    },
  })) : { findings: [], gaps: [] };
  signal.throwIfAborted();
  // Keep a matching source passage available even when the generated summary
  // cites only the parent policy. An excerpt does not establish a broader use.
  if (disclosure && !draft.findings.some(f => f.citations.some(ref => ref.documentId === disclosure!.document.id))) {
    const terms = question.match(/偏好|浏览记录|搜索记录|位置信息|手机号|通讯录|设备标识|preferences|browsing history|search history/gi) ?? [];
    const passage = disclosure.document.paragraphs.find(p => p.text.length >= 12 && p.text.length <= 360 &&
      terms.some(term => p.text.toLowerCase().includes(term.toLowerCase())));
    if (passage && view.projected.get(disclosure.document.id)?.document.paragraphs
          .some(p => p.id === passage.id && p.text === passage.text) &&
        log.includesQuote(disclosure.document.id, passage.id, passage.text, passage.text)) draft.findings.push({ section: 'conditions', text: '关联清单原文：“' + passage.text + '”',
      citations: [{documentId: disclosure.document.id, paragraphId: passage.id, quote: passage.text}] });
  }
  const review = evidenceReview(materials, view.projected, log, question);
  // Real email addresses were already masked before analysis. A generated
  // address cannot be recovered from the placeholder or a nearby clause.
  const grounded = incompleteContact ? {
    findings: draft.findings.filter(f => {
      if (!claimsAddress(f.text)) return true;
      review.rejected.unsupportedClaim++;
      return false;
    }),
    gaps: draft.gaps.filter(g => !claimsAddress(g.detail)),
  } : draft;
  const answer = verifyAnswer(record.id, grounded, materials, gaps, review);
  answer.documentReads = documentReads;
  const scope = new Map<string, 'selected' | 'related'>();
  function coverage(isSelected: boolean) {
    const result = { requested: 0, read: 0, reused: 0, failed: 0, skipped: 0 };
    for (const [url, outcome] of outcomes) {
      if (selected.has(url) !== isSelected) continue;
      result.requested++;
      if (!outcome) result.skipped++;
      else if (!outcome.ok) result.failed++;
      else {
        result.read++;
        const id = outcome.material.document.id;
        if (record.materials.has(id)) result.reused++;
        if (!scope.has(id)) scope.set(id, isSelected ? 'selected' : 'related');
      }
    }
    return result;
  }
  answer.receipt = {
    scope: 'request', redactions, selected: coverage(true), related: coverage(false),
    ...view.stats, historyOmitted: historyStart + view.stats.historyOmitted, transfers: log.calls,
    rejectedFindings: review.rejected,
    evidenceScope: !urls.length ? 'continue' : usePrior && compare ? 'compare' : 'selected',
    documents: [...materials.values()].map(({ document: d, snapshot }) => ({
      documentId: d.id, source: d.readBy ?? 'backend', scope: scope.get(d.id) ?? 'previous',
      ...snapshot, inScope: view.projected.has(d.id),
      paragraphs: d.paragraphs.length, inputParagraphs: log.count(d.id),
      citedParagraphs: new Set(answer.citations.filter(c => c.documentId === d.id).map(c => c.paragraphId)).size,
    })),
  };
  const current = { historyStart, ids: new Set(view.projected.keys()),
    urls: urls.length ? (usePrior && compare ? [...new Set([...prior.urls, ...urls])] : urls) : prior?.urls ?? [] };
  return { answer, materials, byUrl, current };
}
