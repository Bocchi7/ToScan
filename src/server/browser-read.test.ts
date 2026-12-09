import assert from 'node:assert/strict';
import test from 'node:test';
import { createService } from './session-service.ts';
import { ReadError } from './public-web.ts';
import type { Analyze } from '../analysis/contracts.ts';
import { createHttpApi } from '../../web/src/api.ts';
import { buildApp } from './app.ts';

const url = 'https://example.org/terms';
const body = { urls: [url], question: 'Who owns my data?', consentToModel: true as const };
const capture = { url, finalUrl: url, title: 'Terms of Service', text: 'Your data remains yours. '.repeat(12) };

test('three individually valid browser captures arrive intact in one HTTP submission', async t => {
  const urls = [url, url + '/privacy', url + '/sharing'];
  const documents = urls.map((address, i) => ({
    ...capture, url: address, finalUrl: address, text: ('Privacy section ' + i + '. ').repeat(22000),
  }));
  const received: string[] = [];
  const service = createService(async input => {
    for (const seed of input.seedResults) {
      if (seed.ok) received.push(seed.material.document.paragraphs[0].text);
    }
    return { findings: [], gaps: [] };
  }, async address => { throw new ReadError('TEXT_UNAVAILABLE', address, address); });
  const app = buildApp({ analysisService: service });
  t.after(async () => { await app.close(); service.close(); });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const attempts = new Map<string, number>();
  let activeReads = 0;
  let maxActiveReads = 0;
  const api = createHttpApi(address, { authorize: async selected => selected, read: async selected => {
    maxActiveReads = Math.max(maxActiveReads, ++activeReads);
    await new Promise(resolve => setImmediate(resolve));
    activeReads--;
    const count = (attempts.get(selected) ?? 0) + 1;
    attempts.set(selected, count);
    if (selected === urls[1] && count === 1) return null;
    return documents.find(doc => doc.url === selected) ?? null;
  } });
  const result = await api.create({ ...body, urls });
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(received, documents.map(doc => doc.text.trim()));
  assert.deepEqual(result.documentReads, urls.map(url => ({url, status: 'browser'})));
  assert.deepEqual(urls.map(url => attempts.get(url)), [1, 2, 1]);
  assert.equal(maxActiveReads, 1);
});

test('a mixed batch retries only a transport failure and preserves the blocked result', async t => {
  const urls = [url, url + '/privacy', url + '/blocked'];
  const reads: string[] = [];
  const service = createService(async () => ({ findings: [], gaps: [] }), async address => {
    reads.push(address);
    if (address === urls[2]) throw new ReadError('BLOCKED_URL');
    if (address === urls[1] && reads.filter(u => u === address).length === 1) throw new ReadError('FETCH_FAILED');
    return { url: address, title: 'Policy', links: [], paragraphs: [{ id: 'p1', section: null, text: 'Terms' }] };
  });
  t.after(() => service.close());
  const result = await service.create({ ...body, urls });
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.gaps, [{ code: 'BLOCKED_URL', url: urls[2] }]);
  assert.deepEqual(result.value.answer.documentReads, urls.map((url,i) => ({url, status: i === 2 ? 'failed' : 'backend'})));
  assert.deepEqual(reads, [...urls, urls[1]]);
});

test('related links in browser evidence use the server reader after dynamic seeds', async t => {
  const related = 'https://example.org/data-sharing';
  const label = 'Data sharing list';
  const urls = [url, url + '/two', url + '/three'];
  const service = createService(async (input, tools) => {
    const seed = input.seedResults[0];
    assert.ok(seed.ok);
    const [read] = await tools.readRelated([seed.material.candidates[0].id]);
    assert.ok('result' in read && read.result.ok);
    assert.equal(read.result.material.document.url, related);
    return { findings: [], gaps: [] };
  }, async (address, _signal, claim, browserAvailable) => {
    assert.ok(claim?.());
    if (urls.includes(address)) throw new ReadError('TEXT_UNAVAILABLE', address, address);
    assert.ok(!browserAvailable);
    assert.equal(address, related);
    return { url: related, title: label, links: [], paragraphs: [{ id: 'p1', section: null, text: label }] };
  });
  t.after(() => service.close());
  const result = await service.create({ ...body, urls, browserDocuments: urls.map(address => ({
    ...capture, url: address, finalUrl: address, text: capture.text + label,
    links: address === url ? [{ url: related, label }] : [],
  })) });
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.gaps, []);
});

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

