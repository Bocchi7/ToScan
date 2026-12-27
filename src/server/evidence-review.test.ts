import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalyze, createChatModel } from '../analysis/index.ts';
import { createService } from './session-service.ts';
import { ReadError } from './public-web.ts';
import { TransferLog } from '../model-transfer.ts';
import { directConflict } from './evidence-review.ts';
import { extractPage } from './extract.ts';
import { hasBody } from './document-body.ts';
import type { Analyze } from '../analysis/contracts.ts';

const a = 'https://alpha.example.test/policy', b = 'https://beta.example.test/policy';
const request = { urls: [a], question: '甲平台可以退款吗？', consentToModel: true as const };
const follow = { question: '乙平台可以退款吗？', additionalUrls: [b], consentToModel: true as const };
const empty = { findings: [], gaps: [] };
const line = '甲平台不允许退款。';
function page(url: string) {
  return { url, title: url === a ? '甲平台服务条款' : '乙平台服务条款', links: [],
    paragraphs: [{ id: 'p1', section: null, text: url === a ? line : '乙平台可以退款。' }] };
}
function finding(text: string, quote = line, documentId = 'd1') {
  return { section: 'conditions' as const, text, citations: [{ quote, documentId, paragraphId: 'p1' }] };
}

test('a failed selection cannot silently fall back to old evidence, even on the next follow-up', async t => {
  let calls = 0;
  const service = createService(async () => { calls++; return empty; }, async url => {
    if (url === b) throw new ReadError('FETCH_FAILED');
    return page(url);
  });
  t.after(() => service.close());
  const first = await service.create(request);
  assert.ok(first.ok);
  const { answer: { analysisId: id }, sessionId } = first.value;
  const second = await service.followUp(id, follow, sessionId);
  assert.ok(second.ok);
  assert.deepEqual(second.value.gaps, [{ code: 'FETCH_FAILED', url: b }]);
  assert.equal(second.value.receipt!.documents[0].inScope, false);
  const third = await service.followUp(id, { question: '为什么？', consentToModel: true }, sessionId);
  assert.ok(third.ok);
  assert.equal(third.value.gaps[0].code, 'MISSING_CLAUSE');
  assert.equal(calls, 1);
  assert.ok((await service.getDocument(id, 'd1', sessionId)).ok);
  const back = await service.followUp(id, { ...follow, additionalUrls: [a] }, sessionId);
  assert.ok(back.ok);
  assert.equal(back.value.receipt!.selected.reused, 1);
  assert.equal(calls, 2);
});

test('new evidence set excludes old text, old tools and old citations; continuation remains scoped', async t => {
  let turn = 0;
  const analyze: Analyze = async (input, tools) => {
    if (!turn++) return empty;
    assert.ok(!JSON.stringify(input).includes('甲平台'));
    assert.deepEqual(await tools.readRelated(['c1']), [{ candidateId: 'c1', code: 'UNKNOWN_CANDIDATE' }]);
    return { findings: [finding('乙平台不能退款。'), finding('乙平台可以退款。', '乙平台可以退款。', 'd2')], gaps: [] };
  };
  const service = createService(analyze, async url => ({ ...page(url), links: url === a ? [{ url: a + '/old', label: '旧附件' }] : [] }));
  t.after(() => service.close());
  const result = await service.create(request);
  assert.ok(result.ok);
  const { answer: { analysisId: id }, sessionId } = result.value;
  for (const additionalUrls of [[b], []]) {
    const res = await service.followUp(id, { ...follow, additionalUrls }, sessionId);
    assert.ok(res.ok);
    assert.deepEqual(res.value.sources.map(s => s.id), ['d2']);
    assert.equal(res.value.receipt!.rejectedFindings.outOfScope, 1);
    assert.equal(res.value.receipt!.historyOmitted, 1);
    assert.deepEqual(res.value.receipt!.documents.map(d => d.inScope), [false, true]);
  }
});

test('comparison admits two sources, rejects source substitution, an explicit isolation request wins', async t => {
  const service = createService(async input => {
    if (input.question === request.question) return empty;
    return { findings: [finding('甲平台不能退款。'), finding('乙平台不允许退款。'),
      finding('乙平台可以退款。', '乙平台可以退款。', 'd2')], gaps: [] };
  }, async url => page(url));
  t.after(() => service.close());
  const res = await service.create(request);
  assert.ok(res.ok);
  const { answer: { analysisId: id }, sessionId } = res.value;
  const comparison = await service.followUp(id, { ...follow, question: '和上一份协议相比，有什么不同？' }, sessionId);
  assert.ok(comparison.ok);
  assert.equal(comparison.value.receipt!.evidenceScope, 'compare');
  assert.deepEqual(comparison.value.sources.map(s => s.id), ['d1','d2']);
  assert.equal(comparison.value.receipt!.rejectedFindings.outOfScope, 1);
  const only = await service.followUp(id, { ...follow, question: '只看乙平台，不要比较', evidenceScope: 'compare' }, sessionId);
  assert.ok(only.ok);
  assert.deepEqual(only.value.sources.map(s => s.id), ['d2']);
  const invalid = await service.followUp(id, { ...follow, evidenceScope: 'all' as 'selected' }, sessionId);
  assert.deepEqual(invalid, { ok: false, code: 'INVALID_INPUT' });
});

