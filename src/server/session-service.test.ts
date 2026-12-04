import assert from 'node:assert/strict';
import { test } from 'node:test';
import config from '../../config/default.json' with { type: 'json' };
import { createAnalyze } from '../analysis/index.ts';
import { loadFixture } from '../analysis/fixtures/index.ts';
import originals from '../analysis/fixtures/illustration-license/materials.json' with { type: 'json' };
import type { Analyze } from '../analysis/contracts.ts';
import { createService } from './session-service.ts';
import { extractPage } from './extract.ts';

test('reads policy prose in a static form and omits entry forms and button labels', () => {
  const page = extractPage('<form><fieldset><p>Published policy</p></fieldset><input type="button" value="Close"></form>' +
    '<form><p>Private form</p><textarea>Draft</textarea></form>', 'https://example.org/privacy');
  assert.deepEqual(page.paragraphs.map(p => p.text), ['Published policy']);
});
import { publicAddress, ReadError } from './public-web.ts';
import { readPage } from './page-reader.ts';

const [terms, policy] = originals;
const seed = terms.document.url;
const policyUrl = policy.document.url;
const submit = { urls: [seed], question: '上传原创插画后能否用于付费广告？', consentToModel: true as const };
const follow = { question: '需要另行授权吗？', consentToModel: true as const };

function samplePage(url: string) {
  const source = originals.find(m => m.document.url === url);
  if (!source) throw new ReadError('FETCH_FAILED');
  const p = source.document.paragraphs[0];
  const links = source.candidates.map(c => `<a href="${c.url}">${c.label}</a>`).join('');
  return extractPage(`<title>${source.document.title}</title><main><h2>${p.section}</h2><p>${p.text}</p>${links}</main>`, url);
}

for (const scenario of ['related', 'missing'] as const) {
  test(`existing agent loop → service → source snapshot (${scenario})`, async t => {
    const { mockModel } = loadFixture(scenario);
    const reads: string[] = [];
    let modelCalls = 0;
    const analyze = createAnalyze({ generate: input => { modelCalls++; return mockModel.generate(input); } });
    const service = createService(analyze, async url => {
      reads.push(url);
      if (scenario === 'missing' && url === policyUrl) throw new ReadError('FETCH_FAILED');
      return samplePage(url);
    });
    t.after(() => service.close());
    const result = await service.create(submit);
    assert.ok(result.ok && result.value.sessionId);
    const { answer, sessionId } = result.value;
    assert.deepEqual(reads, [seed, policyUrl]);
    assert.equal(modelCalls, 2);
    assert.deepEqual(answer.sources.map(s => s.url), scenario === 'related' ? [seed, policyUrl] : [seed]);
    assert.ok(answer.citations.length);
    for (const citation of answer.citations) {
      const snapshot = await service.getDocument(answer.analysisId, citation.documentId, sessionId);
      assert.ok(snapshot.ok && snapshot.value.paragraphs.some(p => p.id === citation.paragraphId && p.text.includes(citation.quote)));
    }
    if (scenario === 'missing') {
      assert.ok(answer.gaps.some(g => g.code === 'FETCH_FAILED' && g.url === policyUrl));
      assert.ok(answer.gaps.some(g => g.code === 'MISSING_CLAUSE'));
    } else {
      assert.deepEqual(answer.gaps, []);
      assert.ok((await service.followUp(answer.analysisId, follow, sessionId)).ok);
      assert.deepEqual(reads, [seed, policyUrl]);
    }
    const id = answer.analysisId;
    assert.deepEqual(await service.getDocument(id, 'd1', 'other'), { ok: false, code: 'NOT_FOUND' });
    assert.deepEqual(await service.delete(id, 'other'), { ok: false, code: 'NOT_FOUND' });
    assert.ok((await service.delete(id, sessionId)).ok);
    assert.deepEqual(await service.getDocument(id, 'd1', sessionId), { ok: false, code: 'NOT_FOUND' });
  });
}

test('consent is enforced before reading or sending, unsupported pages give a gap', async t => {
  let reads = 0;
  const service = createService(async () => assert.fail('No model call expected'), async () => {
    reads++;
    throw new ReadError('TEXT_UNAVAILABLE');
  });
  t.after(() => service.close());
  for (const body of [{ ...submit, consentToModel: false }, { ...submit, urls: [] }, { ...submit, question: '  ' }]) {
    assert.deepEqual(await service.create(body as typeof submit), { ok: false, code: 'INVALID_INPUT' });
  }
  assert.equal(reads, 0);
  const result = await service.create(submit);
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.gaps, [{ code: 'TEXT_UNAVAILABLE', url: seed }]);
  assert.deepEqual(result.value.answer.findings, []);
});

test('a bad citation removes only its finding, including references used solely by that finding', async t => {
  const ref = { documentId: 'd1', paragraphId: 'p1', quote: terms.document.paragraphs[0].text };
  const service = createService(async () => ({ gaps: [], findings: [
    { section: 'conditions', text: 'supported', citations: [ref] },
    { section: 'impact', text: 'unsupported', citations: [ref, { ...ref, quote: 'not in the terms' }] },
  ] }), async url => samplePage(url));
  t.after(() => service.close());
  const result = await service.create(submit);
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.findings.map(f => f.text), ['supported']);
  assert.equal(result.value.answer.citations.length, 1);
  assert.deepEqual(result.value.answer.gaps, [{ code: 'CITATION_INVALID' }]);
});

test('a timed-out follow-up rolls back new evidence and a concurrent follow-up is rejected', async t => {
  let hang = false;
  const analyze: Analyze = async () => hang ? new Promise(() => {}) : { findings: [], gaps: [] };
  const service = createService(analyze, async url => samplePage(url), { ...config.limits, analysisTimeoutMs: 70 });
  t.after(() => service.close());
  const result = await service.create(submit);
  assert.ok(result.ok);
  const { answer: { analysisId: id }, sessionId } = result.value;
  hang = true;
  const pending = service.followUp(id, { ...follow, additionalUrls: [policyUrl] }, sessionId);
  assert.deepEqual(await service.followUp(id, follow, sessionId), { ok: false, code: 'ANALYSIS_BUSY' });
  assert.deepEqual(await pending, { ok: false, code: 'ANALYSIS_TIMEOUT' });
  assert.ok((await service.getDocument(id, 'd1', sessionId)).ok);
  assert.deepEqual(await service.getDocument(id, 'd2', sessionId), { ok: false, code: 'NOT_FOUND' });
  hang = false;
  assert.ok((await service.followUp(id, follow, sessionId)).ok);
});

test('only public addresses can be read and loopback is rejected before connecting', async () => {
  assert.ok(publicAddress('8.8.8.8'));
  assert.ok(publicAddress('2606:4700:4700::1111'));
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.1.1', '::1', '::ffff:127.0.0.1', 'fc00::1', '2001:db8::1']) {
    assert.equal(publicAddress(address), false, address);
  }
  await assert.rejects(readPage('http://127.0.0.1/', new AbortController().signal), { code: 'BLOCKED_URL' });
});
