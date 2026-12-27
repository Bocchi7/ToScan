import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trace, withTrace, safeUrl, type TraceEvent } from '../diagnostics.ts';
import { createAnalyze } from './index.ts';
import { loadFixture } from './fixtures/index.ts';
import { createChatModel } from './model.ts';
import { createService } from '../server/session-service.ts';
import config from '../../config/default.json' with { type: 'json' };

const signal = () => new AbortController().signal;

test('trace correlates model and local tool rounds, shows budgets and omits source and reasoning text', async () => {
  const fixture = loadFixture('local-read');
  const events: TraceEvent[] = [];
  const draft = await withTrace('test', () => createAnalyze({ generate: async request => {
    const result = await fixture.mockModel.generate(request);
    result.message.reasoning_content = 'PRIVATE_REASONING';
    return result;
  } }, fixture.analyzeOptions)(fixture.input, { signal: signal(), readRelated: fixture.readRelated }), event => events.push(event));
  assert.deepEqual(draft, JSON.parse(fixture.mockOutput));
  assert.equal(new Set(events.map(e => e.traceId)).size, 1);
  assert.deepEqual(events.filter(e => e.event === 'model.start').map(e => e.modelCall), [1, 2, 3]);
  assert.deepEqual(events.filter(e => e.event === 'tool.start').map(e => e.tool), ['searchMaterial', 'readParagraphs']);
  assert.deepEqual(events.find(e => e.event === 'tool.start')?.arguments, { documentId: 'd1', keywords: ['第九条'] });
  assert.ok(events.filter(e => e.event === 'context.prepared').every(e => Number(e.afterChars) <= 12000));
  assert.ok(events.filter(e => e.event === 'model.end').every(e => Number(e.durationMs) >= 0));
  assert.ok(events.some(e => e.event === 'tool.end' && e.paragraphCount === 1));
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes('PRIVATE_REASONING'));
  assert.ok(!serialized.includes(fixture.input.question));
  assert.ok(!serialized.includes('付费用途须另行取得创作者同意。'));
});

test('trace is opt-in and a broken sink cannot break analysis', async () => {
  const previous = process.env.TOSCAN_DEBUG_LOG;
  const original = console.error;
  const lines: unknown[][] = [];
  console.error = (...args) => { lines.push(args); };
  try {
    delete process.env.TOSCAN_DEBUG_LOG;
    withTrace('disabled', () => trace('invisible'));
    assert.equal(lines.length, 0);
    process.env.TOSCAN_DEBUG_LOG = '1';
    withTrace('enabled', () => trace('visible'));
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(String(lines[0][1])).event, 'visible');
  } finally {
    console.error = original;
    if (previous === undefined) delete process.env.TOSCAN_DEBUG_LOG;
    else process.env.TOSCAN_DEBUG_LOG = previous;
  }
  const fixture = loadFixture('complete');
  const draft = await withTrace('broken', () => createAnalyze(fixture.mockModel)(fixture.input,
    { signal: signal(), readRelated: fixture.readRelated }), () => { throw new Error('sink failed'); });
  assert.deepEqual(draft, JSON.parse(fixture.mockOutput));
});

test('concurrent analyses keep separate trace IDs', async () => {
  const events: TraceEvent[][] = [[], []];
  await Promise.all(events.map(list => withTrace('test', async () => {
    const fixture = loadFixture('complete');
    await createAnalyze(fixture.mockModel)(fixture.input, { signal: signal(), readRelated: fixture.readRelated });
  }, event => list.push(event))));
  assert.notEqual(events[0][0].traceId, events[1][0].traceId);
  assert.ok(events.every(list => new Set(list.map(event => event.traceId)).size === 1));
});

test('mock SDK response logs numeric usage without payloads or credentials', async () => {
  const events: TraceEvent[] = [];
  const model = createChatModel({ apiKey: 'PRIVATE_KEY', baseUrl: 'https://model.example', model: 'deepseek-flash' }, async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '{"findings":[],"gaps":[]}', reasoning_content: 'PRIVATE_REASONING' } }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, completion_tokens_details: { reasoning_tokens: 20 } },
  }));
  await withTrace('test', () => model.generate({ messages: [], allowTools: false, signal: signal() }), e => events.push(e));
  const response = events.find(e => e.event === 'model.response');
  assert.equal(response?.totalTokens, 150);
  assert.equal(response?.reasoningTokens, 20);
  assert.equal(response?.finishReason, 'stop');
  assert.ok(!JSON.stringify(events).includes('PRIVATE_'));
});

test('logs distinguish model request timeout from the overall deadline without a live API', async t => {
  for (const mode of ['model', 'overall'] as const) {
    const events: TraceEvent[] = [];
    const fixture = loadFixture('complete');
    const material = fixture.input.seedResults[0];
    assert.ok(material.ok);
    const url = material.material.document.url;
    const mockSlowModel = createChatModel({ apiKey: 'test', baseUrl: 'https://model.example', model: 'deepseek-flash', timeoutMs: mode === 'model' ? 15 : 1000 }, async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) { reject(init.signal.reason); return; }
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      }));
    const service = createService(createAnalyze(mockSlowModel), async () => ({ ...material.material.document, links: [] }),
      { ...config.limits, analysisTimeoutMs: mode === 'overall' ? 15 : 1000 });
    t.after(() => service.close());
    const result = await withTrace('test', () => service.create({ urls: [url], question: 'PRIVATE_QUESTION', consentToModel: true }), e => events.push(e));
    assert.ok(!result.ok);
    const { transfers, ...error } = result;
    assert.deepEqual(error, { ok: false, code: 'ANALYSIS_TIMEOUT' });
    assert.equal(transfers?.length, 1);
    assert.equal(transfers?.[0].origin, 'https://model.example');
    assert.ok(!JSON.stringify(transfers).includes('PRIVATE_QUESTION'));
    // Host cancellation can finish the request race before the child unwinds.
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(events.some(e => e.event === 'material.end'));
    assert.ok(events.some(e => e.event === (mode === 'model' ? 'model.timeout' : 'request.timeout')));
    assert.ok(!events.some(e => e.event === (mode === 'model' ? 'request.timeout' : 'model.timeout')));
    assert.ok(!JSON.stringify(events).includes('PRIVATE_QUESTION'));
    assert.equal(new Set(events.map(e => e.traceId)).size, 1);
  }
  assert.equal(safeUrl('https://user:pass@example.org/terms?token=private#secret'), 'https://example.org/terms');
});
