import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalyze, createChatModel } from '../analysis/index.ts';
import { TransferLog } from '../model-transfer.ts';
import { modelInput } from './model-input.ts';
import { ReadError, policyAnswers } from './public-web.ts';
import { createService } from './session-service.ts';
import { buildApp } from './app.ts';
import config from '../../config/default.json' with { type: 'json' };

const url = 'https://test.example.org/terms?v=one';
const question = '用户 13800000000 能否注销？';
const request = { urls: [url], question, consentToModel: true as const };
const empty = { findings: [], gaps: [] };
const page = (url: string) => ({
  url, title: '隐私协议', links: [],
  paragraphs: [{ id: 'p1', section: null, text: '注销即停止提供服务。' }],
});
const modelOptions = { baseUrl: 'https://test.example.org/internal-route', apiKey: 'mock', model: 'deepseek-flash' };

test('DNS replies must be complete and match the question; all returned addresses must be public IPv4', () => {
  const host = 'policy.example';
  const reply = (ips: string[], extra = {}) => Buffer.from(JSON.stringify({
    Status: 0, Question: [{ name: host + '.', type: 1 }], Answer: ips.map(data => ({ type: 1, data })), ...extra,
  }));
  assert.deepEqual(policyAnswers(reply(['8.8.8.8']), host), [{ address: '8.8.8.8', family: 4 }]);
  for (const ip of ['127.0.0.1', '10.0.0.2', '::1', '198.18.0.1', '169.254.169.254', 'bad']) {
    assert.throws(() => policyAnswers(reply(['8.8.8.8', ip]), host), /BLOCKED_URL/);
  }
  for (const extra of [{ TC: true }, { Status: 3 }, { Question: [] }, { Question: [{ type: 1, name: 'other.' }] }])
    assert.throws(() => policyAnswers(reply(['8.8.8.8'], extra), host), /FETCH_FAILED/);
});

test('a failed model attempt produces a minimal audit with no sensitive request or response text', async t => {
  const bodies: string[] = [];
  const model = createChatModel(modelOptions, async (_url, init) => {
    bodies.push(String(init?.body));
    return new Response('provider private details', { status: 503 });
  });
  const service = createService(createAnalyze(model), async u => page(u));
  const app = buildApp({ analysisService: service });
  t.after(async () => { service.close(); await app.close(); });
  const result = await app.inject({ method: 'POST', url: '/api/analyses', payload: request });
  assert.equal(result.statusCode, 502);
  assert.equal(result.headers['cache-control'], 'no-store');
  const [call] = result.json().error.transfers;
  assert.equal(bodies.length, 1);
  assert.equal(call.bytes, Buffer.byteLength(bodies[0]));
  assert.equal(call.status, 'http-error');
  assert.deepEqual(call.input.documents, [{ documentId: 'd1', paragraphs: 1 }]);
  assert.match(bodies[0], /【手机号】/);
  assert.doesNotMatch(bodies[0] + result.body, /13800000000|v=one|internal-route|provider private/);
});

test('format repair counts each actual SDK call without double counting the evidence', async t => {
  let n = 0;
  const service = createService(createAnalyze(createChatModel(modelOptions, async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ++n === 1 ? '{}' : JSON.stringify(empty) } }],
  }))), async u => page(u));
  t.after(() => service.close());
  const res = await service.create(request);
  assert.ok(res.ok);
  const receipt = res.value.answer.receipt!;
  assert.equal(receipt.transfers.length, 2);
  assert.equal(n, 2);
  assert.equal(receipt.documents[0].inputParagraphs, 1);
  assert.deepEqual(receipt.redactions, { phone: 1 });
});

test('search hits without excerpts and historical citations are not additional evidence paragraphs', () => {
  const log = new TransferLog();
  const content = (v: unknown) => JSON.stringify(v);
  const result = log.inspect(content({ messages: [
    { role: 'system' },
    { role: 'user', content: content({ question: 'test', history: [{}], materials: [
      { document: { id: 'd1', paragraphs: [{ id: 'p1' }] } },
    ] }) },
    { role: 'tool', content: content({ kind: 'searchMaterial', matches: [{ excerpt: '提示' }, { excerptOmitted: true }] }) },
    { role: 'tool', content: content({ kind: 'readParagraphs', documentId: 'd1', paragraphs: [{ id: 'p1' }, { id: 'p3' }] }) },
  ] }));
  assert.equal(result!.searchSnippets, 1);
  assert.deepEqual(result!.documents, [{ documentId: 'd1', paragraphs: 2 }]);
});

test('receipt distinguishes consented browser data and cached follow-up from a new backend read', async t => {
  const service = createService(async () => empty, async u => { throw new ReadError('TEXT_UNAVAILABLE', u); });
  t.after(() => service.close());
  const res = await service.create({ ...request, browserDocuments: [
    { url, finalUrl: url, title: '隐私政策', text: '我们不会向第三方披露您的姓名。'.repeat(20) },
  ] });
  assert.ok(res.ok);
  const original = res.value.answer.receipt!;
  assert.equal(original.documents[0].source, 'browser');
  assert.equal(original.documents[0].inputParagraphs, null);
  assert.deepEqual(original.transfers, []);
  const follow = await service.followUp(res.value.answer.analysisId,
    { question, additionalUrls: [url, url], consentToModel: true }, res.value.sessionId);
  assert.ok(follow.ok);
  assert.deepEqual(follow.value.receipt!.documents, original.documents);
  assert.deepEqual(follow.value.receipt!.selected, { requested: 1, read: 1, reused: 1, failed: 0, skipped: 0 });
});

test('never read a guessed candidate that was omitted, and count automatic budget skips separately', async t => {
  const calls: string[] = [];
  const service = createService(async (input, tools) => {
    const seed = input.seedResults[0];
    assert.ok(seed.ok);
    assert.ok(seed.material.candidatesOmitted);
    const missing = await tools.readRelated(['c148']);
    assert.deepEqual(missing, [{ candidateId: 'c148', code: 'UNKNOWN_CANDIDATE' }]);
    return empty;
  }, async u => {
    calls.push(u);
    return { ...page(u), links: [
      ...Array.from({ length: 148 }, (_, i) => ({ label: '导航'.repeat(100), url: url + i })),
      { label: 'SDK 清单', url: url + 'sdk' }, { label: '数据合作情况说明', url: url + 'partners' },
    ] };
  }, { ...config.limits, maxNewUrlsPerTurn: 1 });
  t.after(() => service.close());
  const res = await service.create({ ...request, question: '第三方 SDK 名单' });
  assert.ok(res.ok);
  assert.deepEqual(calls, [url]);
  assert.deepEqual(res.value.answer.receipt!.related, { requested: 2, skipped: 2, read: 0, failed: 0, reused: 0 });
});

test('very long history keeps a contiguous recent suffix and lets the model know what was omitted', () => {
  const answer = { analysisId: 'a', ...empty, sources: [], citations: [] };
  const view = modelInput({ question, seedResults: [], knownMaterials: [], history: [
    { question: 'first', answer }, { question: 'x'.repeat(15000), answer }, { question: 'last', answer },
  ] });
  assert.equal(view.stats.historyOmitted, 2);
  assert.deepEqual(view.input.history.map(h => h.question), ['last']);
});
