import { withTrace, trace } from '../diagnostics.ts';
import { createHash, randomUUID } from 'node:crypto';
import { TransferLog } from '../model-transfer.ts';
import { redactQuestion } from './privacy.ts';
import { historyAnswer } from './model-input.ts';
import config from '../../config/default.json' with { type: 'json' };
import type { Analyze } from '../analysis/contracts.ts';
import { AnalysisError } from '../analysis/errors.ts';
import type { BrowserDocument, BrowserReadOptions, ErrorResponse } from '../contracts.ts';
import { maxBrowserTextBytes } from '../contracts.ts';
import { parseWebUrl } from '../link-import.ts';
import type { AnalysisService, ServiceResult } from './analysis-service.ts';
import { analyzeTurn, BrowserReadNeeded, type Conversation, type SeedReads } from './analysis-turn.ts';
import type { PageReader } from './page-reader.ts';

type Limits = typeof config.limits;
interface Session {
  records: Map<string, Conversation>;
  expiry: number;
  timer?: NodeJS.Timeout;
}
const fail = (code: ErrorResponse['error']['code']) => ({ ok: false as const, code });
const ok = <T>(value: T) => ({ ok: true as const, value });

function validate(body: unknown, first: boolean, limits: Limits) {
  if (!body || typeof body !== 'object') return;
  const fields = body as Record<string, unknown>;
  if (fields.consentToModel !== true || typeof fields.question !== 'string') return;
  const question = fields.question.trim();
  if (!question || fields.question.length > limits.maxQuestionLength) return;
  const raw = first ? fields.urls : fields.additionalUrls === undefined ? [] : fields.additionalUrls;
  if (!Array.isArray(raw) || raw.length > (first ? limits.maxInitialUrls : limits.maxAdditionalUrls) ||
      (first && !raw.length)) return;
  const urls = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string' || value.length > limits.maxUrlLength) return;
    const url = parseWebUrl(value);
    if (!url || url.href.length > limits.maxUrlLength) return;
    urls.add(url.href);
  }
  const wanted = fields.browserReadUrls ?? [];
  const docs = fields.browserDocuments ?? [];
  if (!Array.isArray(wanted) || !Array.isArray(docs) || wanted.length > urls.size || docs.length > (fields.relatedRead === 'complete' ? limits.maxNewUrlsPerTurn : urls.size) ||
      (wanted.length && docs.length) || wanted.some(u => !urls.has(u))) return;
  const browserDocuments: BrowserDocument[] = [];
  for (const doc of docs) {
    if (!doc || typeof doc.url !== 'string' || (!urls.has(doc.url) &&
        !(fields.relatedRead === 'complete' && doc.url === doc.finalUrl && parseWebUrl(doc.url)?.protocol === 'https:')) || browserDocuments.some(d => d.url === doc.url) ||
        typeof doc.finalUrl !== 'string' || doc.finalUrl.length > limits.maxUrlLength ||
        (!parseWebUrl(doc.finalUrl) || (new URL(doc.finalUrl).origin !== new URL(doc.url).origin &&
          !(doc.authorizedRedirect === true && doc.finalUrl.startsWith('https://')))) || !doc.finalUrl.startsWith('https://') ||
        typeof doc.title !== 'string' || !doc.title.trim() || doc.title.length > 300 ||
        typeof doc.text !== 'string' || doc.text.trim().length < 200) return;
    const links: NonNullable<BrowserDocument['links']> = [];
    if (doc.links !== undefined) {
      if (!Array.isArray(doc.links) || doc.links.length > 150) return;
      for (const link of doc.links) {
        if (!link || typeof link.url !== 'string' || link.url.length > limits.maxUrlLength ||
            typeof link.label !== 'string' || !link.label.trim() || link.label.length > 300 ||
            !doc.text.includes(link.label)) return;
        const target = parseWebUrl(link.url);
        if (!target || target.protocol !== 'https:') return;
        links.push({ url: target.href, label: link.label });
      }
    }
    if (Buffer.byteLength(doc.text) > maxBrowserTextBytes) return;
    browserDocuments.push({ url: doc.url, finalUrl: doc.finalUrl, title: doc.title, text: doc.text, links,
      ...(doc.authorizedRedirect === true && { authorizedRedirect: true }) });
  }
  const resumeToken = typeof fields.resumeToken === 'string' && !wanted.length ? fields.resumeToken : undefined;
  const relatedRead: BrowserReadOptions['relatedRead'] = fields.relatedRead === 'available' || fields.relatedRead === 'complete' ? fields.relatedRead : undefined;
  const evidenceScope = fields.evidenceScope;
  if (evidenceScope !== undefined && evidenceScope !== 'selected' && evidenceScope !== 'compare') return;
  if (evidenceScope === 'selected' && !urls.size) return;
  return { question, urls: [...urls], browserReadUrls: wanted, browserDocuments, resumeToken, relatedRead,
    evidenceScope: evidenceScope as BrowserReadOptions['evidenceScope'] };
}

