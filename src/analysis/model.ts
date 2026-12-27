import { trace } from '../diagnostics.ts';
import OpenAI from 'openai';
import { observeModelFetch } from '../model-transfer.ts';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import defaults from '../../config/default.json' with { type: 'json' };
import { AnalysisError } from './errors.ts';
import { analysisTools } from './tools.ts';
import { reasoningEfforts, supportsDeepSeekThinking } from '../contracts.ts';

export interface ModelToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface AssistantMessage {
  role: 'assistant';
  content: string | null;
  reasoning_content?: string;
  tool_calls?: ModelToolCall[];
}

export type ModelMessage =
  | { role: 'system' | 'user'; content: string }
  | AssistantMessage
  | { role: 'tool'; tool_call_id: string; content: string };

export type ModelResult =
  | { type: 'answer'; message: AssistantMessage & { content: string } }
  | { type: 'tool_calls'; message: AssistantMessage & { tool_calls: ModelToolCall[] } };

export interface ModelInput {
  messages: ModelMessage[];
  allowTools: boolean;
  signal: AbortSignal;
}

export interface ModelClient {
  generate(input: ModelInput): Promise<ModelResult>;
}

type ReasoningEffort = typeof reasoningEfforts[number];

function isReasoningEffort(value: string): value is ReasoningEffort {
  return reasoningEfforts.some(effort => effort === value);
}

export interface ChatModelOptions {
  provider?: 'deepseek';
  apiFormat?: 'openai-chat';
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxCompletionTokens?: number;
  thinking?: 'enabled' | 'disabled';
  reasoningEffort?: ReasoningEffort;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isToolCall(value: unknown): value is ModelToolCall {
  return record(value) && typeof value.id === 'string' && value.id.trim().length > 0
    && value.type === 'function' && record(value.function)
    && typeof value.function.name === 'string' && value.function.name.trim().length > 0
    && typeof value.function.arguments === 'string';
}

/** SDK handles transport. Each generate() makes at most one HTTP request. */
export function createChatModel(options: ChatModelOptions, fetcher: typeof fetch = fetch): ModelClient {
  const timeoutMs = options.timeoutMs ?? defaults.analysis.modelTimeoutMs;
  const maxCompletionTokens = options.maxCompletionTokens;
  const provider = options.provider ?? 'deepseek';
  // SDK compatibility alone does not mean a model has been adapted.
  if (options.apiFormat !== 'openai-chat' && (provider !== 'deepseek' ||
      !['deepseek-flash', 'deepseek-v4.1-flash'].includes(options.model))) {
    throw new AnalysisError('INVALID_CONFIG', '当前仅支持 deepseek / deepseek-flash，未发送模型请求。');
  }
  let baseUrl: URL;
  try {
    baseUrl = new URL(options.baseUrl);
  } catch {
    throw new AnalysisError('INVALID_CONFIG', '模型服务地址必须是完整 HTTP(S) 地址。');
  }
  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash
    || !options.apiKey.trim() || !options.model.trim()
    || (options.thinking !== undefined && !['enabled', 'disabled'].includes(options.thinking))
    || (options.reasoningEffort !== undefined && !isReasoningEffort(options.reasoningEffort))
    || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0
    || (maxCompletionTokens !== undefined && (!Number.isSafeInteger(maxCompletionTokens) || maxCompletionTokens <= 0))
    || timeoutMs > 2_147_483_647) {
    throw new AnalysisError('INVALID_CONFIG', '模型地址、凭据、名称或调用参数无效。');
  }
  const client = new OpenAI({
    baseURL: baseUrl.href.replace(/\/+$/, ''),
    apiKey: options.apiKey,
    timeout: timeoutMs,
    maxRetries: 0, // Format repair belongs to analyze(), not hidden SDK retries.
    fetch: observeModelFetch(fetcher, baseUrl.origin, options.model),
    fetchOptions: { redirect: 'error' },
    logLevel: 'off',
  });
  const model = options.model;
  const deepSeekThinking = options.apiFormat === undefined || supportsDeepSeekThinking(model);
  const thinking = options.thinking ?? 'enabled';
  const reasoningEffort = options.reasoningEffort ?? 'high';

