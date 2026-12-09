import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitEvidence } from './context.ts';
import type { ModelMessage } from './model.ts';

const size = (messages: ModelMessage[]) => JSON.stringify({ messages }).length;
const p = (id: string, length: number) => ({ id, section: null, text: id + '原文'.repeat(length) });
function history(): ModelMessage[] {
  const paragraphs = [p('opening', 300), p('exception', 300), p('irrelevant', 1500)];
  return [
    { role: 'system', content: 'rules' },
    { role: 'user', content: JSON.stringify({ question: '授权', history: [{ question: 'earlier question', answer: {} }],
      materials: [{ document: { id: 'd1', title: 'Agreement', url: 'https://example.org', paragraphs }, candidates: [] }] }) },
    { role: 'assistant', content: null, reasoning_content: 'reasoning preserved', tool_calls: [{ id: 'search', type: 'function', function: { name: 'searchMaterial', arguments: '{"keywords":["例外"]}' } }] },
    { role: 'tool', tool_call_id: 'search', content: JSON.stringify({ kind: 'searchMaterial', totalMatches: 1, hasMore: false,
      matches: [{ documentId: 'd1', paragraphId: 'exception', excerpt: paragraphs[1].text }] }) },
    { role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'readParagraphs', arguments: '{"documentId":"d1","startParagraphId":"exception"}' } }] },
    { role: 'tool', tool_call_id: 'read', content: JSON.stringify({ kind: 'readParagraphs', documentId: 'd1', startParagraphId: 'exception', endParagraphId: 'exception', paragraphs: [paragraphs[1]] }) },
  ];
}

test('deduplicates originals and covered search snippets without mutating history or protocol messages', () => {
  const messages = history();
  const before = structuredClone(messages);
  const view = fitEvidence(messages, '授权', 20000, size);
  const initial = JSON.parse(view[1].content!);
  assert.deepEqual(initial.materials[0].document.paragraphs.map((p: { id: string }) => p.id), ['opening', 'irrelevant']);
  const search = JSON.parse(view[3].content!);
  assert.ok(!search.matches[0].excerpt);
  assert.equal(search.matches[0].paragraphId, 'exception');
  assert.equal(search.matches[0].excerptOmitted, true);
  assert.deepEqual(view[2], messages[2]);
  assert.deepEqual(view[4], messages[4]);
  assert.deepEqual(JSON.parse(view[5].content!).paragraphs, JSON.parse(messages[5].content!).paragraphs);
  assert.deepEqual(messages, before);
  assert.ok(size(view) < size(messages));
});

test('keeps latest requested originals under pressure and fails when mandatory content cannot fit', () => {
  const messages = history();
  const view = fitEvidence(messages, 'opening', 2600, size);
  assert.ok(size(view) <= 2600);
  assert.deepEqual(JSON.parse(view[5].content!).paragraphs, JSON.parse(messages[5].content!).paragraphs);
  assert.deepEqual(JSON.parse(view[1].content!).history, JSON.parse(messages[1].content!).history);
  assert.match(JSON.parse(view[1].content!).excerptNotice, /移出/);
  assert.throws(() => fitEvidence(messages, 'opening', 600, size), { code: 'INPUT_TOO_LONG' });
  assert.equal(messages[2].role === 'assistant' && messages[2].reasoning_content, 'reasoning preserved');
});

test('protects every explicit read in the latest batch and retains old read locations when evicted', () => {
  const messages = history();
  messages.push({ role: 'assistant', content: null, tool_calls: ['a', 'b'].map(id => ({ id, type: 'function', function: { name: 'readParagraphs', arguments: '{}' } })) });
  for (const id of ['a', 'b']) messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify({ kind: 'readParagraphs', documentId: 'd1', startParagraphId: id, endParagraphId: id, paragraphs: [p(id, 200)] }) });
  const view = fitEvidence(messages, 'anything', 2800, size);
  for (const index of [7, 8]) assert.deepEqual(JSON.parse(view[index].content!).paragraphs, JSON.parse(messages[index].content!).paragraphs);
  assert.equal(JSON.parse(view[5].content!).paragraphs.length, 0);
  assert.deepEqual(JSON.parse(view[5].content!).omittedParagraphIds, ['exception']);
  assert.equal(JSON.parse(view[5].content!).startParagraphId, 'exception');
  assert.equal(size(view) <= 2800, true);
  // Reassembly with a larger budget can restore original evidence from retained history.
  const restored = fitEvidence(messages, 'anything', 30000, size);
  assert.equal(JSON.parse(restored[5].content!).paragraphs.length, 1);
});
