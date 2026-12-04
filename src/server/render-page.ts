import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, type WebResource } from './public-web.ts';

const limits = config.limits;
const allowedTypes = new Set(['script', 'stylesheet', 'xhr', 'fetch']);
const policy = "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src https: http: 'unsafe-inline'; " +
  "connect-src https: http:; style-src https: http: 'unsafe-inline'; form-action 'none'; frame-src 'none'; worker-src 'none'";

export function hasBody(page: ExtractedPage) {
  return page.paragraphs.some(p => !/^(loading[. …]*|加载中[。.… ]*|please enable javascript.*)$/iu.test(p.text));
}

export async function renderPage(initial: WebResource, parent: AbortSignal, read = readPublicResource): Promise<ExtractedPage> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(limits.renderTimeoutMs)]);
  signal.throwIfAborted();
  const browser = await chromium.launch({
    chromiumSandbox: true, timeout: limits.renderTimeoutMs,
    // Fail closed even for browser traffic outside Playwright's routing hooks.
    proxy: { server: 'http://toscan-render.invalid:9', bypass: '<-loopback>' },
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|temp|tmp|home|userprofile|localappdata|appdata|lang|ld_library_path)$/i.test(key))),
  });
  const cancel = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const cleanup = new AbortController();
  const network = AbortSignal.any([signal, cleanup.signal]);
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    const initialUrl = new URL(initial.url);
    initialUrl.hash = '';
    let first = true;
    let remaining = limits.maxResponseBytes;
    let requests = 0;
    await context.route('**/*', async route => {
      const request = route.request();
      try {
        let resource: WebResource;
        if (first && request.isNavigationRequest() && request.url() === initialUrl.href) {
          first = false;
          resource = initial;
        } else {
          if (network.aborted || ++requests > 64 || remaining <= 0 || request.method() !== 'GET' ||
              !allowedTypes.has(request.resourceType())) throw new ReadError('BLOCKED_URL');
          resource = await read(request.url(), AbortSignal.any([network, AbortSignal.timeout(limits.fetchTimeoutMs)]), remaining);
          // Do not present a redirected response under a different security origin.
          if (new URL(resource.url).origin !== new URL(request.url()).origin) throw new ReadError('BLOCKED_URL');
          remaining -= resource.body.length;
          if (remaining < 0) throw new ReadError('FETCH_FAILED');
        }
        const headers = { ...resource.renderHeaders, 'content-type': resource.contentType || 'text/html' };
        if (resource === initial) Object.assign(headers, {
          'content-security-policy': [resource.renderHeaders?.['content-security-policy'], policy].filter(Boolean).join(', '),
        });
        await route.fulfill({ status: 200, headers, body: resource.body });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto(initial.url, { waitUntil: 'domcontentloaded', timeout: limits.renderTimeoutMs });
    while (!signal.aborted) {
      const html = await page.evaluate(max => {
        const content = document.documentElement.outerHTML;
        return content.length <= max ? content : null;
      }, limits.maxResponseBytes);
      if (html === null || Buffer.byteLength(html) > limits.maxResponseBytes) throw new ReadError('TEXT_UNAVAILABLE');
      const result = extractPage(html, initial.url);
      if (hasBody(result)) return result;
      await delay(150, undefined, { signal });
    }
    throw new ReadError('TEXT_UNAVAILABLE');
  } finally {
    cleanup.abort();
    signal.removeEventListener('abort', cancel);
    await browser.close();
  }
}
