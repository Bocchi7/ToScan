import { z } from 'zod';
import type { ChatCompletionTool } from 'openai/resources/chat/completions';
import type { AnalysisTools, Material, RelatedResult } from './contracts.ts';
import type { ModelMessage, ModelToolCall } from './model.ts';
import { AnalysisContinuation, AnalysisError } from './errors.ts';
import { materialTools, searchArguments, readArguments, searchMaterial, readParagraphs } from './material-tools.ts';

const argumentsSchema = z.strictObject({
  candidateIds: z.array(z.string().refine(id => id.trim().length > 0)).min(1),
});

export const readRelatedTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'readRelated',
    description: '读取关联协议。只能使用已提供材料的 candidates 中的精确 ID；可一次提交多个 ID。返回正文或读取失败原因。',
    parameters: {
      type: 'object',
      properties: { candidateIds: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      required: ['candidateIds'], additionalProperties: false,
    },
  },
};

export const analysisTools: ChatCompletionTool[] = [readRelatedTool, ...materialTools];

/** Per-analysis state only; Carol remains authoritative for fetch policy and budgets. */
export function createToolExecutor(materials: Material[], tools: AnalysisTools) {
  const documents = new Map<string, Material>();
  const candidates = new Map<string, string>();
  const labels = new Map<string, string>();
  const cache = new Map<string, RelatedResult>();
  let exhausted = false;
  const remember = (material: Material): Material => {
    const first = documents.get(material.document.id);
    if (first) return first;
    const snapshot = structuredClone(material);
    documents.set(snapshot.document.id, snapshot);
    for (const candidate of snapshot.candidates) {
      if (!candidates.has(candidate.id)) {
        candidates.set(candidate.id, candidate.url);
        labels.set(candidate.id, candidate.label);
      }
    }
    return snapshot;
  };
  materials.forEach(remember);

  return async (calls: ModelToolCall[]): Promise<ModelMessage[]> => {
    tools.signal.throwIfAborted();
    const parsed = calls.map(call => {
      let args: unknown;
      try { args = JSON.parse(call.function.arguments); } catch { /* Report invalid JSON as a tool result. */ }
      if (call.function.name === 'searchMaterial') {
        const result = searchArguments.safeParse(args);
        return result.success ? { search: result.data } : { error: { code: 'INVALID_TOOL_ARGUMENTS', message: 'searchMaterial 需要非空 keywords 数组；documentId 可省略，limit 为 1–10。' } };
      }
      if (call.function.name === 'readParagraphs') {
        const result = readArguments.safeParse(args);
        return result.success ? { read: result.data } : { error: { code: 'INVALID_TOOL_ARGUMENTS', message: 'readParagraphs 需要 documentId、startParagraphId，可选 endParagraphId。' } };
      }
      if (call.function.name !== 'readRelated') return { error: { code: 'UNKNOWN_TOOL', message: '支持 readRelated、searchMaterial、readParagraphs。' } };
      const result = argumentsSchema.safeParse(args);
      if (!result.success) {
        return { error: { code: 'INVALID_TOOL_ARGUMENTS', message: '参数必须是 {"candidateIds":["已提供的候选ID"]}，数组不能为空，不接受其他字段。' } };
      }
      return { ids: [...new Set(result.data.candidateIds)] };
    });
    const requested = [...new Set(parsed.flatMap(item => item.ids ?? []))];
    // Reuse an already supplied document without spending Carol's read budget.
    for (const id of requested) {
      const url = candidates.get(id);
      // A projected URL can represent several distinct signed documents.
      const material = url && !tools.resolveById ? [...documents.values()].find(item => item.document.url === url) : undefined;
      if (!cache.has(id) && material) cache.set(id, { candidateId: id, result: { ok: true, material } });
    }
    const pending = requested.filter(id => candidates.has(id) && !cache.has(id));
    if (exhausted) {
      for (const id of pending) cache.set(id, { candidateId: id, code: 'BUDGET_EXHAUSTED' });
    }
    if (pending.length && !exhausted) {
      let results: RelatedResult[];
      try {
        results = await tools.readRelated(pending);
      } catch (error) {
        tools.signal.throwIfAborted();
        if (error instanceof AnalysisContinuation) throw error;
        throw new AnalysisError('TOOL_EXECUTION_FAILED', '关联材料读取工具执行失败。');
      }
      tools.signal.throwIfAborted();
      if (results.length !== pending.length || new Set(results.map(result => result.candidateId)).size !== pending.length
        || results.some(result => !pending.includes(result.candidateId))) {
        throw new AnalysisError('TOOL_EXECUTION_FAILED', '关联材料读取结果与请求的候选 ID 不匹配。');
      }
      for (const item of results) {
        const result = structuredClone(item);
        if ('code' in result && result.code === 'BUDGET_EXHAUSTED') exhausted = true;
        if ('result' in result && result.result.ok) result.result.material = remember(result.result.material);
        cache.set(result.candidateId, result);
      }
    }
    return calls.map((call, index) => {
      const item = parsed[index];
      tools.signal.throwIfAborted();
      const content = item.error ? { error: item.error } : item.search ? searchMaterial(documents, item.search)
        : item.read ? readParagraphs(documents, item.read) : {
        materialCatalog: [...new Set(item.ids!.flatMap(id => {
          const result = cache.get(id);
          return result && 'result' in result && result.result.ok ? [result.result.material.document.id] : [];
        }))].map(id => {
          const document = documents.get(id)!.document;
          return { documentId: id, title: document.title, paragraphCount: document.paragraphs.length,
            firstParagraphId: document.paragraphs[0]?.id, lastParagraphId: document.paragraphs.at(-1)?.id };
        }),
        results: item.ids!.map(id => {
          const result = cache.get(id);
          return result ? { ...result, linkLabel: labels.get(id) } : { candidateId: id, code: 'UNKNOWN_CANDIDATE' };
        }),
      };
      return { role: 'tool', tool_call_id: call.id, content: JSON.stringify(content) };
    });
  };
}
