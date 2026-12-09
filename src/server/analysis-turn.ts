import { trace, safeUrl } from '../diagnostics.ts';
import { AnalysisContinuation } from '../analysis/errors.ts';
import type { Analyze, AnalysisInput, DraftAnswer, Material, ReadResult, RelatedResult } from '../analysis/contracts.ts';
import type { AnswerResponse, BrowserReadOptions, CitationRef, Gap } from '../contracts.ts';
import type { PageReader } from './page-reader.ts';
import { ReadError } from './public-web.ts';
import config from '../../config/default.json' with { type: 'json' };

export interface Conversation {
  id: string;
  history: AnalysisInput['history'];
  materials: Map<string, Material>;
  byUrl: Map<string, Material>;
  pending?: AbortController;
}

function verifyAnswer(id: string, draft: DraftAnswer, materials: Map<string, Material>, gaps: Gap[]): AnswerResponse {
  const answer: AnswerResponse = { analysisId: id, findings: [], sources: [], citations: [], gaps: [] };
  const usedDocuments = new Set<string>();
  const citationIds = new Map<string, string>();
  function valid(ref: CitationRef) {
    return ref.quote.trim() && materials.get(ref.documentId)?.document.paragraphs
      .some(p => p.id === ref.paragraphId && p.text.includes(ref.quote));
  }
  for (const finding of draft.findings) {
    if (!finding.citations.length || !finding.citations.every(valid)) {
      gaps.push({ code: 'CITATION_INVALID' });
      continue;
    }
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

type PageOutcome = { page: Awaited<ReturnType<PageReader>> } | { error: unknown };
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

export async function analyzeTurn(record: Conversation, question: string, urls: string[],
  signal: AbortSignal, analyze: Analyze, read: PageReader, limits: typeof config.limits, browser: BrowserReadOptions = {},
  resumed?: SeedReads) {
  const requested: string[] = [];
  const targets: Record<string,string> = {};
  const proposals: Record<string,string> = {};
  const materials = new Map(record.materials);
  const byUrl = new Map(record.byUrl);
  const candidates = new Map<string, string>();
  const reads = new Map<string, ReadResult>();
  const gaps: Gap[] = [];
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
      return { page };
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
  async function load(url: string, allowNew = true): Promise<ReadResult | undefined> {
    signal.throwIfAborted();
    const cached = byUrl.get(url);
    if (cached) return { ok: true, material: cached };
    const previous = reads.get(url);
    if (previous) return previous;
    if (!allowNew || newUrls >= limits.maxNewUrlsPerTurn) {
      gaps.push({ code: 'BUDGET_EXHAUSTED' });
      return undefined;
    }
    newUrls++;
    let result: ReadResult;
    try {
      let page;
      let fromBrowser = false;
      try {
        const outcome = seedReads.get(url) ?? await readUrl(url);
        if ('error' in outcome) throw outcome.error;
        page = outcome.page;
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
        fromBrowser = true;
        trace('material.browser', { url: safeUrl(url), paragraphCount: page.paragraphs.length, textChars: capture.text.length });
      }
      signal.throwIfAborted();
      const material = (!fromBrowser ? byUrl.get(page.url) : undefined) ?? {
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
  const fresh = urls.filter(url => !byUrl.has(url)).slice(0, limits.maxNewUrlsPerTurn);
  await Promise.all(fresh.map(async url => {
    seedReads.set(url, resumed?.get(url) ?? await readUrl(url));
  }));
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
  const input = { question, history: record.history, knownMaterials: [...record.materials.values()], seedResults };
  if (browser.relatedRead === 'complete' && resumed) {
    for (const doc of browser.browserDocuments ?? []) {
      if (!related.has(doc.url) || !resumed.has(doc.url) || ![...candidates.values()].includes(doc.url)) continue;
      seedReads.set(doc.url, resumed.get(doc.url)!);
      const result = await load(doc.url);
      if (result?.ok) input.knownMaterials.push(result.material);
    }
  }
  let disclosure: Material | undefined;
  // A named disclosure appendix directly answers where information is sent.
  // Read one explicit document link before spending lookup slots on general policies.
  if (/共享|泄[露漏]|分享给|提供给|share[ds]? (?:with|my)|data recipients/i.test(question)) {
    const attachment = seedResults.flatMap(result => result.ok ? result.material.candidates : [])
      .find(link => /(?:共享|对外提供|接收方).{0,20}(?:清单|列表)|(?:list of (?:data )?recipients)/i.test(link.label)
        && !urls.includes(link.url));
    if (attachment) {
      disclosure = byUrl.get(attachment.url);
      if (!disclosure) {
        const result = await load(attachment.url);
        if (result?.ok) {
          disclosure = result.material;
          input.knownMaterials.push(disclosure);
        }
      }
      if (requested.length) throw new BrowserReadNeeded(requested, targets, proposals, seedReads);
    }
  }
  const draft = materials.size ? await analyze(input, {
    signal,
    async readRelated(ids) {
      const allowNew = ++rounds <= limits.maxLookupRounds;
      const results: RelatedResult[] = [];
      for (const candidateId of ids) {
        const url = candidates.get(candidateId);
        if (!url) { results.push({ candidateId, code: 'UNKNOWN_CANDIDATE' }); continue; }
        const result = await load(url, allowNew);
        results.push(result ? { candidateId, result } : { candidateId, code: 'BUDGET_EXHAUSTED' });
      }
      if (requested.length) throw new BrowserReadNeeded(requested, targets, proposals, seedReads);
      return results;
    },
  }) : { findings: [], gaps: [] };
  signal.throwIfAborted();
  // Keep a matching source passage available even when the generated summary
  // cites only the parent policy. An excerpt does not establish a broader use.
  if (disclosure && !draft.findings.some(f => f.citations.some(ref => ref.documentId === disclosure!.document.id))) {
    const terms = question.match(/偏好|浏览记录|搜索记录|位置信息|手机号|通讯录|设备标识|preferences|browsing history|search history/gi) ?? [];
    const passage = disclosure.document.paragraphs.find(p => p.text.length >= 12 && p.text.length <= 360 &&
      terms.some(term => p.text.toLowerCase().includes(term.toLowerCase())));
    if (passage) draft.findings.push({ section: 'conditions', text: '关联清单原文：“' + passage.text + '”',
      citations: [{documentId: disclosure.document.id, paragraphId: passage.id, quote: passage.text}] });
  }
  const answer = verifyAnswer(record.id, draft, materials, gaps);
  answer.documentReads = documentReads;
  return { answer, materials, byUrl };
}
