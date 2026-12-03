import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnalyze } from '../analysis/index.ts';
import { loadFixture } from '../analysis/fixtures/index.ts';
import documents from '../analysis/fixtures/illustration-license/materials.json' with { type: 'json' };
import { buildApp } from './app.ts';
import { createService } from './session-service.ts';
import type { AnswerResponse } from '../contracts.ts';

// Exercise the same HTTP entry points as the web client. Only the page source and
// model transport are substituted; tool selection protocol and citation checks run.
test('web API returns the existing loop’s related document and enforces cookie ownership', async t => {
  const fixture = loadFixture('related');
  const readUrls: string[] = [];
  const service = createService(createAnalyze(fixture.mockModel), async url => {
    readUrls.push(url);
    const material = documents.find(m => m.document.url === url);
    assert.ok(material);
    return { ...material.document, links: material.candidates };
  });
  const app = buildApp({ analysisService: service });
  t.after(async () => { await app.close(); service.close(); });
  const res = await app.inject({ method: 'POST', url: '/api/analyses', payload: {
    urls: [documents[0].document.url], question: fixture.input.question, consentToModel: true,
  } });
  assert.equal(res.statusCode, 201);
  const answer = res.json<AnswerResponse>();
  const cookie = res.cookies.find(c => c.name === 'toscan_session');
  assert.ok(cookie?.value);
  const cookies = { toscan_session: cookie.value };
  assert.deepEqual(readUrls, documents.map(m => m.document.url));
  const evidence = answer.citations.find(c => c.quote.includes('付费广告'));
  assert.ok(evidence);
  const path = '/api/analyses/' + answer.analysisId;
  const documentPath = path + '/documents/' + evidence.documentId;
  assert.equal((await app.inject(documentPath)).statusCode, 404);
  const snapshot = await app.inject({ url: documentPath, cookies });
  assert.equal(snapshot.statusCode, 200);
  assert.deepEqual(snapshot.json(), documents[1].document);
  assert.equal((await app.inject({ method: 'DELETE', url: path, cookies })).statusCode, 204);
  assert.equal((await app.inject({ url: documentPath, cookies })).statusCode, 404);
});