test('a quote clipped before a negation is checked against its original sentence', async t => {
  const service = createService(async () => ({ findings: [
    finding('可以退款。', '允许退款'), finding('不能退款。'), finding('简答：可以。'),
  ], gaps: [] }), async url => page(url));
  t.after(() => service.close());
  const result = await service.create(request);
  assert.ok(result.ok);
  const answer = result.value.answer;
  assert.deepEqual(answer.findings.map(f => f.text), ['不能退款。']);
  assert.equal(answer.receipt!.rejectedFindings.contradiction, 2);
  assert.equal(answer.citations.length, 1);
  assert.equal(answer.gaps[0].code, 'AMBIGUOUS_CLAUSE');
});

test('mixed, separate and uncertain permissions are not rejected based on isolated negative words', () => {
  assert.equal(directConflict('可退款。', ['不允许商用。可以退款。']), false);
  assert.equal(directConflict('允许退款。', ['一般不予退款。符合以下条件时可以退款。']), false);
  assert.equal(directConflict('无法确认是否可以退款。', [line]), false);
  assert.equal(directConflict('允许退款。', ['不得拒绝退款。']), false);
  assert.equal(directConflict('不允许退款。', ['退款说明。']), false);
});

test('unseen original text cannot be cited; matching visible search excerpts can be cited', () => {
  const log = new TransferLog();
  log.calls.push({ origin: 'https://model.example', model: 'fake', bytes: 50, status: 'http-ok',
    input: log.inspect(JSON.stringify({ messages: [
      { role: 'system' }, { role: 'user', content: JSON.stringify({ question: 'x', history: [], materials: [] }) },
      { role: 'tool', content: JSON.stringify({ kind: 'searchMaterial', matches: [
        { documentId: 'd1', paragraphId: 'p2', excerptStart: 3, excerpt: '不允许' },
      ] }) },
    ] })) });
  assert.equal(log.includesQuote('d1', 'p2', line, '不允许'), true);
  assert.equal(log.includesQuote('d1', 'p2', line, '退款'), false);
  assert.equal(log.includesQuote('d1', 'p1', line, '不允许'), false);
  assert.equal(log.count('d1'), 0);
});

for (const browser of [false, true]) {
  test('SDK, history and citations respect body minimization, browser=' + browser, async t => {
    const wires: string[] = [];
    const body = '登录邮箱 demo@example.org，手机 13800000000。' + line + '具体规定请参见隐私政策。'.repeat(20);
    const model = createChatModel({ baseUrl: 'https://model.example.test', apiKey: 'mock', model: 'deepseek-flash' }, async (_, init) => {
      wires.push(String(init?.body));
      const content = JSON.stringify({ findings: [
        finding('甲平台不允许退款。'), finding('邮箱', '登录邮箱 【邮箱】'),
      ], gaps: [] });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
    });
    const service = createService(createAnalyze(model), async url => {
      if (browser) throw new ReadError('TEXT_UNAVAILABLE', url);
      return { ...page(url), paragraphs: [{ id: 'p1', section: '联系', text: body }] };
    });
    t.after(() => service.close());
    const first = await service.create({ ...request, ...(browser && { browserDocuments: [
      { url: a, finalUrl: a, title: '甲平台服务条款', text: body },
    ] }) });
    assert.ok(first.ok);
    const { answer, sessionId } = first.value;
    assert.deepEqual(answer.receipt!.bodyRedactions, { phone: 1, email: 1 });
    assert.equal(answer.receipt!.rejectedFindings.protectedText, 1);
    assert.deepEqual(answer.citations.map(c => c.quote), [line]);
    const followup = await service.followUp(answer.analysisId, { question: '请核对原句', consentToModel: true }, sessionId);
    assert.ok(followup.ok);
    assert.equal(wires.length, 2);
    assert.doesNotMatch(wires.join('') + JSON.stringify(answer), /demo@example|13800000000/);
    assert.ok(wires.every(w => w.includes('【手机号】') && w.includes('【邮箱】')));
    const doc = await service.getDocument(answer.analysisId, 'd1', sessionId);
    assert.ok(doc.ok);
    assert.equal(doc.value.paragraphs[0].text, body);
  });
}

test('interface prompts by themselves are not terms, but a short remedy in an error scenario is', () => {
  const readable = (html: string) => hasBody(extractPage(html, a));
  assert.equal(readable('<title>登录 - 产品</title><p>By registering you agree to our Privacy Policy.</p><input type="password">'), false);
  assert.equal(readable('<p>请求超时，请重试。</p>'), false);
  assert.equal(readable('<p>请求超时，用户可获得全额退款。</p>'), true);
  assert.equal(readable('<p>无法登录时，用户仍可申请注销账户。</p>'), true);
  assert.equal(readable('<p>验证码有效期为五分钟。</p>'), true);
});
