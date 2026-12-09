import type { ModelToolCall } from './model.ts';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function toolArguments(call: ModelToolCall): Record<string, unknown> {
  let args: unknown;
  try { args = JSON.parse(call.function.arguments); } catch { return { invalidJson: true }; }
  if (!object(args)) return { invalidArguments: true };
  const names = call.function.name === 'searchMaterial' ? ['documentId', 'keywords', 'limit']
    : call.function.name === 'readParagraphs' ? ['documentId', 'startParagraphId', 'endParagraphId']
    : call.function.name === 'readRelated' ? ['candidateIds'] : [];
  const safe: Record<string, unknown> = {};
  for (const name of names) {
    const value = args[name];
    if (typeof value === 'string') safe[name] = value.slice(0, 256);
    else if (typeof value === 'number' && Number.isFinite(value)) safe[name] = value;
    else if (Array.isArray(value)) safe[name] = value.slice(0, 10).filter(v => typeof v === 'string').map(v => v.slice(0, 100));
  }
  return safe;
}

export function toolSummary(content: string): Record<string, unknown> {
  const body: unknown = JSON.parse(content);
  if (!object(body)) return {};
  const errors = new Set(['UNKNOWN_TOOL', 'INVALID_TOOL_ARGUMENTS', 'UNKNOWN_DOCUMENT', 'UNKNOWN_PARAGRAPH', 'INVALID_PARAGRAPH_RANGE', 'TOOL_RESULT_TOO_LARGE']);
  if (object(body.error)) return { errorCode: errors.has(String(body.error.code)) ? body.error.code : 'TOOL_ERROR' };
  if (body.kind === 'searchMaterial') return { matchCount: Array.isArray(body.matches) ? body.matches.length : 0,
    totalMatches: body.totalMatches, hasMore: body.hasMore };
  if (body.kind === 'readParagraphs') return { paragraphCount: Array.isArray(body.paragraphs) ? body.paragraphs.length : 0 };
  const results = Array.isArray(body.results) ? body.results : [];
  return { resultCount: results.length, successCount: results.filter(r => object(r) && object(r.result) && r.result.ok === true).length };
}
