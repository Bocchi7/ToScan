import type { Material, RelatedResult } from './contracts.ts';
import type { ModelMessage } from './model.ts';
import { AnalysisError } from './errors.ts';

type Paragraph = Material['document']['paragraphs'][number];
type Payload = {
  materials?: Material[];
  results?: RelatedResult[];
  kind?: string;
  documentId?: string;
  paragraphs?: Paragraph[];
  matches?: Array<{ documentId: string; paragraphId: string; excerpt?: string; excerptOmitted?: boolean }>;
  excerptNotice?: string;
  omittedParagraphIds?: string[];
};
type Block = {
  messageIndex: number;
  documentId: string;
  explicit: boolean;
  protected: boolean;
  original: Paragraph[];
  selected: Set<number>;
  assign: (paragraphs: Paragraph[]) => void;
  payload: Payload;
};
const notice = '部分正文已移出当前上下文或在其他消息中去重。完整快照仍可搜索、读取；不能据此认定未展示部分没有规定。';
const key = (documentId: string, paragraphId: string) => JSON.stringify([documentId, paragraphId]);

/** Full history is retained by the loop; only this request's evidence view is changed.
 * Never prune assistant reasoning, call IDs, failures or the user's question/history.
 */
export function fitEvidence(messages: ModelMessage[], question: string, limit: number,
  requestSize: (view: ModelMessage[]) => number): ModelMessage[] {
  const view = messages.map(message => ({ ...message }));
  const bodies = new Map<number, Payload>();
  const blocks: Block[] = [];
  let lastToolBatch = -1;
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.tool_calls?.length) lastToolBatch = index;
  });
  for (const [index, message] of view.entries()) {
    if (index !== 1 && message.role !== 'tool') continue;
    const body: Payload = JSON.parse(message.content!);
    bodies.set(index, body);
    const add = (documentId: string, paragraphs: Paragraph[], explicit: boolean, assign: Block['assign']) => {
      blocks.push({ messageIndex: index, documentId, explicit,
        protected: explicit && index > lastToolBatch, original: paragraphs,
        selected: new Set(paragraphs.map((_, i) => i)), assign, payload: body });
    };
    for (const material of body.materials ?? []) {
      add(material.document.id, material.document.paragraphs, false, ps => { material.document.paragraphs = ps; });
    }
    for (const entry of body.results ?? []) {
      if ('result' in entry && entry.result.ok) {
        const document = entry.result.material.document;
        add(document.id, document.paragraphs, false, ps => { document.paragraphs = ps; });
      }
    }
    if (body.kind === 'readParagraphs' && body.documentId && body.paragraphs) {
      add(body.documentId, body.paragraphs, true, ps => { body.paragraphs = ps; });
    }
  }
  // Keep a paragraph once, preferring an explicit read, then its most recent occurrence.
  const owners = new Map<string, Block>();
  for (const block of [...blocks].sort((a, b) => Number(b.explicit) - Number(a.explicit) || b.messageIndex - a.messageIndex)) {
    block.original.forEach((p, i) => {
      const id = key(block.documentId, p.id);
      if (owners.has(id)) block.selected.delete(i);
      else owners.set(id, block);
    });
  }
  const sync = () => {
    const retained = new Set<string>();
    for (const block of blocks) {
      block.assign(block.original.filter((p, i) => {
        if (!block.selected.has(i)) return false;
        retained.add(key(block.documentId, p.id));
        return true;
      }));
      if (block.selected.size < block.original.length) {
        block.payload.excerptNotice = notice;
        if (block.explicit) block.payload.omittedParagraphIds = block.original.filter((_, i) => !block.selected.has(i)).map(p => p.id);
      }
    }
    for (const [index, body] of bodies) {
      // Search identifiers and counts remain available even after their excerpts are removed.
      for (const match of body.matches ?? []) {
        if (retained.has(key(match.documentId, match.paragraphId))) {
          delete match.excerpt;
          match.excerptOmitted = true;
        }
      }
      view[index].content = JSON.stringify(body);
    }
  };
  sync();
  if (requestSize(view) <= limit) return view;

  // Search snippets are disposable before whole original paragraphs.
  for (const body of bodies.values()) {
    for (const match of body.matches ?? []) {
      delete match.excerpt;
      match.excerptOmitted = true;
    }
  }
  sync();
  if (requestSize(view) <= limit) return view;

  const terms = [...new Set(question.toLowerCase().match(/[a-z0-9]{3,}|[\u3400-\u9fff]{2}/gu) ?? [])];
  const optional = blocks.flatMap(block => [...block.selected].flatMap(index => {
    if (block.protected) return [];
    const paragraph = block.original[index];
    const text = ((paragraph.section ?? '') + '\n' + paragraph.text).toLowerCase();
    return [{ block, index, score: terms.filter(term => text.includes(term)).length }];
  }));
  // Remove expendable evidence first. Explicit reads outrank automatic excerpts;
  // question relevance outranks recency within each category.
  optional.sort((a, b) => Number(a.block.explicit) - Number(b.block.explicit)
    || a.score - b.score || a.block.messageIndex - b.block.messageIndex || b.index - a.index);
  let size = requestSize(view);
  for (const item of optional) {
    item.block.selected.delete(item.index);
    // Cost in the outer request JSON, including escapes in message.content.
    const cost = JSON.stringify(JSON.stringify(item.block.original[item.index])).length - 2;
    size -= cost;
    // Recompute at checkpoints: notices also take space, and estimators may differ.
    if (size <= limit) {
      sync();
      size = requestSize(view);
      if (size <= limit) return view;
    }
  }
  sync();
  if (requestSize(view) > limit) {
    throw new AnalysisError('INPUT_TOO_LONG', '问题、必要消息和最新补读原文超过输入预算，请缩小材料或读取范围。');
  }
  return view;
}
