import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import manifest from './extension/public/manifest.json' with { type: 'json' };
import { parseWebUrl } from './src/link-import.ts';

const project = fileURLToPath(new URL('.', import.meta.url));
const extension = fileURLToPath(new URL('./extension', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, project);
  const url = parseWebUrl(env.VITE_TOSCAN_WEB_URL ?? '');
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !local) || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set VITE_TOSCAN_WEB_URL to the ToScan website origin (HTTPS or local HTTP).');
  }

  return {
    root: extension,
    publicDir: false,
    plugins: [{ name: 'workspace-reader-manifest', generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify({ ...manifest,
        host_permissions: [url.protocol + '//' + url.hostname + '/*'],
        background: { service_worker: 'reader-worker.js', type: 'module' },
        content_scripts: [{ matches: [url.protocol + '//' + url.hostname + '/*'], js: ['reader-bridge.js'] }],
      }, null, 2) });
    } }],
    envDir: project,
    define: { __TOSCAN_WEB_ORIGIN__: JSON.stringify(url.origin) },
    build: {
      outDir: fileURLToPath(new URL('./dist/extension', import.meta.url)),
      emptyOutDir: true,
      rollupOptions: { input: {
        panel: fileURLToPath(new URL('./extension/panel.html', import.meta.url)),
        popup: fileURLToPath(new URL('./extension/popup.html', import.meta.url)),
        'reader-worker': fileURLToPath(new URL('./extension/src/reader-worker.ts', import.meta.url)),
        'reader-bridge': fileURLToPath(new URL('./extension/src/reader-bridge.ts', import.meta.url)),
      }, output: { entryFileNames: '[name].js' } },
    },
  };
});
