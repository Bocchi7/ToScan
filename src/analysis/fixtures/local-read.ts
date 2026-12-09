import type { AnalysisInput, Material, RelatedResult } from '../contracts.ts';
import type { ModelClient, ModelToolCall } from '../model.ts';
import scenario from './authorization-exception/scenario.json' with { type: 'json' };
import answer from './authorization-exception/mock-answer.json' with { type: 'json' };

export function loadLocalReadFixture() {
  const material: Material = { document: {
    id: 'd1', title: '模拟作品授权协议', url: 'https://example.org/authorization',
    paragraphs: [structuredClone(scenario.opening),
      ...Array.from({ length: scenario.filler.count }, (_, i) => ({ id: 'general-' + i, section: '页面说明', text: scenario.filler.text.repeat(scenario.filler.repeat) })),
      structuredClone(scenario.exception)],
  }, candidates: [] };
  const input: AnalysisInput = { question: scenario.question, history: [], knownMaterials: [], seedResults: [{ ok: true, material }] };
  const mockOutput = JSON.stringify(answer);
  const mockModel: ModelClient = { generate: async request => {
    request.signal.throwIfAborted();
    const results = request.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    if (results.some(result => result.kind === 'readParagraphs')) return { type: 'answer', message: { role: 'assistant', content: mockOutput } };
    const hit = results.find(result => result.kind === 'searchMaterial')?.matches.find((match: { paragraphId: string }) => match.paragraphId === 'exception');
    const call: ModelToolCall = hit
      ? { id: 'fixture-read', type: 'function', function: { name: 'readParagraphs', arguments: JSON.stringify({ documentId: hit.documentId, startParagraphId: hit.paragraphId }) } }
      : { id: 'fixture-search', type: 'function', function: { name: 'searchMaterial', arguments: JSON.stringify({ documentId: 'd1', keywords: ['第九条'] }) } };
    return { type: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call] } };
  } };
  return { input, mockModel, mockOutput, analyzeOptions: { maxInputChars: 12000 },
    readRelated: async (): Promise<RelatedResult[]> => { throw new Error('Local evidence fixture must not fetch pages.'); },
    expectations: { requiredCitations: answer.findings[0].citations.map(({ documentId, paragraphId }) => ({ documentId, paragraphId })),
      requiresMissingClauseGap: false, reviewChecklist: scenario.reviewChecklist },
  };
}
