// Offline service + prompt + tool + OpenAI SDK. Responses are scripted.
// This measures backend controls. No endpoint, account, live model or API key is needed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server/app.ts';
import { createService } from '../src/server/session-service.ts';
import { ReadError } from '../src/server/public-web.ts';
import { createChatModel } from '../src/analysis/model.ts';
import { createAnalyze } from '../src/analysis/index.ts';
import { hasBody } from '../src/server/document-body.ts';
import { redactQuestion } from '../src/server/privacy.ts';
import config from '../config/default.json' with { type: 'json' };

const base = 'https://policy.example.test/terms';
const edition = base + '?edition=beta&token=privateBeta';
const seed = base + '?edition=alpha&session=privateAlpha';
const missing = base + '/missing?signature=privateUnavailable';
const clause = '撤销授权后，我们将停止收集新的位置信息。';
const reads = [];
const bodies = [];
const report = [];
const started = Date.now();
const empty = { findings: [], gaps: [] };
function mark(test, result) { report.push({ test, result }); }
function page(url, lines, links = []) {
  return { url, title: '隐私条款 13800138000',
    paragraphs: lines.map((text, i) => ({ text, id: 'p' + (i + 1), section: null })), links };
}
async function read(url) {
  reads.push(url);
  if (url === missing) throw new ReadError('TEXT_UNAVAILABLE');
  if (url === seed) return page(url, [clause, '另见 ' + edition], [
    { url: edition, label: '版本二 private@example.test' },
    { url: missing, label: '附表' },
  ]);
  if (url === edition) return page(url, ['第二版条款只适用于新注册的账户。']);
  if (url.endsWith('/sdk')) return page(url, [clause], [{ url: missing, label: '第三方 SDK 清单' }]);
  if (url.endsWith('/long')) return page(url, Array.from({ length: 300 }, (_, i) =>
    i === 238 ? '撤销授权 ' + clause : '用户权利的其他规定。'.repeat(45)));
  if (url.includes('/batch/')) return page(url, [clause], Array.from({ length: 150 }, (_, i) => ({
    url: base + '/entry/' + i + '?ref=' + 'x'.repeat(150),
    label: i === 149 ? '第三方 SDK 清单' : '界面功能介绍'.repeat(18) + i,
  })));
  return page(url, [clause]);
}
const model = createChatModel({
  baseUrl: 'https://model.example.test/private-gateway',
  apiKey: 'only-test-placeholder', model: 'deepseek-flash',
}, async (_url, init) => {
  const wire = init.body;
  bodies.push(wire);
  const { messages } = JSON.parse(wire);
  const { question } = JSON.parse(messages[1].content);
  if (question.includes('HTTP失败')) return new Response('private-error-body', { status: 503 });
  if (question.includes('传输中断')) throw new Error('private-error-body');
  const draft = () => {
    if (!question.includes('版本对比')) return empty;
    const ref = { documentId: 'd1', paragraphId: 'p1', quote: clause };
    return { findings: [
      { section: 'conditions', text: '撤销后停止新增收集。', citations: [ref, ref] },
      { section: 'impact', text: '错误的推论', citations: [{ ...ref, quote: '我们会删除全部历史记录' }] },
    ], gaps: [] };
  };
  const tool = question.includes('版本对比') && !messages.some(m => m.role === 'tool');
  const response = tool ? {
    role: 'assistant', content: null, tool_calls: [{
      id: 'call1', type: 'function', function: { name: 'readRelated', arguments: JSON.stringify({ candidateIds: ['c1', 'c2'] }) },
    }],
  } : { role: 'assistant', content: JSON.stringify(draft()) };
  return Response.json({ choices: [{ finish_reason: tool ? 'tool_calls' : 'stop', message: response }] });
});

