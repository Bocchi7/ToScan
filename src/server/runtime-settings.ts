import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import config from '../../config/default.json' with { type: 'json' };
import { createAnalyze, createChatModel } from '../analysis/index.ts';
import { AnalysisError } from '../analysis/errors.ts';
import { reasoningEfforts } from '../contracts.ts';
import type { ModelSettings } from '../contracts.ts';

const timeout = z.number().int().min(1).max(2_147_483_647);
export const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];

const settingsFields = z.strictObject({
  apiFormat: z.literal('openai-chat'),
  baseUrl: z.string().trim().min(1).max(2048).refine(value => {
    const url = URL.parse(value);
    return url && (url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.includes(url.hostname))) &&
      !url.username && !url.password && !url.search && !url.hash &&
      !url.pathname.replace(/\/+$/, '').endsWith('/chat/completions');
  }, '请输入 HTTPS 或本机 HTTP 的 API 根地址。'),
  model: z.string().trim().min(1).max(256),
  thinking: z.enum(['enabled', 'disabled']),
  reasoningEffort: z.enum(reasoningEfforts),
  modelTimeoutMs: timeout,
  analysisTimeoutMs: timeout,
  maxLookupRounds: z.number().int().min(0).max(config.limits.maxNewUrlsPerTurn),
  apiKey: z.string().trim().max(4096).regex(/^[\x21-\x7e]*$/).optional(),
});

type StoredSettings = z.infer<typeof settingsFields>;

export function createRuntimeSettings(env: NodeJS.ProcessEnv, file = resolve('.toscan-settings.json')) {
  const envKey = env.TOSCAN_MODEL_API_KEY || env.DEEPSEEK_API_KEY || '';
  const defaults: StoredSettings = {
    apiFormat: 'openai-chat',
    baseUrl: env.TOSCAN_MODEL_BASE_URL ?? 'https://api.deepseek.com',
    model: env.TOSCAN_MODEL_NAME ?? 'deepseek-flash',
    thinking: env.TOSCAN_MODEL_THINKING === 'disabled' ? 'disabled' : 'enabled',
    reasoningEffort: z.enum(reasoningEfforts).catch('high').parse(env.TOSCAN_MODEL_REASONING_EFFORT),
    modelTimeoutMs: timeout.catch(config.analysis.modelTimeoutMs).parse(Number(env.TOSCAN_MODEL_TIMEOUT_MS)),
    analysisTimeoutMs: config.limits.analysisTimeoutMs,
    maxLookupRounds: config.limits.maxLookupRounds,
  };

  let current = defaults;
  try {
    current = settingsFields.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('本地设置文件无法读取，请检查 .toscan-settings.json。');
  }

  function keyFor(settings: StoredSettings) {
    if (settings.apiKey) return settings.apiKey;
    const origin = URL.parse(settings.baseUrl)?.origin;
    return origin && origin === URL.parse(defaults.baseUrl)?.origin ? envKey : '';
  }

  function prepare(settings: StoredSettings) {
    const apiKey = keyFor(settings);
    const { analysisTimeoutMs, maxLookupRounds } = settings;
    const analyze = apiKey ? createAnalyze(createChatModel({
      apiFormat: settings.apiFormat,
      baseUrl: settings.baseUrl,
      apiKey,
      model: settings.model,
      timeoutMs: settings.modelTimeoutMs,
      thinking: settings.thinking,
      reasoningEffort: settings.reasoningEffort,
      maxCompletionTokens: env.TOSCAN_MODEL_MAX_COMPLETION_TOKENS?.trim()
        ? Number(env.TOSCAN_MODEL_MAX_COMPLETION_TOKENS) : undefined,
    })) : undefined;
    return { analyze, analysisTimeoutMs, maxLookupRounds };
  }

  let turn = (() => {
    try { return prepare(current); }
    catch (error) {
      if (!(error instanceof AnalysisError) || error.code !== 'INVALID_CONFIG') throw error;
      return { analyze: undefined, analysisTimeoutMs: current.analysisTimeoutMs, maxLookupRounds: current.maxLookupRounds };
    }
  })();

  function get(): ModelSettings {
    const { apiKey: _apiKey, ...visible } = current;
    return { ...visible, apiKeyConfigured: Boolean(keyFor(current)) };
  }

  function update(input: unknown): ModelSettings {
    const patch = settingsFields.partial().safeParse(input);
    if (!patch.success) throw new AnalysisError('INVALID_CONFIG', '请检查 API 地址、模型名称和高级设置。');
    const next = { ...current, ...patch.data, apiKey: patch.data.apiKey || current.apiKey };
    const validated = settingsFields.safeParse(next);
    if (!validated.success) throw new AnalysisError('INVALID_CONFIG', '请检查 API 地址、模型名称和高级设置。');
    if (URL.parse(next.baseUrl)?.origin !== URL.parse(current.baseUrl)?.origin && keyFor(current) && !patch.data.apiKey) {
      throw new AnalysisError('INVALID_CONFIG', 'API 地址的站点已变更，请输入该站点的 API 密钥。');
    }
    const nextTurn = prepare(validated.data);
    if (!nextTurn.analyze) throw new AnalysisError('INVALID_CONFIG', '请输入 API 密钥。');

    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(validated.data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
    current = validated.data;
    turn = nextTurn;
    return get();
  }

  return { get, update, forTurn: () => turn };
}

export type RuntimeSettings = ReturnType<typeof createRuntimeSettings>;
