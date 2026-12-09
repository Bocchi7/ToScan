import { loadLocalReadFixture } from './local-read.ts';
import type { AnalysisInput, Material, RelatedResult } from '../contracts.ts';
import materials from './illustration-license/materials.json' with { type: 'json' };
import completeInput from './illustration-license/input.json' with { type: 'json' };
import missingInput from './illustration-license/input-missing.json' with { type: 'json' };
import relatedInput from './illustration-license/input-related.json' with { type: 'json' };
import relatedResults from './illustration-license/related-results.json' with { type: 'json' };
import type { ModelClient } from '../model.ts';
import completeAnswer from './illustration-license/mock-answer.json' with { type: 'json' };
import missingAnswer from './illustration-license/mock-answer-missing.json' with { type: 'json' };
import expectations from './illustration-license/expectations.json' with { type: 'json' };

export type FixtureName = 'complete' | 'missing' | 'related' | 'local-read';

/** IDs in fixture input files reference materials.json, not production HTTP fields. */
export function loadFixture(name: FixtureName) {
  if (name === 'local-read') return loadLocalReadFixture();
  const source = name === 'complete' ? completeInput : name === 'related' ? relatedInput : missingInput;
  const byId = new Map<string, Material>(materials.map(material => [material.document.id, material]));
  const getMaterial = (id: string): Material => {
    const material = byId.get(id);
    if (!material) throw new Error(`Unknown fixture material: ${id}`);
    return structuredClone(material);
  };
  const input: AnalysisInput = {
    question: source.question,
    history: structuredClone(source.history),
    knownMaterials: source.knownMaterialIds.map(getMaterial),
    seedResults: source.seedMaterialIds.map(id => ({ ok: true, material: getMaterial(id) })),
  };
  const mockOutput = JSON.stringify(name === 'missing' ? missingAnswer : completeAnswer);
  const mockModel: ModelClient = {
    generate: async request => {
      request.signal.throwIfAborted();
      if (name !== 'complete' && request.allowTools && !request.messages.some(message => message.role === 'tool')) {
        return { type: 'tool_calls', message: {
          role: 'assistant', content: null,
          tool_calls: [{ id: 'fixture-read-c1', type: 'function', function: { name: 'readRelated', arguments: '{"candidateIds":["c1"]}' } }],
        } };
      }
      return { type: 'answer', message: { role: 'assistant', content: mockOutput } };
    },
  };
  const readRelated = async (candidateIds: string[]): Promise<RelatedResult[]> => candidateIds.map(candidateId => {
    const mapping: Record<string, { materialId: string } | { url: string; code: 'FETCH_FAILED' }> = relatedResults[name] as Record<string, { materialId: string } | { url: string; code: 'FETCH_FAILED' }>;
    const result = mapping[candidateId];
    if (!result) return { candidateId, code: 'UNKNOWN_CANDIDATE' };
    return { candidateId, result: 'materialId' in result
      ? { ok: true, material: getMaterial(result.materialId) }
      : { ok: false, url: result.url, code: result.code } };
  });
  return {
    input, mockModel, readRelated, analyzeOptions: {},
    mockOutput,
    expectations: structuredClone(expectations[name]),
  };
}
