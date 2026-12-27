import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createService } from './session-service.ts';

const url = 'https://example.org/policy';
const request = { question: '如何联系平台？', urls: [url], consentToModel: true as const };
const clause = '用户可在线申请注销账户。';
const missing = clause + '联系邮箱为 [email\u00a0protected]。';
const complete = clause + '联系邮箱为 privacy@example.org。';
const page = (url: string, text: string) => ({ url, title: '隐私政策', links: [],
  paragraphs: [{ id: 'p1', section: null, text }] });
const finding = (text: string, documentId = 'd1') => ({ text, section: 'choices' as const,
  citations: [{ documentId, paragraphId: 'p1', quote: clause }] });

test('unresolved contacts never justify a guessed address, and other clauses remain quotable', async t => {
  const original = page(url, missing);
  const hash = createHash('sha256').update(JSON.stringify(original.paragraphs)).digest('hex');
  const service = createService(async input => {
    const seed = input.seedResults[0];
    assert.ok(seed.ok);
    const text = seed.material.document.paragraphs[0].text;
    assert.match(text, /邮箱地址未显示/);
    assert.doesNotMatch(text, /email\s+protected/i);
    return { findings: [finding(clause), finding('请联系 [email protected]。'),
      finding('发送至 guessed@example.org。'), finding('联系 guessed＠example．org。')],
      gaps: [{ code: 'MISSING_CLAUSE', detail: '可尝试 guessed@example.org。' }] };
  }, async () => original);
  t.after(() => service.close());
  const result = await service.create(request);
  assert.ok(result.ok);
  const { answer, sessionId } = result.value;
  assert.deepEqual(answer.findings.map(f => f.text), [clause]);
  assert.deepEqual(answer.citations.map(c => c.quote), [clause]);
  assert.equal(answer.receipt!.rejectedFindings.unsupportedClaim, 3);
  assert.equal(answer.gaps.length, 1);
  assert.match(JSON.stringify(answer.gaps), /d1.*p1.*无法确认完整联系方式/);
  assert.doesNotMatch(JSON.stringify(answer), /guessed/);
  const snapshot = await service.getDocument(answer.analysisId, 'd1', sessionId);
  assert.ok(snapshot.ok);
  assert.equal(snapshot.value.paragraphs[0].text, missing);
  assert.equal(answer.receipt!.documents[0].sha256, hash);
});

test('contact gaps follow the active documents, including continued and restored selections', async t => {
  const service = createService(async () => ({ findings: [], gaps: [] }),
    async u => page(u, u === url ? missing : complete));
  t.after(() => service.close());
  const result = await service.create(request);
  assert.ok(result.ok);
  const { answer, sessionId } = result.value;
  for (const [additionalUrls, count] of [[[], 1], [[url], 1], [[url + '/new'], 0], [[], 0], [[url], 1]] as const) {
    const follow = await service.followUp(answer.analysisId,
      { question: '还有其他说明吗？', additionalUrls: [...additionalUrls], consentToModel: true }, sessionId);
    assert.ok(follow.ok);
    assert.equal(follow.value.gaps.length, count);
  }
});

test('a completed contact is masked normally without warning that the page was incomplete', async t => {
  const service = createService(async input => {
    const seed = input.seedResults[0];
    assert.ok(seed.ok);
    assert.match(seed.material.document.paragraphs[0].text, /【邮箱】/);
    return { findings: [finding(clause)], gaps: [] };
  }, async u => page(u, complete));
  t.after(() => service.close());
  const result = await service.create(request);
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.gaps, []);
  assert.equal(result.value.answer.findings[0].text, clause);
});

test('a related document discovered during analysis reports its own unresolved contact once', async t => {
  const service = createService(async (_input, tools) => {
    const related = await tools.readRelated(['c1', 'c1']);
    assert.match(JSON.stringify(related), /邮箱地址未显示/);
    return { findings: [finding(clause, 'd2'), finding('附件邮箱为 guessed@example.org。', 'd2')], gaps: [] };
  }, async u => u === url ? { ...page(u, clause), links: [{ url: url + '/extra', label: '附录' }] }
    : page(u, clause + ' [E-mail protected] [email protected]'));
  t.after(() => service.close());
  const result = await service.create(request);
  assert.ok(result.ok);
  const { answer } = result.value;
  assert.equal(answer.gaps.length, 1);
  assert.match(JSON.stringify(answer.gaps), /d2.*p1/);
  assert.deepEqual(answer.findings.map(f => f.text), [clause]);
});