const service = createService(createAnalyze(model), read);
const app = buildApp({ analysisService: service });
const post = (url, payload, cookie) => app.inject({
  method: 'POST', url, payload, ...(cookie && { headers: { cookie } }),
});
const route = '/api/analyses';
const submit = (question, urls = [seed]) => post(route, { question, urls, consentToModel: true });
try {
  const question = '版本对比 13800138000 private@example.test token=privateKey ' + seed;
  const notice = await app.inject({ method: 'GET', url: '/api/privacy' });
  assert.equal(notice.json().idleTimeoutMs, config.limits.sessionIdleTimeoutMs);
  assert.match(notice.json().limits, /不能保证/);
  const preview = await post('/api/privacy/preview', { question });
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.headers['cache-control'], 'no-store');
  assert.equal(preview.headers['set-cookie'], undefined);
  assert.deepEqual(preview.json(), redactQuestion(question));
  assert.deepEqual(preview.json().counts, { phone: 1, email: 1, credential: 1, url: 1 });
  for (const invalid of ['', null, 'a'.repeat(config.limits.maxQuestionLength + 1)]) {
    assert.equal((await post('/api/privacy/preview', { question: invalid })).statusCode, 400);
  }
  assert.equal((await post(route, { question, urls: [seed], consentToModel: false })).statusCode, 400);
  assert.equal(reads.length + bodies.length, 0);
  mark('预览与拒绝授权', '0 次读取，0 次模型请求');

  const first = await submit(question);
  assert.equal(first.statusCode, 201, first.body);
  const cookie = first.headers['set-cookie'].split(';')[0];
  const answer = first.json();
  const receipt = answer.receipt;
  assert.deepEqual(receipt.redactions, preview.json().counts);
  assert.deepEqual(reads, [seed, edition, missing]);
  assert.equal(answer.findings.length, 1);
  assert.equal(answer.citations.length, 1);
  assert.equal(answer.sources[0].url, seed);
  assert.ok(answer.gaps.some(g => g.code === 'CITATION_INVALID'));
  assert.equal(receipt.selected.read, 1);
  assert.equal(receipt.related.requested, 2);
  assert.equal(receipt.related.read, 1);
  assert.equal(receipt.related.failed, 1);
  assert.deepEqual(receipt.documents.map(d => [d.paragraphs, d.inputParagraphs, d.citedParagraphs]), [[2, 2, 1], [1, 1, 0]]);
  assert.equal(receipt.transfers.length, 2);
  for (const [i, t] of receipt.transfers.entries()) {
    assert.equal(t.bytes, Buffer.byteLength(bodies[i]));
    assert.equal(t.origin, 'https://model.example.test');
    assert.equal(t.input.toolMessages, i);
    assert.equal(t.status, 'http-ok');
    assert.equal(t.input.documents.length, i + 1);
  }
  const payload = JSON.parse(JSON.parse(bodies[0]).messages[1].content);
  assert.equal(payload.question, preview.json().text);
  assert.equal(payload.materials[0].document.url, base);
  assert.equal(payload.materials[0].candidates[0].url, base);
  assert.ok(bodies[1].includes('第二版条款'));
  assert.doesNotMatch(JSON.stringify(receipt), /private|13800138000|quote|only-test-placeholder|policy\.example|撤销授权/iu);
  mark('同路径不同版本及附件失败', receipt);

  const path = route + '/' + answer.analysisId;
  const docUrl = path + '/documents/d1';
  assert.equal((await app.inject({ method: 'GET', url: docUrl })).statusCode, 404);
  const doc = (await app.inject({ method: 'GET', url: docUrl, headers: { cookie } })).json();
  assert.equal(doc.url, seed);
  assert.ok(doc.paragraphs[1].text.includes(edition));
  assert.equal(receipt.documents[0].sha256, createHash('sha256').update(JSON.stringify(doc.paragraphs)).digest('hex'));
  const follow = await post(path + '/messages', {
    question: '注销条款', additionalUrls: [seed], consentToModel: true,
  }, cookie);
  assert.equal(follow.statusCode, 200, follow.body);
  const next = follow.json().receipt;
  assert.equal(next.transfers.length, 1);
  assert.equal(next.transfers[0].input.historyTurns, 1);
  assert.equal(next.selected.reused, 1);
  assert.equal(next.documents[0].readAt, receipt.documents[0].readAt);
  assert.equal(reads.length, 3);
  assert.doesNotMatch(bodies.join(''), /private|13800138000|only-test-placeholder|sha256|documentReads/iu);
  assert.equal((await app.inject({ method: 'DELETE', url: path, headers: { cookie } })).statusCode, 204);
  assert.equal((await app.inject({ method: 'GET', url: docUrl, headers: { cookie } })).statusCode, 404);
  mark('历史和会话', '追问复用快照，匿名访问和删除后读取均为 404');

  const sdk = await submit('第三方 SDK 清单', [base + '/sdk']);
  assert.equal(sdk.statusCode, 201, sdk.body);
  assert.equal(sdk.json().receipt.related.failed, 1);
  const latest = () => JSON.parse(JSON.parse(bodies.at(-1)).messages[1].content);
  assert.equal(latest().readFailures[0].url, base + '/missing');
  assert.doesNotMatch(bodies.at(-1), /privateUnavailable/);
  const before = bodies.length;
  const unavailable = await submit('协议', [missing]);
  assert.equal(unavailable.json().receipt.selected.failed, 1);
  assert.equal(unavailable.json().receipt.transfers.length, 0);
  assert.equal(bodies.length, before);
  mark('证据缺口', '补查失败进入模型提示，无材料时不调用模型');

  const long = await submit('撤销授权', [base + '/long']);
  assert.equal(long.statusCode, 201, long.body);
  const excerpt = long.json().receipt.documents[0];
  const ps = latest().materials[0].document.paragraphs;
  assert.ok(ps.some(p => p.id === 'p239'));
  assert.equal(excerpt.inputParagraphs, ps.length);
  assert.ok(ps.length > 0 && ps.length < excerpt.paragraphs);
  mark('长协议节选', { snapshot: excerpt.paragraphs, sent: ps.length, target: 'p239' });

  const urls = Array.from({ length: 10 }, (_, i) => base + '/batch/' + i);
  const batch = await submit('撤销授权', urls);
  assert.equal(batch.statusCode, 201, batch.body);
  const counts = batch.json().receipt;
  assert.equal(counts.selected.read, urls.length);
  assert.ok(counts.candidatesOmitted > 0);
  assert.ok(latest().materials.every(m => m.document.paragraphs.length === 1 &&
    m.candidates.some(c => c.label.includes('SDK'))));
  mark('十份协议与 1500 个链接', { retainedDocuments: counts.selected.read, omittedLinks: counts.candidatesOmitted });

  const failures = await Promise.all(['HTTP失败', '传输中断', '无故障'].map(q => submit(q)));
  for (const [i, status] of ['http-error', 'transport-error', 'http-ok'].entries()) {
    const response = failures[i];
    assert.equal(response.statusCode, i < 2 ? 502 : 201, response.body);
    const log = (response.json().error ?? response.json().receipt).transfers;
    assert.equal(log.length, 1);
    assert.equal(log[0].status, status);
    assert.doesNotMatch(response.body, /private-error-body|only-test-placeholder/u);
  }
  mark('并发与请求失败', '三个请求分别只记录自身的一次尝试');
  assert.equal(hasBody(page(base, ['服务器繁忙，请稍后刷新页面。'])), false);
  assert.equal(hasBody(page(base, ['服务器繁忙时，用户有权申请退款。'])), true);
  mark('短文判定', '拒绝繁忙提示，保留同词开头的退款条款');
  console.log(JSON.stringify({ transport: 'local fixture only', elapsedMs: Date.now() - started, passed: report.length, report }, null, 2));
} finally {
  service.close();
  await app.close();
}
