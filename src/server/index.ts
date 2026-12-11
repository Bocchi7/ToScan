import config from '../../config/default.json' with { type: 'json' };
import { buildApp } from './app.ts';
import { readPage } from './page-reader.ts';
import { createService } from './session-service.ts';
import { createRuntimeSettings } from './runtime-settings.ts';
import { loopbackHosts } from './runtime-settings.ts';

const { host, port, secureCookies } = config.server;
try {
  const settings = createRuntimeSettings(process.env);
  const service = createService(settings, readPage);
  const app = buildApp({ secureCookies, analysisService: service,
    settings: [...loopbackHosts, '::1'].includes(host) ? settings : undefined });
  app.addHook('onClose', async () => service.close());
  const address = await app.listen({ host, port });
  console.log(`API listening at ${address}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'API startup failed');
  process.exitCode = 1;
}
