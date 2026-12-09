import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createToolExecutor, analysisTools } from './tools.ts';
import type { Material } from './contracts.ts';
import type { ModelToolCall } from './model.ts';
import { createAnalyze } from './index.ts';
import { loadFixture } from './fixtures/index.ts';

const call = (name: string, args: unknown, id = 'call'): ModelToolCall => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const source = (): Material => ({ document: { id: 'd1', url: 'https://example.org/terms', title: 'Terms', paragraphs: [
  { id: 'opening', section: '授权', text: '可用于推广，见第九条。' },
  { id: 'middle-z', section: '第九条', text: '须另行同意。' },
  { id: 'last-a', section: null, text: '删除时终止。' },
] }, candidates: [] });
const noNetwork = { signal: new AbortController().signal, readRelated: async () => assert.fail('local tools must not fetch') };

test('local tools search full snapshots, rank headings, read in document order and isolate snapshots', async () => {
  const material = source();
  const execute = createToolExecutor([material], noNetwork);
  material.document.paragraphs[1].text = 'mutated';
  const results = await execute([
    call('searchMaterial', { keywords: ['第九条', '同意'], limit: 1 }, 'search'),
    call('readParagraphs', { documentId: 'd1', startParagraphId: 'middle-z', endParagraphId: 'last-a' }, 'read'),
  ]);
  assert.deepEqual(results.map(r => r.role === 'tool' && r.tool_call_id), ['search', 'read']);
  const search = JSON.parse(results[0].content!);
  assert.equal(search.totalMatches, 2);
  assert.equal(search.hasMore, true);
  assert.equal(search.matches[0].paragraphId, 'middle-z');
  assert.equal(search.matches[0].previousParagraphId, 'opening');
  assert.equal(search.matches[0].nextParagraphId, 'last-a');
  assert.deepEqual(JSON.parse(results[1].content!).paragraphs.map((p: { text: string }) => p.text), ['须另行同意。', '删除时终止。']);
  const [missing] = await execute([call('searchMaterial', { keywords: ['unmatched'] })]);
  assert.equal(JSON.parse(missing.content!).totalMatches, 0);
  assert.match(JSON.parse(missing.content!).notice, /不证明/);
});

test('local tools reject bad arguments, unknown IDs, reversed and excessive ranges', async () => {
  const execute = createToolExecutor([source()], noNetwork);
  const cases: Array<[string, unknown, string]> = [
    ['searchMaterial', { keywords: [] }, 'INVALID_TOOL_ARGUMENTS'],
    ['searchMaterial', { keywords: ['x'], limit: 11 }, 'INVALID_TOOL_ARGUMENTS'],
    ['searchMaterial', { keywords: ['x'], extra: true }, 'INVALID_TOOL_ARGUMENTS'],
    ['searchMaterial', { documentId: 'missing', keywords: ['x'] }, 'UNKNOWN_DOCUMENT'],
    ['readParagraphs', { documentId: 'missing', startParagraphId: 'opening' }, 'UNKNOWN_DOCUMENT'],
    ['readParagraphs', { documentId: 'd1', startParagraphId: 'bad' }, 'UNKNOWN_PARAGRAPH'],
    ['readParagraphs', { documentId: 'd1', startParagraphId: 'last-a', endParagraphId: 'opening' }, 'INVALID_PARAGRAPH_RANGE'],
  ];
  for (const [name, args, code] of cases) {
    const [result] = await execute([call(name, args)]);
    assert.equal(JSON.parse(result.content!).error.code, code);
  }
  const large = source();
  large.document.paragraphs = Array.from({ length: 21 }, (_, i) => ({ id: String(i), section: null, text: 'x' }));
  large.document.paragraphs[0].text = 'x'.repeat(12000);
  const big = createToolExecutor([large], noNetwork);
  for (const endParagraphId of ['20', '0']) {
    const [result] = await big([call('readParagraphs', { documentId: 'd1', startParagraphId: '0', endParagraphId })]);
    const body = JSON.parse(result.content!);
    assert.equal(body.error.code, 'TOOL_RESULT_TOO_LARGE');
    assert.ok(!body.paragraphs);
  }
});

test('new related snapshots become searchable without spending another remote read', async () => {
  const root = source();
  root.candidates = [{ id: 'c1', label: 'Related', url: 'https://example.org/related' }];
  const related = source();
  related.document.id = 'd2';
  related.document.url = root.candidates[0].url;
  let reads = 0;
  const execute = createToolExecutor([root], { ...noNetwork, readRelated: async ids => {
    reads++;
    return ids.map(candidateId => ({ candidateId, result: { ok: true as const, material: related } }));
  } });
  await execute([call('readRelated', { candidateIds: ['c1'] })]);
  const [search, read] = await execute([
    call('searchMaterial', { documentId: 'd2', keywords: ['同意'] }, 'search'),
    call('readParagraphs', { documentId: 'd2', startParagraphId: 'middle-z' }, 'read'),
  ]);
  assert.equal(JSON.parse(search.content!).matches[0].documentId, 'd2');
  assert.equal(JSON.parse(read.content!).paragraphs[0].text, '须另行同意。');
  assert.equal(reads, 1);
});

test('search and read recover an exception absent from the initial prompt without network', async () => {
  const fixture = loadFixture('local-read');
  const before = structuredClone(fixture.input);
  let count = 0;
  const draft = await createAnalyze({ generate: async request => {
    count++;
    assert.ok(JSON.stringify({ messages: request.messages, ...(request.allowTools ? { tools: analysisTools } : {}) }).length <= 12000);
    if (count === 1) {
      const payload = JSON.parse(request.messages[1].content!);
      assert.ok(!payload.materials[0].document.paragraphs.some((p: { id: string }) => p.id === 'exception'));
      assert.equal(payload.materialCatalog[0].paragraphCount, 152);
      assert.match(payload.excerptNotice, /选取/);
    }
    if (count === 3) {
      const result = JSON.parse(request.messages.findLast(m => m.role === 'tool')!.content!);
      assert.equal(result.paragraphs[0].id, 'exception');
      assert.ok(result.paragraphs[0].text.startsWith('付费用途须另行取得创作者同意。'));
    }
    return fixture.mockModel.generate(request);
  } }, fixture.analyzeOptions)(fixture.input, noNetwork);
  assert.equal(count, 3);
  assert.deepEqual(draft, JSON.parse(fixture.mockOutput));
  assert.deepEqual(fixture.input, before);
});

test('local tools honor cancellation before reading any material', async () => {
  const controller = new AbortController();
  const execute = createToolExecutor([source()], { ...noNetwork, signal: controller.signal });
  controller.abort();
  await assert.rejects(execute([call('searchMaterial', { keywords: ['同意'] })]), { name: 'AbortError' });
});