  return {
    async generate(input) {
      input.signal.throwIfAborted();
      // Enforce the deadline through response-body parsing as well as connection setup.
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
      // DeepSeek extends the OpenAI wire format; SDK types need not know this field.
      const request: ChatCompletionCreateParamsNonStreaming & { thinking?: { type: 'enabled' | 'disabled' } } = {
        model,
        messages: input.messages,
        response_format: { type: 'json_object' },
        stream: false,
        ...(input.allowTools ? { tools: analysisTools, tool_choice: 'auto' as const } : {}),
        ...(maxCompletionTokens !== undefined ? { max_tokens: maxCompletionTokens } : {}),
        ...(deepSeekThinking ? { thinking: { type: thinking },
          ...(thinking === 'enabled' ? { reasoning_effort: reasoningEffort } : {}) } : {}),
      };
      trace('model.config', { model, timeoutMs, thinking, ...(thinking === 'enabled' ? { reasoningEffort } : {}) });
      try {
        const payload: unknown = await client.chat.completions.create(request, { signal });
        signal.throwIfAborted();
        const choice = record(payload) && Array.isArray(payload.choices) ? payload.choices[0] : undefined;
        const message = record(choice) ? choice.message : undefined;
        const calls = record(message) ? message.tool_calls : undefined;
        const usage = record(payload) && record(payload.usage) ? payload.usage : undefined;
        const details = usage && record(usage.completion_tokens_details) ? usage.completion_tokens_details : undefined;
        const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
        trace('model.response', {
          finishReason: record(choice) && ['stop', 'length', 'tool_calls', 'content_filter', 'function_call'].includes(String(choice.finish_reason)) ? choice.finish_reason : 'unknown',
          promptTokens: numeric(usage?.prompt_tokens), completionTokens: numeric(usage?.completion_tokens),
          reasoningTokens: numeric(details?.reasoning_tokens), totalTokens: numeric(usage?.total_tokens),
        });
        const toolResponse = input.allowTools && record(choice) && choice.finish_reason === 'tool_calls'
          && Array.isArray(calls) && calls.length > 0 && calls.every(isToolCall)
          && new Set(calls.map(call => call.id)).size === calls.length;
        const answerResponse = record(choice) && choice.finish_reason === 'stop'
          && (calls === undefined || calls === null || (Array.isArray(calls) && calls.length === 0))
          && record(message) && typeof message.content === 'string' && message.content.trim().length > 0;
        if (!record(message) || message.refusal || message.function_call
          || (message.content != null && typeof message.content !== 'string')
          || (message.reasoning_content != null && typeof message.reasoning_content !== 'string')
          || (!toolResponse && !answerResponse)) {
          throw new AnalysisError('MODEL_RESPONSE_INVALID', '模型响应无效：可能被截断、拒答、缺少答案或包含非法工具调用。', {
            finishReason: record(choice) && typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
            rawContent: record(message) && typeof message.content === 'string' ? message.content : null,
            maxCompletionTokens: maxCompletionTokens ?? null,
            completionTokens: typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : null,
            reasoningTokens: typeof details?.reasoning_tokens === 'number' ? details.reasoning_tokens : null,
          });
        }
        // Keep reasoning with the assistant turn for DeepSeek tool-call continuation.
        const reasoning = deepSeekThinking && typeof message.reasoning_content === 'string'
          ? { reasoning_content: message.reasoning_content } : {};
        if (toolResponse) {
          return { type: 'tool_calls', message: {
            role: 'assistant', content: typeof message.content === 'string' ? message.content : null,
            ...reasoning, tool_calls: calls as ModelToolCall[],
          } };
        }
        return { type: 'answer', message: { role: 'assistant', content: message.content as string, ...reasoning } };
      } catch (error) {
        input.signal.throwIfAborted();
        if (signal.aborted || error instanceof OpenAI.APIConnectionTimeoutError) {
          trace('model.timeout', { source: 'model_request', timeoutMs });
          throw new AnalysisError('MODEL_TIMEOUT', '模型调用超时。');
        }
        if (error instanceof AnalysisError) throw error;
        if (error instanceof SyntaxError) {
          throw new AnalysisError('MODEL_RESPONSE_INVALID', '模型服务没有返回有效的 JSON 响应。');
        }
        // SDK errors can contain provider bodies; expose only a controlled message.
        const status = error instanceof OpenAI.APIError ? error.status : undefined;
        trace('model.transport_error', { code: 'MODEL_REQUEST_FAILED', status });
        throw new AnalysisError('MODEL_REQUEST_FAILED', status
          ? `模型服务请求失败（HTTP ${status}）。` : '无法完成模型请求。');
      }
    },
  };
}

export function createModelFromEnv(env: NodeJS.ProcessEnv = process.env): ModelClient {
  const provider = env.TOSCAN_MODEL_PROVIDER ?? 'deepseek';
  const thinking = env.TOSCAN_MODEL_THINKING;
  const effort = env.TOSCAN_MODEL_REASONING_EFFORT;
  if (provider !== 'deepseek') {
    throw new AnalysisError('INVALID_CONFIG', '当前仅支持 deepseek / deepseek-flash，未发送模型请求。');
  }
  if (thinking !== undefined && thinking !== 'enabled' && thinking !== 'disabled') {
    throw new AnalysisError('INVALID_CONFIG', 'TOSCAN_MODEL_THINKING 只支持 enabled 或 disabled。');
  }
  if (effort !== undefined && !isReasoningEffort(effort)) {
    throw new AnalysisError('INVALID_CONFIG', `TOSCAN_MODEL_REASONING_EFFORT 只支持 ${reasoningEfforts.join('、')}。`);
  }
  const numeric = (key: string): number | undefined => env[key] === undefined ? undefined : Number(env[key]);
  const outputLimit = env.TOSCAN_MODEL_MAX_COMPLETION_TOKENS?.trim();
  return createChatModel({
    provider,
    baseUrl: env.TOSCAN_MODEL_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: env.TOSCAN_MODEL_API_KEY || env.DEEPSEEK_API_KEY || '',
    model: env.TOSCAN_MODEL_NAME ?? 'deepseek-flash',
    timeoutMs: numeric('TOSCAN_MODEL_TIMEOUT_MS'),
    maxCompletionTokens: outputLimit ? Number(outputLimit) : undefined,
    thinking,
    reasoningEffort: effort,
  });
}
