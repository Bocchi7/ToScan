import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import type { FastifyReply } from 'fastify';
import type { CreateAnalysisRequest, FollowUpRequest } from '../contracts.ts';
import { maxBrowserTextBytes } from '../contracts.ts';
import config from '../../config/default.json' with { type: 'json' };
import type { AnalysisService, ServiceResult } from './analysis-service.ts';

const sessionCookie = 'toscan_session';

const errorStatus = {
  BROWSER_READ_NEEDED: 409,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  ANALYSIS_BUSY: 409,
  ANALYSIS_FAILED: 502,
  ANALYSIS_TIMEOUT: 504,
} as const;

function sendResult<T>(reply: FastifyReply, result: ServiceResult<T>, status: number) {
  if (result.ok) return reply.code(status).send(result.value);
  return reply.code(errorStatus[result.code]).send({ error: { code: result.code, ...(result.urls && { urls: result.urls }),
    ...(result.targets && { targets: result.targets }), ...(result.proposals && { proposals: result.proposals }),
    ...(result.resumeToken && { resumeToken: result.resumeToken }), ...(result.relatedUrls && { relatedUrls: result.relatedUrls }) } });
}

interface AppOptions {
  analysisService: AnalysisService;
  secureCookies?: boolean;
}

interface AnalysisParams {
  analysisId: string;
}

interface DocumentParams extends AnalysisParams {
  documentId: string;
}

export function buildApp({ analysisService, secureCookies = false }: AppOptions) {
  const app = Fastify();
  app.register(cookie);

  app.get('/api/health', async () => ({ status: 'ok' }));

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
