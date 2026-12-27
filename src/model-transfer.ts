import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelTransfer, Paragraph } from './contracts.ts';
import type { Material, RelatedResult } from './analysis/contracts.ts';

const active = new AsyncLocalStorage<TransferLog>();

// One incoming HTTP request. Only IDs and counters survive the fetch call.
export class TransferLog {
  calls: ModelTransfer[] = [];
  private excerpts = new Map<string, [number, number][]>();
  paragraphs = new Map<string, Set<string>>();

  run<T>(fn: () => T) { return active.run(this, fn); }

  includesQuote(documentId: string, paragraphId: string, text: string, quote: string) {
    // Injected non-SDK analyzers are checked against their projected input.
    if (!this.calls.length) return true;
    if (this.paragraphs.get(documentId)?.has(paragraphId)) return true;
    const spans = this.excerpts.get(JSON.stringify([documentId, paragraphId]));
    return !!spans?.some(([start, end]) => text.slice(start, end).includes(quote));
  }

  count(id: string) {
    if (!this.calls.length || this.calls.some(call => !call.input)) return null;
    return this.paragraphs.get(id)?.size ?? 0;
  }

  inspect(body: string): ModelTransfer['input'] {
    const seen = new Map<string, Set<string>>();
    function add(id: string, paragraphs: Paragraph[]) {
      const set = seen.get(id) ?? new Set<string>();
      for (const p of paragraphs) set.add(p.id);
      seen.set(id, set);
    }
    function material(m: Material) { add(m.document.id, m.document.paragraphs); }
    const data: { messages: { role: string; content: string }[] } = JSON.parse(body);
    const first = JSON.parse(data.messages[1].content);
    first.materials.forEach(material);
    let toolMessages = 0;
    let searchSnippets = 0;
    for (const message of data.messages) {
      if (message.role !== 'tool') continue;
      toolMessages++;
      const output = JSON.parse(message.content);
      for (const item of (output.results ?? []) as RelatedResult[]) {
        if ('result' in item && item.result.ok) material(item.result.material);
      }
      if (output.kind === 'readParagraphs') add(output.documentId, output.paragraphs);
      if (output.kind === 'searchMaterial') {
        for (const match of output.matches) {
          if (!match.excerpt) continue;
          searchSnippets++;
          if (!Number.isSafeInteger(match.excerptStart) || match.excerptStart < 0) continue;
          const key = JSON.stringify([match.documentId, match.paragraphId]);
          const spans = this.excerpts.get(key) ?? [];
          spans.push([match.excerptStart, match.excerptStart + match.excerpt.length]);
          this.excerpts.set(key, spans);
        }
      }
    }
    const documents: { documentId: string; paragraphs: number }[] = [];
    for (const [documentId, ids] of seen) {
      const all = this.paragraphs.get(documentId) ?? new Set<string>();
      ids.forEach(id => all.add(id));
      this.paragraphs.set(documentId, all);
      documents.push({ documentId, paragraphs: ids.size });
    }
    return { questionChars: first.question.length, historyTurns: first.history.length, toolMessages, searchSnippets, documents };
  }
}

// Observe the SDK's serialized body after excerpt selection and repair.
// A fetch attempt is not proof that the provider received or retained it.
export function observeModelFetch(fetcher: typeof fetch, origin: string, model: string): typeof fetch {
  return async (input, init) => {
    const log = active.getStore();
    if (!log) return fetcher(input, init);
    const call: ModelTransfer = { origin, model, status: 'pending', bytes: null, input: null };
    log.calls.push(call);
    if (typeof init?.body === 'string') {
      call.bytes = Buffer.byteLength(init.body);
      try { call.input = log.inspect(init.body); } catch { /* Unknown SDK format. Leave counters unavailable. */ }
    }
    try {
      const response = await fetcher(input, init);
      call.status = response.ok ? 'http-ok' : 'http-error';
      return response;
    } catch (error) {
      call.status = 'transport-error';
      throw error;
    }
  };
}
