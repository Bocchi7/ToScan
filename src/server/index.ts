import config from '../../config/default.json' with { type: 'json' };
import { createAnalyze, createModelFromEnv } from '../analysis/index.ts';
import { buildApp } from './app.ts';
import { readPage } from './page-reader.ts';
import { createService } from './session-service.ts';

const { host, port, secureCookies } = config.server;
try {
  const service = createService(createAnalyze(createModelFromEnv()), readPage);
  const app = buildApp({ secureCookies, analysisService: service });
  app.addHook('onClose', async () => service.close());
  const address = await app.listen({ host, port });
  console.log(`API listening at ${address}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'API startup failed');
  process.exitCode = 1;
}
