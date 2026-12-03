import config from '../../config/default.json' with { type: 'json' };
import type { Analyze } from './contracts.ts';
import { AnalysisError } from './errors.ts';
import type { ModelClient, ModelMessage, ModelResult } from './model.ts';
import { buildPrompt, buildRepairFeedback, collectMaterials } from './prompt.ts';
import { createToolExecutor, readRelatedTool } from './tools.ts';
import { parseDraftAnswer } from './validation.ts';

export interface AnalyzeOptions {
  maxInputChars?: number;
  maxOutputChars?: number;
  maxToolRounds?: number;
}

/** Stop waiting promptly even if an injected dependency ignores the signal. */
function withCancellation<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve().then(() => { signal.throwIfAborted(); return work(); }).then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); },
    );
  });
}

export function createAnalyze(model: ModelClient, options: AnalyzeOptions = {}): Analyze {
  const maxInputChars = options.maxInputChars ?? config.analysis.maxInputChars;
  const maxOutputChars = options.maxOutputChars ?? config.analysis.maxOutputChars;
  const maxToolRounds = options.maxToolRounds ?? config.analysis.maxToolRounds;
  if (![maxInputChars, maxOutputChars].every(value => Number.isSafeInteger(value) && value > 0)
    || !Number.isSafeInteger(maxToolRounds) || maxToolRounds < 0) {
    throw new AnalysisError('INVALID_CONFIG', '分析长度限制必须是正整数，工具轮次必须是非负整数。');
  }

  return async (input, tools) => {
    tools.signal.throwIfAborted();
    const prompt = buildPrompt(input, maxInputChars);
    const messages: ModelMessage[] = [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ];
    const execute = createToolExecutor(collectMaterials(input), tools);
    const seenCallIds = new Set<string>();
    let toolRounds = 0;
    let repairing = false;
    while (true) {
      tools.signal.throwIfAborted();
      const allowTools = !repairing && toolRounds < maxToolRounds;
      // Include protocol framing, tool schemas, reasoning, and all tool results.
      // This remains a character guard, not a model-specific token counter.
      if (JSON.stringify({ messages, ...(allowTools ? { tools: [readRelatedTool] } : {}) }).length > maxInputChars) {
        throw new AnalysisError('INPUT_TOO_LONG', '模型请求上下文超过长度限制，未继续调用模型。');
      }
      let result: ModelResult;
      try {
        result = await withCancellation(tools.signal, () => model.generate({ messages: [...messages], allowTools, signal: tools.signal }));
      } catch (error) {
        tools.signal.throwIfAborted();
        if (error instanceof AnalysisError) throw error;
        throw new AnalysisError('MODEL_REQUEST_FAILED', '模型调用失败。');
      }
      tools.signal.throwIfAborted();
      const message = result.message;
      if ((message.content?.length ?? 0) + (message.tool_calls ? JSON.stringify(message.tool_calls).length : 0) > maxOutputChars) {
        throw new AnalysisError('MODEL_RESPONSE_INVALID', '模型答案或工具请求超过输出长度限制。');
      }
      if (result.type === 'tool_calls') {
        const calls = result.message.tool_calls;
        if (!allowTools || !calls.length || calls.some(call => seenCallIds.has(call.id))
          || new Set(calls.map(call => call.id)).size !== calls.length) {
          throw new AnalysisError('MODEL_RESPONSE_INVALID', '模型在工具关闭后请求了工具，或返回了无效的工具调用 ID。');
        }
        calls.forEach(call => seenCallIds.add(call.id));
        messages.push(message);
        messages.push(...await withCancellation(tools.signal, () => execute(calls)));
        tools.signal.throwIfAborted();
        toolRounds++;
        if (toolRounds === maxToolRounds) {
          messages.push({ role: 'user', content: '工具调用轮次已用尽。请只根据已有材料和工具结果返回完整 DraftAnswer JSON；无法确认的事项写入 gaps，不得声称已读取失败或未提供的材料。' });
        }
        continue;
      }
      try {
        return parseDraftAnswer(result.message.content);
      } catch (error) {
        if (!(error instanceof AnalysisError) || error.code !== 'INVALID_DRAFT' || repairing) throw error;
        messages.push(message, { role: 'user', content: buildRepairFeedback(error.message) });
        repairing = true;
      }
    }
  };
}

export { AnalysisError } from './errors.ts';
export { createChatModel, createModelFromEnv } from './model.ts';
