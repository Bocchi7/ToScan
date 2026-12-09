import { z } from 'zod';
import type { ChatCompletionTool } from 'openai/resources/chat/completions';
import type { Material } from './contracts.ts';

const id = z.string().min(1).max(256).refine(value => !!value.trim());
export const searchArguments = z.strictObject({
  documentId: id.optional(),
  keywords: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
  limit: z.number().int().min(1).max(10).default(5),
});
export const readArguments = z.strictObject({
  documentId: id, startParagraphId: id, endParagraphId: id.optional(),
});
export const maxReadParagraphs = 20;
export const maxReadChars = 12000;

export const materialTools: ChatCompletionTool[] = [{
  type: 'function', function: {
    name: 'searchMaterial',
    description: '搜索已取得协议的完整正文和章节标题，包括未展示的段落。提供明确关键词；省略 documentId 搜索全部材料。无命中不表示协议没有规定。返回摘录和相邻段落 ID；使用 readParagraphs 查看完整条件。',
    parameters: { type: 'object', properties: {
      documentId: { type: 'string', minLength: 1, maxLength: 256 },
      keywords: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 100 }, minItems: 1, maxItems: 10 },
      limit: { type: 'integer', minimum: 1, maximum: 10 },
    }, required: ['keywords'], additionalProperties: false },
  },
}, {
  type: 'function', function: {
    name: 'readParagraphs',
    description: '从完整快照读取连续原文（包含两端）。使用材料或搜索结果中的精确 ID；省略 endParagraphId 只读一段。最多 20 段、12000 个 JSON 字符，超限请缩小范围。',
    parameters: { type: 'object', properties: {
      documentId: { type: 'string', minLength: 1, maxLength: 256 },
      startParagraphId: { type: 'string', minLength: 1, maxLength: 256 },
      endParagraphId: { type: 'string', minLength: 1, maxLength: 256 },
    }, required: ['documentId', 'startParagraphId'], additionalProperties: false },
  },
}];

export function searchMaterial(documents: Map<string, Material>, args: z.infer<typeof searchArguments>) {
  if (args.documentId && !documents.has(args.documentId)) return { error: { code: 'UNKNOWN_DOCUMENT', message: '请使用材料目录中的文档 ID。' } };
  const terms = [...new Set(args.keywords.map(word => word.toLowerCase()))];
  const sources = args.documentId ? [documents.get(args.documentId)!] : [...documents.values()];
  const hits = sources.flatMap(({ document }) => document.paragraphs.flatMap((p, index, all) => {
    const text = p.text.toLowerCase();
    const heading = (p.section ?? '').toLowerCase();
    const score = terms.filter(word => text.includes(word) || heading.includes(word)).length;
    if (!score) return [];
    const positions = terms.map(word => text.indexOf(word)).filter(offset => offset >= 0);
    const start = Math.max(0, (positions.length ? Math.min(...positions) : 0) - 100);
    return [{ documentId: document.id, paragraphId: p.id, section: p.section, score,
      excerpt: p.text.slice(start, start + 500), excerptStart: start,
      excerptTruncated: start > 0 || p.text.length > start + 500,
      previousParagraphId: all[index - 1]?.id ?? null, nextParagraphId: all[index + 1]?.id ?? null }];
  }));
  hits.sort((a, b) => b.score - a.score);
  // Stable sort keeps document/paragraph order for equal scores. Bound the entire payload too.
  const matches: typeof hits = [];
  for (const hit of hits.slice(0, args.limit)) {
    if (JSON.stringify([...matches, hit]).length > 10000) break;
    matches.push(hit);
  }
  return { kind: 'searchMaterial' as const, keywords: args.keywords, documentId: args.documentId,
    totalMatches: hits.length, hasMore: hits.length > matches.length, matches,
    notice: hits.length ? '摘录仅用于定位；判断条件和例外请读取完整段落。' : '本次关键词未命中，不证明没有相关条款。可换词或读取已知章节。' };
}

export function readParagraphs(documents: Map<string, Material>, args: z.infer<typeof readArguments>) {
  const material = documents.get(args.documentId);
  if (!material) return { error: { code: 'UNKNOWN_DOCUMENT', message: '请使用材料目录中的文档 ID。' } };
  const all = material.document.paragraphs;
  const start = all.findIndex(p => p.id === args.startParagraphId);
  const end = all.findIndex(p => p.id === (args.endParagraphId ?? args.startParagraphId));
  if (start < 0 || end < 0) return { error: { code: 'UNKNOWN_PARAGRAPH', message: '请使用搜索结果或已展示原文中的段落 ID。' } };
  if (end < start) return { error: { code: 'INVALID_PARAGRAPH_RANGE', message: '结束段落位于起始段落之前。' } };
  const paragraphs = all.slice(start, end + 1);
  if (paragraphs.length > maxReadParagraphs || JSON.stringify(paragraphs).length > maxReadChars) {
    return { error: { code: 'TOOL_RESULT_TOO_LARGE', message: paragraphs.length === 1
      ? '该单段原文超过读取上限，无法完整返回。请说明证据缺口，不要把搜索摘录当作完整条款。'
      : '范围过大，请缩小读取范围；本次未返回任何正文。', maxParagraphs: maxReadParagraphs, maxChars: maxReadChars } };
  }
  return { kind: 'readParagraphs' as const, documentId: args.documentId,
    startParagraphId: all[start].id, endParagraphId: all[end].id, paragraphs,
    previousParagraphId: all[start - 1]?.id ?? null, nextParagraphId: all[end + 1]?.id ?? null };
}
