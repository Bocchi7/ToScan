import { redactQuestion } from './privacy.ts';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CreateAnalysisRequest, FollowUpRequest } from '../contracts.ts';
import { maxBrowserTextBytes } from '../contracts.ts';
import config from '../../config/default.json' with { type: 'json' };
import type { AnalysisService, ServiceResult } from './analysis-service.ts';
import { loopbackHosts, type RuntimeSettings } from './runtime-settings.ts';
import { AnalysisError } from '../analysis/errors.ts';

const sessionCookie = 'toscan_session';

const errorStatus = {
  BROWSER_READ_NEEDED: 409,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  ANALYSIS_BUSY: 409,
  ANALYSIS_FAILED: 502,
  ANALYSIS_TIMEOUT: 504,
  MODEL_NOT_CONFIGURED: 503,
} as const;

function sendResult<T>(reply: FastifyReply, result: ServiceResult<T>, status: number) {
  if (result.ok) return reply.code(status).send(result.value);
  return reply.code(errorStatus[result.code]).send({ error: { code: result.code, ...(result.urls && { urls: result.urls }),
    ...(result.targets && { targets: result.targets }), ...(result.proposals && { proposals: result.proposals }),
    ...(result.transfers && { transfers: result.transfers }), ...(result.resumeToken && { resumeToken: result.resumeToken }), ...(result.relatedUrls && { relatedUrls: result.relatedUrls }) } });
}

function allowSettings(request: FastifyRequest) {
  const host = URL.parse('http://' + request.headers.host);
  const origin = request.headers.origin ? URL.parse(request.headers.origin) : undefined;
  const localHost = host && loopbackHosts.includes(host.hostname);
  const localOrigin = origin && origin.protocol === 'http:' && loopbackHosts.includes(origin.hostname);
  return localHost &&
    request.headers['x-toscan-settings'] === '1' &&
    (!request.headers.origin || localOrigin || origin?.protocol === 'chrome-extension:');
}

interface AppOptions {
  analysisService: AnalysisService;
  settings?: Pick<RuntimeSettings, 'get' | 'update'>;
  secureCookies?: boolean;
}

interface AnalysisParams {
  analysisId: string;
}

interface DocumentParams extends AnalysisParams {
  documentId: string;
}

export function buildApp({ analysisService, settings, secureCookies = false }: AppOptions) {
  const app = Fastify();
  app.register(cookie);
  app.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });
  app.get('/api/privacy', async () => ({
    preview: '预览问题会发给本后端执行规则检测，不建立分析会话，不访问网页或调用模型。',
    reading: '读取网站需要原始链接。仅对指定站点出现合成地址时，可能向 Google Public DNS 查询域名。',
    scope: '追问换用新链接时，默认只使用本次选择及其关联材料。需要比较时请明确说明要和上一份协议比较。未提交链接时沿用当前材料。',
    model: '同意分析后，模型可能收到脱敏后的问题、当前范围内的近期对话、按规则脱敏的正文节选、候选链接的域名和路径、补查结果。工具调用或格式修复可能重复传输。',
    limits: '按格式识别手机号、身份证号、邮箱和常见凭证，不能保证识别姓名、住址、链接路径或网页正文中的全部隐私信息。',
    retention: '本后端将证据快照和会话保留在内存中。清除会话不能撤回已发给模型的请求，外部服务的留存取决于其政策。',
    idleTimeoutMs: config.limits.sessionIdleTimeoutMs,
  }));
  app.post<{ Body: { question?: unknown } }>('/api/privacy/preview', { bodyLimit: 16_384 }, async (request, reply) => {
    const question = request.body?.question;
    if (typeof question !== 'string' || !question.trim() || question.length > config.limits.maxQuestionLength)
      return reply.code(400).send({ error: { code: 'INVALID_INPUT' } });
    return redactQuestion(question.trim());
  });

  app.get('/api/health', async () => ({ status: 'ok' }));

  if (settings) {
    const onRequest = async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      if (request.headers.origin && request.headers.origin.startsWith('chrome-extension://')) {
        reply.header('Access-Control-Allow-Origin', request.headers.origin);
        reply.header('Access-Control-Allow-Headers', 'Content-Type, X-ToScan-Settings');
        reply.header('Vary', 'Origin');
      }
      if (!allowSettings(request)) return reply.code(403).send({ error: { code: 'SETTINGS_FORBIDDEN' } });
    };
    app.options('/api/settings', { onRequest }, async (_request, reply) => reply.code(204).send());
    app.get('/api/settings', { onRequest }, async () => settings.get());
    app.put('/api/settings', { onRequest, bodyLimit: 16_384 }, async (request, reply) => {
      try {
        return settings.update(request.body);
      } catch (error) {
        if (error instanceof AnalysisError && error.code === 'INVALID_CONFIG') {
          return reply.code(400).send({ error: { code: 'INVALID_SETTINGS', message: error.message } });
        }
        return reply.code(500).send({ error: { code: 'SETTINGS_SAVE_FAILED' } });
      }
    });
  }

  // The text limit applies per document. Leave bounded transport space for JSON escaping and link metadata.
  const bodyLimit = 8 * maxBrowserTextBytes * config.limits.maxNewUrlsPerTurn;
  app.post<{ Body: CreateAnalysisRequest }>('/api/analyses', { bodyLimit }, async (request, reply) => {
    const result = await analysisService.create(request.body, request.cookies[sessionCookie]);
    if (!result.ok) return sendResult(reply, result, 201);

    if (result.value.sessionId) {
      reply.setCookie(sessionCookie, result.value.sessionId, {
        path: '/api',
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookies,
      });
    }

    return reply.code(201).send(result.value.answer);
  });

  app.post<{ Params: AnalysisParams; Body: FollowUpRequest }>(
    '/api/analyses/:analysisId/messages',
      { bodyLimit },
    async (request, reply) => {
      const result = await analysisService.followUp(
        request.params.analysisId, request.body, request.cookies[sessionCookie],
      );
      return sendResult(reply, result, 200);
    },
  );

  app.post<{Body: {token: string; parent: string; url: string}}>('/api/attachment-check', {bodyLimit: 8192}, async (request, reply) => {
    const {token, parent, url} = request.body ?? {};
    const valid = typeof token === 'string' && typeof parent === 'string' && typeof url === 'string' &&
      analysisService.confirmsAttachment(token, parent, url, request.cookies[sessionCookie]);
    return reply.code(valid ? 204 : 404).send();
  });

  app.get<{ Params: DocumentParams }>('/api/analyses/:analysisId/documents/:documentId', async (request, reply) => {
    const { analysisId, documentId } = request.params;
    const result = await analysisService.getDocument(analysisId, documentId, request.cookies[sessionCookie]);
    return sendResult(reply, result, 200);
  });

  app.delete<{ Params: AnalysisParams }>('/api/analyses/:analysisId', async (request, reply) => {
    const result = await analysisService.delete(request.params.analysisId, request.cookies[sessionCookie]);
    return sendResult(reply, result, 204);
  });

  return app;
}