for (const direct of [false, true]) test('related capture requires a discovered link and an eligible public read; direct parent = ' + direct, async t => {
  const related = url + '/appendix';
  const outside = 'https://other.example/appendix';
  const blocked = url + '/blocked';
  const links = [related, outside, blocked].map(address => ({ url: address, label: 'Appendix' }));
  const parent = { ...capture, text: capture.text + 'Appendix', links };
  const appendix = { ...capture, url: related, finalUrl: related };
  const service = createService(async (input, tools) => {
    const seed = input.seedResults[0];
    assert.ok(seed.ok);
    const results = await tools.readRelated(seed.material.candidates.map(c => c.id));
    const item = results[0];
    if (!('result' in item) || !item.result.ok) return { findings: [], gaps: [] };
    const doc = item.result.material.document;
    return { findings: [{ section: 'impact', text: 'Rights', citations: [{
      documentId: doc.id, paragraphId: doc.paragraphs[0].id, quote: 'Your data remains yours.',
    }] }], gaps: [] };
  }, async address => {
    if (direct && address === url) return {url, title: 'Policy', links, paragraphs: [{id:'p1', section:null, text:parent.text}]};
    if (address === blocked) throw new ReadError('BLOCKED_URL');
    throw new ReadError('TEXT_UNAVAILABLE', address);
  });
  const app = buildApp({ analysisService: service });
  t.after(async () => { await app.close(); service.close(); });
  const address = await app.listen({port: 0, host: '127.0.0.1'});
  const captures: string[] = [];
  const api = createHttpApi(address, { authorize: async selected => selected, read: async address => {
    captures.push(address);
    return address === url ? parent : { ...appendix, url: address, finalUrl: address };
  } });
  const response = await api.create(body);
  assert.deepEqual(captures, direct ? [related] : [url, related]);
  assert.deepEqual(response.sources.map(source => source.url), [related]);
  assert.ok(response.gaps.some(g => g.code === 'BLOCKED_URL'));
  const retry = await service.create({...body, relatedRead:'available',
    ...(direct ? {browserReadUrls:[url]} : {browserDocuments:[parent]})});
  assert.ok(!retry.ok && retry.code === 'BROWSER_READ_NEEDED' && retry.resumeToken);
  const token = retry.resumeToken;
  assert.equal(service.confirmsAttachment(token, url, related), direct);
  assert.equal(service.confirmsAttachment(token, url, related, 'another-session'), false);
  for (const target of [outside, blocked, url, url + '/not-listed'])
    assert.equal(service.confirmsAttachment(token, url, target), false);
  assert.equal(service.confirmsAttachment('invalid-token', url, related), false);
  assert.equal(service.confirmsAttachment(token, url + '/other-policy', related), false);
  const checked = await app.inject({method: 'POST', url: '/api/attachment-check', payload: {token, parent: url, url: related}});
  // Browser-origin evidence must be verified against the extension's own cache,
  // not trusted just because the web page uploaded a links array.
  assert.equal(checked.statusCode, direct ? 204 : 404);
  const missingParent = await app.inject({method: 'POST', url: '/api/attachment-check', payload: {token, url: related}});
  assert.equal(missingParent.statusCode, 404);
  await service.create({...body, relatedRead:'complete', resumeToken:token, browserDocuments:[parent, appendix]});
  assert.equal(service.confirmsAttachment(token, url, related), false);
  assert.deepEqual(await service.create({ ...body, relatedRead: 'complete', browserDocuments: [parent, appendix] }),
    { ok: false, code: 'INVALID_INPUT' });
});

