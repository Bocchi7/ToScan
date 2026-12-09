import { withTrace, trace, tracing } from '../diagnostics.ts';
import { toolArguments, toolSummary } from './trace-tools.ts';
import config from '../../config/default.json' with { type: 'json' };
import type { Analyze } from './contracts.ts';
import { AnalysisContinuation, AnalysisError } from './errors.ts';
import type { ModelClient, ModelMessage, ModelResult } from './model.ts';
import { buildPrompt, buildRepairFeedback, collectMaterials, fitEvidence } from './prompt.ts';
import { createToolExecutor, analysisTools } from './tools.ts';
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

  return async (input, tools) => withTrace('analysis', async () => {
    let phase = 'context';
    let modelCall = 0;
    let toolRounds = 0;
    trace('analysis.start', { maxInputChars, maxToolRounds, materialCount: collectMaterials(input).length, historyTurns: input.history.length });
    try {
      tools.signal.throwIfAborted();
      const prompt = buildPrompt(input, maxInputChars);
      const messages: ModelMessage[] = [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ];
      const execute = createToolExecutor(collectMaterials(input), tools);
      const seenCallIds = new Set<string>();
      let repairing = false;
      while (true) {
        tools.signal.throwIfAborted();
        const allowTools = !repairing && toolRounds < maxToolRounds;
        // Include protocol framing, tool schemas, reasoning, and all tool results.
        // This remains a character guard, not a model-specific token counter.
        phase = 'context';
        const requestSize = (messages: ModelMessage[]) => JSON.stringify({ messages, ...(allowTools ? { tools: analysisTools } : {}) }).length;
        const view = fitEvidence(messages, input.question, maxInputChars, requestSize);
        if (tracing()) trace('context.prepared', { modelCall: modelCall + 1, beforeChars: requestSize(messages),
          afterChars: requestSize(view), maxInputChars, messageCount: view.length });
        phase = 'model';
        modelCall++;
        const modelStarted = performance.now();
        trace('model.start', { modelCall, toolRounds, allowTools, repairing });
        let result: ModelResult;
        try {
          result = await withCancellation(tools.signal, () => model.generate({ messages: [...view], allowTools, signal: tools.signal }));
        } catch (error) {
          trace('model.error', { modelCall, durationMs: Math.round(performance.now() - modelStarted),
            code: tools.signal.aborted ? 'CANCELLED_BY_HOST' : error instanceof AnalysisError ? error.code : 'MODEL_REQUEST_FAILED' });
          tools.signal.throwIfAborted();
          if (error instanceof AnalysisError) throw error;
          throw new AnalysisError('MODEL_REQUEST_FAILED', '模型调用失败。');
        }
        trace('model.end', { modelCall, durationMs: Math.round(performance.now() - modelStarted), resultType: result.type,
          contentChars: result.message.content?.length ?? 0, reasoningChars: result.message.reasoning_content?.length ?? 0 });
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
          phase = 'tools';
          const toolsStarted = performance.now();
          for (const call of calls) trace('tool.start', { modelCall, toolRound: toolRounds + 1,
            callId: call.id.slice(0, 128), tool: call.function.name.slice(0, 64), arguments: toolArguments(call) });
          let replies: ModelMessage[];
          try { replies = await withCancellation(tools.signal, () => execute(calls)); }
          catch (error) {
            trace(error instanceof AnalysisContinuation ? 'tools.pause' : 'tools.error', { modelCall,
              durationMs: Math.round(performance.now() - toolsStarted), code: tools.signal.aborted ? 'CANCELLED_BY_HOST'
                : error instanceof AnalysisContinuation ? 'BROWSER_READ_NEEDED' : 'TOOL_EXECUTION_FAILED' });
            throw error;
          }
          replies.forEach((reply, index) => trace('tool.end', { modelCall, toolRound: toolRounds + 1,
            callId: calls[index].id.slice(0, 128), tool: calls[index].function.name.slice(0, 64),
            batchDurationMs: Math.round(performance.now() - toolsStarted), resultChars: reply.content?.length ?? 0,
            ...toolSummary(reply.content!) }));
          messages.push(...replies);
          tools.signal.throwIfAborted();
          toolRounds++;
          if (toolRounds === maxToolRounds) {
            messages.push({ role: 'user', content: '工具调用轮次已用尽。请只根据已有材料和工具结果返回完整 DraftAnswer JSON；无法确认的事项写入 gaps，不得声称已读取失败或未提供的材料。' });
          }
          continue;
        }
        phase = 'validation';
        try {
          const draft = parseDraftAnswer(result.message.content);
          trace('analysis.end', { modelCalls: modelCall, toolRounds, findings: draft.findings.length, gaps: draft.gaps.length });
          return draft;
        } catch (error) {
          if (!(error instanceof AnalysisError) || error.code !== 'INVALID_DRAFT' || repairing) throw error;
          messages.push(message, { role: 'user', content: buildRepairFeedback(error.message) });
          repairing = true;
          trace('validation.repair', { modelCall, code: 'INVALID_DRAFT' });
        }
      }
    } catch (error) {
      trace(error instanceof AnalysisContinuation ? 'analysis.pause' : 'analysis.error', { phase, modelCall, toolRounds,
        code: tools.signal.aborted ? 'CANCELLED_BY_HOST' : error instanceof AnalysisError ? error.code
          : error instanceof AnalysisContinuation ? 'BROWSER_READ_NEEDED' : 'UNEXPECTED_ERROR' });
      throw error;
    }
  });
}

export { AnalysisError } from './errors.ts';
export { createChatModel, createModelFromEnv } from './model.ts';
