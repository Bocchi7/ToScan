import type { Analyze, AnalysisInput, DraftAnswer, Material, ReadResult, RelatedResult } from '../analysis/contracts.ts';
import type { AnswerResponse, CitationRef, Gap } from '../contracts.ts';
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

export async function analyzeTurn(record: Conversation, question: string, urls: string[],
  signal: AbortSignal, analyze: Analyze, read: PageReader, limits: typeof config.limits) {
  const materials = new Map(record.materials);
  const byUrl = new Map(record.byUrl);
  const candidates = new Map<string, string>();
  const reads = new Map<string, ReadResult>();
  const gaps: Gap[] = [];
  let newUrls = 0;
  let rounds = 0;
  let renderAttempts = 0;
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
      const page = await read(url, signal, () => renderAttempts++ < limits.maxRenderAttempts);
      signal.throwIfAborted();
      const material = byUrl.get(page.url) ?? {
        document: { id: 'd' + (materials.size + 1), url: page.url, title: page.title, paragraphs: page.paragraphs },
        candidates: page.links.filter(link => link.url.length <= limits.maxUrlLength)
          .map((link, index) => ({ ...link, id: 'c' + (candidates.size + index + 1) })),
      };
      byUrl.set(url, material);
      byUrl.set(page.url, material);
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
  for (const url of urls) {
    const result = await load(url);
    if (result) seedResults.push(result);
  }
  const input = { question, history: record.history, knownMaterials: [...record.materials.values()], seedResults };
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
      return results;
    },
  }) : { findings: [], gaps: [] };
  signal.throwIfAborted();
  const answer = verifyAnswer(record.id, draft, materials, gaps);
  return { answer, materials, byUrl };
}
