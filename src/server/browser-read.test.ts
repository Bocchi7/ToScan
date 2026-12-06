import assert from 'node:assert/strict';
import test from 'node:test';
import { createService } from './session-service.ts';
import { ReadError } from './public-web.ts';
import type { Analyze } from '../analysis/contracts.ts';

const url = 'https://example.org/terms';
const body = { urls: [url], question: 'Who owns my data?', consentToModel: true as const };
const capture = { url, finalUrl: url, title: 'Terms of Service', text: 'Your data remains yours. '.repeat(12) };

test('parallel seeds preserve submission order and resume once without repeating either read', async t => {
  const direct = 'https://example.net/privacy';
  const input = {...body, urls: [direct, url]};
  const reads: string[] = [];
  const secondStarted = Promise.withResolvers<void>();
  const service = createService(async () => ({findings: [], gaps: []}), async address => {
    reads.push(address);
    if (address === url) {
      secondStarted.resolve();
      throw new ReadError('TEXT_UNAVAILABLE', url, url);
    }
    await secondStarted.promise;
    return {url: direct, title: 'Privacy', paragraphs: [{id: 'p1', section: null, text: 'Policy'}], links: []};
  });
  t.after(() => service.close());
  const first = await service.create({...input, browserReadUrls: [url]});
  assert.ok(!first.ok && first.resumeToken);
  const retry = {...input, resumeToken: first.resumeToken, browserDocuments: [capture]};
  const result = await service.create(retry);
  assert.ok(result.ok);
  assert.deepEqual(reads, [direct, url]);
  for (const [id, expected] of [['d1',direct], ['d2',url]]) {
    const doc = await service.getDocument(result.value.answer.analysisId, id, result.value.sessionId);
    assert.ok(doc.ok && doc.value.url === expected);
  }
  await service.create(retry);
  assert.deepEqual(reads, [direct, url, direct, url]);
});

test('a resumed capture still has to match its verified target and session', async t => {
  let reads = 0;
  const service = createService(async () => ({findings: [], gaps: []}), async () => {
    reads++;
    throw new ReadError('TEXT_UNAVAILABLE', url, url);
  });
  t.after(() => service.close());
  const first = await service.create({...body, browserReadUrls: [url]}, 'owner');
  assert.ok(!first.ok && first.resumeToken);
  const retry = {...body, resumeToken: first.resumeToken, browserDocuments: [{...capture, finalUrl: url + '/other'}]};
  await service.create(retry, 'different-session');
  assert.equal(reads, 2);
  const result = await service.create(retry, 'owner');
  assert.equal(reads, 2);
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.gaps, [{url, code:'TEXT_UNAVAILABLE'}]);
});

test('an original-only browser request cannot substitute another path or a gateway page', async t => {
  const service = createService(async () => ({ findings: [], gaps: [] }), async () => {
    throw new ReadError('FETCH_FAILED', url, url);
  });
  t.after(() => service.close());
  const first = await service.create({ ...body, browserReadUrls: [url] });
  assert.ok(!first.ok && first.resumeToken);
  assert.deepEqual(first,
    { ok: false, resumeToken: first.resumeToken, code: 'BROWSER_READ_NEEDED', urls: [url], targets: { [url]: url } });
  const accepted = await service.create({ ...body, browserDocuments: [capture] });
  assert.ok(accepted.ok);
  const saved = await service.getDocument(accepted.value.answer.analysisId, 'd1', accepted.value.sessionId);
  assert.ok(saved.ok && saved.value.url === url && saved.value.readBy === 'browser');
  for (const finalUrl of [url + '/other', 'https://gateway.example/visit']) {
    const result = await service.create({ ...body, browserDocuments: [{ ...capture, finalUrl, authorizedRedirect: true }] });
    assert.ok(result.ok);
    assert.deepEqual(result.value.answer.gaps, [{ code: 'FETCH_FAILED', url }]);
  }
});

test('only a selected, publicly attempted seed can request browser text before model analysis', async t => {
  let calls = 0;
  const analyze: Analyze = async ({ seedResults }) => {
    calls++;
    const first = seedResults[0];
    assert.ok(first.ok);
    assert.equal(first.material.document.readBy, 'browser');
    return { findings: [], gaps: [] };
  };
  const service = createService(analyze, async () => { throw new ReadError('TEXT_UNAVAILABLE', url); });
  t.after(() => service.close());
  const first = await service.create({ ...body, browserReadUrls: [url] });
  assert.ok(!first.ok && first.resumeToken);
  assert.deepEqual(first,
    { ok: false, resumeToken: first.resumeToken, code: 'BROWSER_READ_NEEDED', urls: [url] });
  assert.equal(calls, 0);
  const result = await service.create({ ...body, browserDocuments: [capture] });
  assert.ok(result.ok);
  const snapshot = await service.getDocument(result.value.answer.analysisId, 'd1', result.value.sessionId);
  assert.ok(snapshot.ok);
  assert.equal(snapshot.value.paragraphs[0].text, capture.text.trim());
  assert.equal(calls, 1);
});

test('cross-origin snapshots must match the approved HTTPS document observed again by the reader', async t => {
  const finalUrl = 'https://policies.example.net/privacy';
  const service = createService(async () => ({ findings: [], gaps: [] }), async () => {
    throw new ReadError('TEXT_UNAVAILABLE', url, finalUrl);
  });
  t.after(() => service.close());
  const first = await service.create({ ...body, browserReadUrls: [url] });
  assert.ok(!first.ok && first.resumeToken);
  assert.deepEqual(first,
    { ok: false, resumeToken: first.resumeToken, code: 'BROWSER_READ_NEEDED', urls: [url], targets: { [url]: finalUrl } });
  const document = { ...capture, finalUrl, authorizedRedirect: true as const };
  const accepted = await service.create({ ...body, browserDocuments: [document] });
  assert.ok(accepted.ok);
  const saved = await service.getDocument(accepted.value.answer.analysisId, 'd1', accepted.value.sessionId);
  assert.ok(saved.ok && saved.value.url === finalUrl && saved.value.readBy === 'browser');
  for (const changed of [finalUrl + '/other', 'https://elsewhere.example/privacy', url]) {
    const result = await service.create({ ...body, browserDocuments: [{ ...document, finalUrl: changed }] });
    assert.ok(result.ok);
    assert.deepEqual(result.value.answer.gaps, [{ code: 'TEXT_UNAVAILABLE', url }]);
  }
  const unapproved = await service.create({ ...body, browserDocuments: [{ ...capture, finalUrl }] });
  assert.deepEqual(unapproved, { ok: false, code: 'INVALID_INPUT' });
});

test('blocked, unauthenticated and unrelated sources cannot be replaced by supplied browser text', async t => {
  for (const failure of [new ReadError('BLOCKED_URL'), new ReadError('LOGIN_REQUIRED'),
    new ReadError('TEXT_UNAVAILABLE', 'https://example.org/other')]) {
    const service = createService(async () => assert.fail('no material'), async () => { throw failure; });
    t.after(() => service.close());
    const result = await service.create({ ...body, browserDocuments: [capture] });
    assert.ok(result.ok);
    assert.deepEqual(result.value.answer.sources, []);
    assert.deepEqual(result.value.answer.gaps, [{ code: failure.code, url }]);
    for (const bad of [{ ...capture, finalUrl: 'https://elsewhere.org/' }, { ...capture, url: 'https://elsewhere.org/' }])
      assert.deepEqual(await service.create({ ...body, browserDocuments: [bad] }), { ok: false, code: 'INVALID_INPUT' });
  }
});