test('a sharing question reads the disclosure appendix linked from the selected policy before analysis', async t => {
  const attachment = url + '/recipients';
  const link = { url: attachment, label: '与第三方共享个人信息清单' };
  const parent = { ...capture, text: capture.text + link.label, links: [link] };
  const service = createService(async input => {
    assert.equal(input.seedResults.length, 1);
    assert.deepEqual(input.knownMaterials.map(m => m.document.url), [attachment]);
    return {findings: [], gaps: []};
  }, async address => { throw new ReadError('TEXT_UNAVAILABLE', address); });
  const app = buildApp({analysisService: service});
  t.after(async () => { await app.close(); service.close(); });
  const address = await app.listen({port: 0, host: '127.0.0.1'});
  const reads: string[] = [];
  const api = createHttpApi(address, {authorize: async selected => selected, read: async source => {
    reads.push(source);
    return source === url ? parent : { ...capture, url: source, finalUrl: source, text: capture.text + '\n使用目的：使用媒体偏好来选择播放应用。' };
  }});
  const result = await api.create({...body, question: '我的偏好会共享给谁？'});
  assert.deepEqual(reads, [url, attachment]);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.citations[0].quote, '使用目的：使用媒体偏好来选择播放应用。');
});

test('a cross-site supplementary URL can request browser reading in its own follow-up turn', async t => {
  const extra = 'https://privacy.example.net/terms';
  let modelCalls = 0;
  const service = createService(async input => {
    modelCalls++;
    if (input.history.length) {
      assert.equal(input.knownMaterials[0].document.url, url);
      assert.ok(input.seedResults[0].ok);
      assert.equal(input.seedResults[0].material.document.url, extra);
    }
    return { findings: [], gaps: [] };
  }, async address => {
    if (address === extra) throw new ReadError('TEXT_UNAVAILABLE', extra, extra);
    return { url, title: 'Terms', paragraphs: [{ id: 'p1', section: null, text: capture.text }], links: [] };
  });
  t.after(() => service.close());
  const first = await service.create(body);
  assert.ok(first.ok);
  const input = { question: 'Compare this supplementary policy.', additionalUrls: [extra], consentToModel: true as const };
  const pending = await service.followUp(first.value.answer.analysisId, { ...input, browserReadUrls: [extra] }, first.value.sessionId);
  assert.ok(!pending.ok && pending.code === 'BROWSER_READ_NEEDED');
  assert.deepEqual(pending.urls, [extra]);
  assert.equal(modelCalls, 1);
  const resumed = await service.followUp(first.value.answer.analysisId, { ...input, resumeToken: pending.resumeToken,
    browserDocuments: [{ ...capture, url: extra, finalUrl: extra }] }, first.value.sessionId);
  assert.ok(resumed.ok);
  assert.equal(modelCalls, 2);
});

test('a cross-site related link is tried on the server but cannot authorize browser capture', async t => {
  const extra = 'https://privacy.example.net/related';
  const reads: string[] = [];
  const service = createService(async (input, tools) => {
    const root = input.seedResults[0];
    assert.ok(root.ok);
    const [result] = await tools.readRelated([root.material.candidates[0].id]);
    assert.ok('result' in result && !result.result.ok);
    return { findings: [], gaps: [] };
  }, async address => {
    reads.push(address);
    if (address === extra) throw new ReadError('TEXT_UNAVAILABLE', extra, extra);
    return { url, title: 'Terms', paragraphs: [{ id: 'p1', section: null, text: capture.text }], links: [{ url: extra, label: 'Related policy' }] };
  });
  t.after(() => service.close());
  const completed = await service.create({ ...body, browserReadUrls: [url], relatedRead: 'available' });
  assert.ok(completed.ok);
  assert.ok(completed.value.answer.gaps.some(gap => 'url' in gap && gap.url === extra));
  assert.deepEqual(reads, [url, extra]);
  const forged = await service.create({ ...body, relatedRead: 'complete',
    browserDocuments: [{ ...capture, url: extra, finalUrl: extra }] });
  assert.deepEqual(forged, { ok: false, code: 'INVALID_INPUT' });
});
