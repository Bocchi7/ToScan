/**
 * Offline regression measurements. No listeners, config secrets or external APIs.
 * node scripts/measure-backend.mjs [--save]
 */
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createAnalyze } from '../src/analysis/index.ts';
import { createChatModel } from '../src/analysis/model.ts';
import { buildApp } from '../src/server/app.ts';
import { createPageReader } from '../src/server/page-reader.ts';
import { createService } from '../src/server/session-service.ts';
import config from '../config/default.json' with { type: 'json' };

const scenarios = [
  { name: 'single', pages: 1, paragraphs: 24 },
  { name: 'multiple', pages: 4, paragraphs: 24 },
  { name: 'long', pages: 1, paragraphs: 300 },
  { name: 'concurrent', pages: 1, paragraphs: 24, concurrency: 8 },
  { name: 'model-timeout', pages: 1, paragraphs: 24, modelTimeoutMs: 40 },
];
const question = '撤销授权后是否继续收集位置信息？';
const clause = '撤销授权后，我们将停止收集新的位置信息。';
const samples = 64;
const warmupBatches = 4;
const rounding = value => Number(value.toFixed(3));
const quantile = (sorted, p) => sorted[Math.ceil(sorted.length * p) - 1];

function fixtures(pages, paragraphs, matchParagraph) {
  const files = new Map();
  for (let page = 1; page <= pages; page++) {
    const url = 'https://policy.example.test/terms/' + page;
    const items = Array.from({ length: paragraphs }, (_, i) => {
      const text = page === 1 && i + 1 === matchParagraph ? clause :
        '第' + page + '册第' + (i + 1) + '项。' +
        '为维护账户安全，用户可在设置中查看最近登录的设备，移除不再使用的设备并更新密码。'.repeat(paragraphs > 100 ? 8 : 2);
      return '<p>' + text + '</p>';
    });
    const body = Buffer.from('<title>隐私政策</title><main>' + items.join('') + '</main>');
    files.set(url, { url, contentType: 'text/html; charset=utf-8', body });
  }
  return files;
}

async function measure({ name, pages, paragraphs, concurrency = 1, modelTimeoutMs }) {
  const matchParagraph = paragraphs > 100 ? 239 : 7;
  const files = fixtures(pages, paragraphs, matchParagraph);
  const urls = [...files.keys()];
  const payload = { question, urls, consentToModel: true };
  let calls = 0, aborts = 0, reads = 0, renders = 0;
  const read = createPageReader(async (url, signal) => {
    signal.throwIfAborted();
    reads++;
    const resource = files.get(url);
    if (!resource) throw Error('Unknown fixture');
    return resource;
  }, async () => { renders++; throw Error('Static fixtures require no rendering'); });
  const model = createChatModel({
    baseUrl: 'https://model.example.test/v1', apiKey: 'offline-test-only',
    model: 'deepseek-flash', timeoutMs: modelTimeoutMs,
  }, async (_url, init) => {
    calls++;
    const { messages } = JSON.parse(init.body);
    const { materials } = JSON.parse(messages[1].content);
    const document = materials.find(m => m.document.id === 'd1')?.document;
    if (materials.length !== pages || !document?.paragraphs.some(p =>
      p.id === 'p' + matchParagraph && p.text === clause)) throw Error('Missing evidence on the wire');
    if (modelTimeoutMs) {
      // The real SDK must propagate cancellation. The guard prevents a stuck test.
      try { await delay(1500, undefined, { signal: init.signal }); }
      catch (error) { if (init.signal.aborted) aborts++; throw error; }
      throw Error('No cancellation');
    }
    const draft = {
      findings: [{ section: 'conditions', text: '撤销后停止新增收集。',
        citations: [{ documentId: 'd1', paragraphId: 'p' + matchParagraph, quote: clause }] }],
      gaps: [],
    };
    return Response.json({ choices: [{ finish_reason: 'stop',
      message: { role: 'assistant', content: JSON.stringify(draft) } }] });
  });
  const service = createService(createAnalyze(model), read);
  const app = buildApp({ analysisService: service });
  async function request() {
    const start = performance.now();
    const res = await app.inject({ method: 'POST', url: '/api/analyses', payload });
    const ms = rounding(performance.now() - start);
    return { ms, res };
  }
  function inspect({ res }) {
    const body = res.json();
    if (modelTimeoutMs) return res.statusCode === 504 && body.error?.code === 'ANALYSIS_TIMEOUT' &&
      !body.analysisId && !res.headers['set-cookie'] && body.error.transfers?.length === 1;
    const receipt = body.receipt;
    return res.statusCode === 201 && receipt?.selected?.read === pages &&
      receipt.documents.length === pages && receipt.documents.every(d =>
        d.paragraphs === paragraphs && d.inputParagraphs > 0 &&
        (paragraphs > 100 ? d.inputParagraphs < paragraphs : d.inputParagraphs === paragraphs)) &&
      receipt.transfers.length === 1 && receipt.transfers[0].status === 'http-ok' &&
      body.citations.length === 1 && body.citations[0].quote === clause &&
      body.citations[0].paragraphId === 'p' + matchParagraph;
  }
  const batch = () => Promise.all(Array.from({ length: concurrency }, request));
  const times = [], httpStatus = {};
  let unexpected = 0, httpErrors = 0;
  try {
    await app.ready();
    for (let i = 0; i < warmupBatches; i++) await batch();
    calls = aborts = reads = renders = 0;
    for (let i = 0; i < samples / concurrency; i++) {
      for (const response of await batch()) {
        times.push(response.ms);
        const status = response.res.statusCode;
        httpStatus[status] = (httpStatus[status] ?? 0) + 1;
        if (status >= 400) httpErrors++;
        if (!inspect(response)) unexpected++;
      }
    }
  } finally {
    service.close();
    await app.close();
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    name, pages, paragraphsPerPage: paragraphs, matchParagraph, concurrency,
    htmlBytesPerRequest: [...files.values()].reduce((sum, file) => sum + file.body.length, 0),
    samples, modelTimeoutMs: modelTimeoutMs ?? config.analysis.modelTimeoutMs,
    p50Ms: quantile(sorted, .50), p95Ms: quantile(sorted, .95), maxMs: sorted.at(-1),
    httpStatus, httpErrorRate: httpErrors / samples, unexpected, unexpectedRate: unexpected / samples,
    reads, renders, calls, aborts,
    passed: !unexpected && calls === samples && reads === samples * pages && renders === 0 &&
      aborts === (modelTimeoutMs ? samples : 0),
    observationsMs: times,
  };
}

const results = [];
for (const scenario of scenarios) {
  const result = await measure(scenario);
  results.push(result);
  console.log(result.name, result.passed ? 'PASS' : 'FAIL', 'p50/p95 ms', result.p50Ms, result.p95Ms,
    'HTTP', result.httpStatus, 'unexpected', result.unexpected, 'aborts', result.aborts);
}
if (process.argv.includes('--save')) {
  const report = { mode: 'offline-fastify-inject', node: process.version, platform: process.platform,
    architecture: process.arch, warmupBatches, quantile: 'nearest rank', results };
  await writeFile(new URL('../tests/backend-performance/measurements.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
}
if (results.some(r => !r.passed)) process.exitCode = 1;
