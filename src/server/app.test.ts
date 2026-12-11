import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AnswerResponse, CreateAnalysisRequest, DocumentSnapshot } from '../contracts.ts';
import type { ModelSettings } from '../contracts.ts';
import type { RuntimeSettings } from './runtime-settings.ts';
import type { AnalysisService } from './analysis-service.ts';
import { buildApp } from './app.ts';

const analysisUrl = '/api/analyses/a1';
const documentUrl = `${analysisUrl}/documents/d1`;
const sessionId = 'test-session';
const createRequest: CreateAnalysisRequest = {
  urls: ['https://example.org/terms'],
  question: 'May the platform display my work?',
  consentToModel: true,
};
const snapshot: DocumentSnapshot = {
  id: 'd1',
  title: 'Terms',
  url: 'https://example.org/terms',
  paragraphs: [{ id: 'p1', section: null, text: 'The platform may display uploaded works.' }],
};
const answer: AnswerResponse = {
  analysisId: 'a1',
  findings: [{ section: 'platformRights', text: 'The platform may display your work.', citationIds: ['q1'] }],
  citations: [{ id: 'q1', documentId: 'd1', paragraphId: 'p1', quote: snapshot.paragraphs[0].text }],
  sources: [{ id: snapshot.id, title: snapshot.title, url: snapshot.url }],
  gaps: [],
};

test('the analysis routes delegate to an injected service', async (context) => {
  const followUpRequest = { question: 'Does this cover advertising?', consentToModel: true };
  const service: AnalysisService = {
    confirmsAttachment: () => false,
    async create(body, session) {
      assert.deepEqual(body, createRequest);
      assert.equal(session, undefined);
      return { ok: true, value: { answer, sessionId } };
    },
    async followUp(analysisId, body, session) {
      assert.equal(analysisId, answer.analysisId);
      assert.deepEqual(body, followUpRequest);
      assert.equal(session, sessionId);
      return { ok: true, value: answer };
    },
    async getDocument(analysisId, documentId, session) {
      assert.equal(analysisId, answer.analysisId);
      assert.equal(documentId, snapshot.id);
      if (session !== sessionId) return { ok: false, code: 'NOT_FOUND' };
      return { ok: true, value: snapshot };
    },
    async delete(analysisId, session) {
      assert.equal(analysisId, answer.analysisId);
      assert.equal(session, sessionId);
      return { ok: true, value: undefined };
    },
  };

  const app = buildApp({ analysisService: service, secureCookies: true });
  context.after(() => app.close());

  assert.deepEqual((await app.inject('/api/health')).json(), { status: 'ok' });
  const create = await app.inject({ method: 'POST', url: '/api/analyses', payload: createRequest });
  assert.equal(create.statusCode, 201);
  assert.deepEqual(create.json(), answer);
  assert.match(String(create.headers['set-cookie']), /toscan_session=test-session; Path=\/api; HttpOnly; Secure; SameSite=Lax/);
  const cookies = { toscan_session: sessionId };

  const followUp = await app.inject({ method: 'POST', url: `${analysisUrl}/messages`, payload: followUpRequest, cookies });
  assert.equal(followUp.statusCode, 200);
  assert.deepEqual(followUp.json(), answer);

  const missingSession = await app.inject(documentUrl);
  assert.equal(missingSession.statusCode, 404);
  assert.deepEqual(missingSession.json(), { error: { code: 'NOT_FOUND' } });

  const document = await app.inject({ url: documentUrl, cookies });
  assert.equal(document.statusCode, 200);
  assert.deepEqual(document.json(), snapshot);

  const deletion = await app.inject({ method: 'DELETE', url: analysisUrl, cookies });
  assert.equal(deletion.statusCode, 204);
  assert.equal(deletion.body, '');
});

test('settings are readable without exposing the configured API key', async context => {
  let settings: ModelSettings = {
    apiFormat: 'openai-chat', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash',
    apiKeyConfigured: true, thinking: 'enabled', reasoningEffort: 'high', modelTimeoutMs: 60000,
    analysisTimeoutMs: 90000, maxLookupRounds: 2,
  };
  const runtime: RuntimeSettings = {
    get: () => settings,
    update: input => {
      assert.deepEqual(input, { baseUrl: 'http://localhost:3001/v1', apiKey: 'new-secret' });
      settings = { ...settings, baseUrl: 'http://localhost:3001/v1' };
      return settings;
    },
    forTurn: () => ({ analyze: undefined, analysisTimeoutMs: 90000, maxLookupRounds: 2 }),
  };
  const analysisService: AnalysisService = {
    confirmsAttachment: () => false,
    async create() { return { ok: false, code: 'INVALID_INPUT' }; },
    async followUp() { return { ok: false, code: 'NOT_FOUND' }; },
    async getDocument() { return { ok: false, code: 'NOT_FOUND' }; },
    async delete() { return { ok: false, code: 'NOT_FOUND' }; },
  };
  const app = buildApp({ analysisService, settings: runtime });
  context.after(() => app.close());
  const headers = { host: '127.0.0.1:43129', 'x-toscan-settings': '1' };
  const read = await app.inject({ url: '/api/settings', headers });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json(), settings);
  assert.equal(JSON.stringify(read.json()).includes('secret'), false);
  const update = await app.inject({ method: 'PUT', url: '/api/settings', headers, payload: { baseUrl: 'http://localhost:3001/v1', apiKey: 'new-secret' } });
  assert.equal(update.statusCode, 200);
  assert.equal(update.json().baseUrl, 'http://localhost:3001/v1');
});
