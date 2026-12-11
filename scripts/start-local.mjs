import { spawn } from 'node:child_process';
import { preview } from 'vite';
import { buildApp } from '../src/server/app.ts';
import { readPage } from '../src/server/page-reader.ts';
import { createRuntimeSettings } from '../src/server/runtime-settings.ts';
import { createService } from '../src/server/session-service.ts';

const host = '127.0.0.1';
const port = 5173;
const origin = 'http://' + host + ':' + port;
let api;
let web;

async function close() {
  await Promise.all([web?.close(), api?.close()]);
}

try {
  const settings = createRuntimeSettings(process.env);
  const service = createService(settings, readPage);
  api = buildApp({ analysisService: service, settings });
  api.addHook('onClose', async () => service.close());
  const apiAddress = await api.listen({ host, port: 0 });
  web = await preview({
    preview: { host, port, strictPort: true, proxy: { '/api': apiAddress } },
  });
  const health = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(5000) });
  if (!health.ok || (await health.json()).status !== 'ok') throw new Error('API 健康检查失败。');
  console.log('工作台已启动 ' + origin + '/');
  console.log('请保持此窗口打开。退出 ToScan 时可关闭窗口。');
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin + '/'], {
    stdio: 'ignore', windowsHide: true,
  });
  browser.on('error', () => console.log('请在浏览器中打开 ' + origin + '/'));
  browser.unref();
  process.once('SIGINT', () => void close());
} catch (error) {
  console.error(error instanceof Error ? error.message : '工作台启动失败。');
  await close();
  process.exitCode = 1;
}