interface TurnSettings {
  analyze?: Analyze;
  analysisTimeoutMs: number;
  maxLookupRounds: number;
}

export function createService(analyze: Analyze | { forTurn(): TurnSettings }, read: PageReader, limits = config.limits): AnalysisService & { close(): void } {
  const sessions = new Map<string, Session>();
  const active = new Set<AbortController>();
  const retries = new Map<string, {sid?: string; recordId?: string; revision: number; question: string;
    reads: SeedReads; selected: string[]; requested: string[]; timer: NodeJS.Timeout}>();
  function discard(token: string) {
    clearTimeout(retries.get(token)?.timer);
    retries.delete(token);
  }
  const abortRecord = (record: Conversation) => record.pending?.abort(new Error('Record removed'));
  function expire(id: string, session: Session) {
    for (const [token, entry] of retries) if (entry.sid === id) discard(token);
    clearTimeout(session.timer);
    session.records.forEach(abortRecord);
    session.records.clear();
    sessions.delete(id);
  }
  function touch(id: string, session: Session) {
    clearTimeout(session.timer);
    session.expiry = Date.now() + limits.sessionIdleTimeoutMs;
    session.timer = setTimeout(() => expire(id, session), limits.sessionIdleTimeoutMs);
    session.timer.unref();
  }
  function find(id?: string) {
    const session = id && sessions.get(id);
    if (!session) return;
    if (Date.now() >= session.expiry) { expire(id!, session); return; }
    return session;
  }
  function owned(id: string, sid?: string) {
    const session = find(sid);
    const record = session?.records.get(id);
    if (record) touch(sid!, session!);
    return record;
  }
  async function run(record: Conversation, request: BrowserReadOptions & { question: string; urls: string[] }, sid?: string, recordId?: string) {
    return withTrace('request', async () => {
      if (record.pending) return fail('ANALYSIS_BUSY');
      const turn = typeof analyze === 'function' ? { analyze, ...limits } : analyze.forTurn();
      if (!turn.analyze) return fail('MODEL_NOT_CONFIGURED');
      const turnLimits = { ...limits, analysisTimeoutMs: turn.analysisTimeoutMs, maxLookupRounds: turn.maxLookupRounds };
      trace('request.start', { analysisId: record.id, selectedCount: request.urls.length,
        continuation: !!request.resumeToken, timeoutMs: turnLimits.analysisTimeoutMs });
      const log = new TransferLog();
      const masked = redactQuestion(request.question);
      const questionHash = createHash('sha256').update(JSON.stringify([request.question, request.evidenceScope])).digest('hex');
      const failure = (code: ErrorResponse['error']['code']) => ({ ...fail(code), ...(log.calls.length && { transfers: log.calls }) });
      const controller = new AbortController();
      record.pending = controller;
      active.add(controller);
      const timeout = setTimeout(() => {
        trace('request.timeout', { source: 'analysis_deadline', timeoutMs: turnLimits.analysisTimeoutMs });
        controller.abort(new DOMException('Analysis timeout', 'TimeoutError'));
      }, turnLimits.analysisTimeoutMs);
      const { signal } = controller;
      let onAbort: () => void = () => {};
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        let resumed: SeedReads | undefined;
        const token = request.resumeToken;
        const entry = token && retries.get(token);
        if (token && entry && entry.sid === sid && entry.recordId === recordId &&
            entry.revision === record.history.length && entry.question === questionHash &&
            (request.relatedRead !== 'complete' || JSON.stringify(entry.selected) === JSON.stringify(request.urls))) {
          resumed = entry.reads;
          discard(token);
        }
        if (request.browserDocuments?.some(doc => !request.urls.includes(doc.url) &&
            !(resumed && entry && entry.requested.includes(doc.url)))) {
          trace('request.error', { code: 'INVALID_INPUT' });
          return fail('INVALID_INPUT');
        }
        const result = await Promise.race([aborted, analyzeTurn(record, masked.text, request.urls, signal, turn.analyze, read, turnLimits, request, resumed, log, masked.counts)]);
        signal.throwIfAborted();
        record.materials = result.materials;
        record.byUrl = result.byUrl;
      record.current = result.current;
        record.history = [...record.history, { question: masked.text, answer: historyAnswer(result.answer) }];
        trace('request.end', { findings: result.answer.findings.length, gaps: result.answer.gaps.length });
        return ok(result.answer);
      } catch (error) {
        if (signal.aborted) {
          trace('request.error', { code: signal.reason?.name === 'TimeoutError' ? 'ANALYSIS_TIMEOUT' : 'CANCELLED', source: 'host_signal' });
          return failure(signal.reason?.name === 'TimeoutError' ? 'ANALYSIS_TIMEOUT' : 'NOT_FOUND');
        }
        if (error instanceof BrowserReadNeeded) {
          trace('request.pause', { reason: 'BROWSER_READ_NEEDED', requestedCount: error.urls.length });
          // Hold only short-lived continuation state. Older clients and evicted
          // continuations still use the ordinary validated reader.
          const oldest = retries.keys().next();
          if (retries.size >= 16 && !oldest.done) discard(oldest.value);
          const resumeToken = randomUUID();
          const timer = setTimeout(() => discard(resumeToken), 240_000).unref();
          retries.set(resumeToken, {sid, recordId, revision: record.history.length, question: questionHash, reads: error.seedReads, selected: request.urls, requested: error.urls, timer});
          return { ok: false as const, code: 'BROWSER_READ_NEEDED' as const, ...(log.calls.length && { transfers: log.calls }), urls: error.urls, resumeToken,
            ...(error.urls.some(url => !request.urls.includes(url)) && { relatedUrls: error.urls.filter(url => !request.urls.includes(url)) }),
            ...(Object.keys(error.targets).length && { targets: error.targets }),
            ...(Object.keys(error.proposals).length && { proposals: error.proposals }) };
        }
        trace('request.error', { code: error instanceof AnalysisError ? error.code : 'ANALYSIS_FAILED',
          ...(error instanceof AnalysisError && error.code === 'MODEL_TIMEOUT' ? { source: 'model_request' } : {}) });
        if (error instanceof AnalysisError && error.code === 'MODEL_TIMEOUT') return failure('ANALYSIS_TIMEOUT');
        if (error instanceof AnalysisError && error.code === 'INPUT_TOO_LONG') return failure('INVALID_INPUT');
        return failure('ANALYSIS_FAILED');
      } finally {
        signal.removeEventListener('abort', onAbort);
        clearTimeout(timeout);
        active.delete(controller);
        record.pending = undefined;
      }
    });
  }

  return {
    confirmsAttachment(token, parent, url, sid) {
      const retry = retries.get(token);
      if (!retry || retry.sid !== sid || !retry.selected.includes(parent) || retry.selected.includes(url) ||
          !retry.requested.includes(url)) return false;
      if (retry.recordId && owned(retry.recordId, sid)?.history.length !== retry.revision) return false;
      const source = parseWebUrl(parent);
      if (source?.protocol !== 'https:' || parseWebUrl(url)?.origin !== source.origin) return false;
      const result = retry.reads.get(parent);
      if (result && 'page' in result)
        return new URL(result.page.url).origin === source.origin && result.page.links.some(link => link.url === url);
      const cached = retry.recordId && owned(retry.recordId, sid)?.byUrl.get(parent);
      return !!cached && !cached.document.readBy && new URL(cached.document.url).origin === source.origin &&
        cached.candidates.some(link => link.url === url);
    },
    async create(body, sid) {
      const request = validate(body, true, limits);
      if (!request) return fail('INVALID_INPUT');
      const record: Conversation = { id: randomUUID(), history: [], materials: new Map(), byUrl: new Map() };
      const result = await run(record, request, sid);
      if (!result.ok) return result;
      const existing = find(sid);
      const id = existing ? sid! : randomUUID();
      const session = existing ?? { records: new Map<string, Conversation>(), expiry: 0 };
      session.records.set(record.id, record);
      sessions.set(id, session);
      touch(id, session);
      return ok({ answer: result.value, sessionId: existing ? undefined : id });
    },
    async followUp(id, body, sid) {
      const record = owned(id, sid);
      if (!record) return fail('NOT_FOUND');
      const request = validate(body, false, limits);
      return request ? run(record, request, sid, id) : fail('INVALID_INPUT');
    },
    async getDocument(id, doc, sid) {
      const value = owned(id, sid)?.materials.get(doc)?.document;
      return value ? ok(value) : fail('NOT_FOUND');
    },
    async delete(id, sid): Promise<ServiceResult<void>> {
      const record = owned(id, sid);
      if (!record) return fail('NOT_FOUND');
      abortRecord(record);
      for (const [token, entry] of retries) if (entry.recordId === id && entry.sid === sid) discard(token);
      const session = sessions.get(sid!)!;
      session.records.delete(id);
      if (!session.records.size) expire(sid!, session);
      return ok(undefined);
    },
    close() {
      for (const token of retries.keys()) discard(token);
      for (const controller of active) controller.abort(new Error('Service closed'));
      for (const [id, session] of sessions) expire(id, session);
    },
  };
}
