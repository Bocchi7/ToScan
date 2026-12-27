import { trace, safeUrl } from '../diagnostics.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, type WebResource } from './public-web.ts';
import { assessBody, hasBody } from './document-body.ts';
export { assessBody, hasBody, type BodyAssessment } from './document-body.ts';

const limits = config.limits;
const allowedTypes = new Set(['script', 'stylesheet', 'xhr', 'fetch']);
const policy = "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src https: http: 'unsafe-inline'; " +
  "connect-src https: http:; style-src https: http: 'unsafe-inline'; form-action 'none'; frame-src 'none'; worker-src 'none'";

export async function renderPage(initial: WebResource, parent: AbortSignal, read = readPublicResource): Promise<ExtractedPage> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(limits.documentFetchTimeoutMs)]);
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
    const context = await browser.newContext({ locale: 'zh-CN', offline: true, serviceWorkers: 'block', acceptDownloads: false });
    await context.routeWebSocket('**/*', socket => socket.close());
    let page = await context.newPage();
    const initialUrl = new URL(initial.url);
    initialUrl.hash = '';
    let source = initial.url;
    // Keep these original target values local to this render attempt.
    let awaiting = new Map<string, string>();
    let initialPage = extractPage(initial.body.toString('utf8'), source, false, initial.renderHeaders, awaiting);
    let shell = !hasBody(initialPage);
    let inlineRewrite = initialPage.rewritesVisibleText && initialPage.paragraphs.some(p => p.text.length >= 100);
    let beforeRewrite = inlineRewrite ? initialPage.paragraphs.map(p => p.text).join('\n') : undefined;
    let first = true;
    let lastAssessment: string | undefined;
    let documentMove: string | undefined;
    const visited = new Set([initialUrl.href]);
    let proposedSource: string | undefined;
    let remaining = limits.maxRenderResourceBytes;
    let lastResourceAt = Date.now();
    // Reuse verified public DNS answers only within this render. Every
    // connection still resolves and validates its target before connecting.
    const publicDns = new Map<string, {address: string; family: number}[]>();
    let requests = 0;
    // A burst of scripts must not occupy dozens of outbound connections.
    let activeReads = 0;
    const waiting: Array<() => void> = [];
    await context.route('**/*', async route => {
      const request = route.request();
      try {
        let resource: WebResource;
        if (first && request.isNavigationRequest() && request.url() === initialUrl.href) {
          first = false;
          resource = initial;
        } else {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
            const target = new URL(request.url());
            if (request.method() === 'GET' && initialUrl.protocol === 'https:' && target.protocol === 'https:' &&
                !target.username && !target.password && target.href !== initialUrl.href) {
              if (!target.port) documentMove = target.href;
              else if (target.origin !== initialUrl.origin) proposedSource = target.href;
            }
            await route.abort();
            return;
          }
          // The published text and its inline rewrite are already present.
          // Keep styles for visibility checks without waiting for analytics
          // or external application scripts to run before DOMContentLoaded.
          if (inlineRewrite && request.resourceType() !== 'stylesheet') { await route.abort(); return; }
          if (network.aborted || ++requests > 64 || remaining <= 0 || request.method() !== 'GET' ||
              !allowedTypes.has(request.resourceType())) throw new ReadError('BLOCKED_URL');
          if (activeReads >= 2) await new Promise<void>(resolve => waiting.push(resolve));
          else activeReads++;
          try {
            network.throwIfAborted();
            if (remaining <= 0) throw new ReadError('FETCH_FAILED');
            resource = await read(request.url(), AbortSignal.any([network, AbortSignal.timeout(limits.fetchTimeoutMs)]),
              Math.min(remaining, limits.maxResponseBytes), undefined, false, false, publicDns);
            // Do not present a redirected response under a different security origin.
            if (new URL(resource.url).origin !== new URL(request.url()).origin) throw new ReadError('BLOCKED_URL');
            remaining -= resource.body.length;
            if (remaining < 0) throw new ReadError('FETCH_FAILED');
            lastResourceAt = Date.now();
          } finally {
            const next = waiting.shift();
            if (next) next();
            else activeReads--;
          }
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
    const compact = (value: string) => value.replace(/\s+/gu, '');
    let initialParagraphs = initialPage.hasUrlSelectedPanels ? initialPage.paragraphs.map(p => compact(p.text)).filter(p => p.length >= 60) : undefined;
    await page.goto(initial.url, { waitUntil: 'domcontentloaded', timeout: limits.documentFetchTimeoutMs })
      .catch(error => { if (!documentMove && !proposedSource) throw error; });
    let frameRead = false;
    let lastProse: string | undefined;
    let unchangedSince = 0;
    while (!signal.aborted) {
      if (documentMove) {
        if (new URL(documentMove).origin === initialUrl.origin && remaining > 0 && ++requests <= 64 &&
            visited.size < 3 && !visited.has(documentMove)) {
          const target = documentMove;
          visited.add(target);
          const moved = await read(target, network, Math.min(remaining, limits.maxResponseBytes), initialUrl.origin, true, true, publicDns);
          remaining -= moved.body.length;
          if (remaining >= 0 && moved.url === target && /^text\/html\b/i.test(moved.contentType)) {
            const charset = moved.contentType.match(/charset=["']?([\w-]+)/i)?.[1];
            const nextTargets = new Map<string, string>();
            const doc = extractPage(new TextDecoder(charset).decode(moved.body), moved.url, false, moved.renderHeaders, nextTargets);
            if (doc.replacement && !doc.movedOffOrigin && !new URL(doc.replacement).hash &&
                new URL(doc.replacement).origin === initialUrl.origin) {
              documentMove = doc.replacement;
              continue;
            }
            if (!doc.movedOffOrigin && !doc.replacement && !doc.hasUrlSelectedPanels && !doc.hasDeferredText && hasBody(doc) &&
                /privacy|terms|agreement|协议|条款|隐私/iu.test(doc.title) && doc.paragraphs.some(p => p.text.length >= 100)) return doc;
            if (!hasBody(doc) && !doc.movedOffOrigin && !doc.hasUrlSelectedPanels && !doc.rewritesVisibleText) {
              // Load the already validated bytes under their real URL in the same
              // isolated context. Both navigations share its time and resource limits.
              source = target;
              initialPage = doc;
              awaiting = nextTargets;
              shell = true;
              inlineRewrite = false;
              beforeRewrite = undefined;
              initialParagraphs = undefined;
              documentMove = undefined;
              lastProse = undefined;
              lastResourceAt = Date.now();
              // The aborted navigation can still commit Chromium's local error page.
              // Close that tab before loading the verified document in a fresh one.
              await page.close();
              page = await context.newPage();
              await page.route(u => u.href === target, async route => {
                if (!route.request().isNavigationRequest() || route.request().method() !== 'GET' ||
                    route.request().frame() !== page.mainFrame()) { await route.abort(); return; }
                await route.fulfill({status: 200, body: moved.body, headers: {...moved.renderHeaders,
                  'content-type': moved.contentType, 'content-security-policy':
                    [moved.renderHeaders?.['content-security-policy'], policy].filter(Boolean).join(', ')}});
              }, {times: 1});
              await page.goto(target, {waitUntil: 'commit', timeout: limits.documentFetchTimeoutMs});
              continue;
            }
          }
        }
        throw new ReadError('TEXT_UNAVAILABLE', initial.url, documentMove);
      }
      if (proposedSource) throw new ReadError('TEXT_UNAVAILABLE', initial.url, undefined, proposedSource);
      const html = await page.evaluate(max => {
        const root = document.documentElement;
        if (root.outerHTML.length > max) return null;
        // A hidden root is often waiting for a language or edition switch.
        const invisible = (el: Element) => {
          const style = getComputedStyle(el);
          return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
            style.opacity === '0' || style.contentVisibility === 'hidden';
        };
        if (!document.body || invisible(root) || invisible(document.body)) return '';
        const copy = root.cloneNode(true) as HTMLElement;
        const nodes = root.querySelectorAll('body *');
        const copies = copy.querySelectorAll('body *');
        const controlled = new Set(Array.from(root.querySelectorAll('[aria-controls]'), el => el.getAttribute('aria-controls')));
        const regionAncestors = new Set<Element>();
        for (const region of root.querySelectorAll('[role=region]')) {
          for (let el: Element | null = region; el && !regionAncestors.has(el); el = el.parentElement) regionAncestors.add(el);
        }
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if ((node.childElementCount || node.textContent?.trim()) && !node.matches('script,style,template') && !controlled.has(node.id) &&
              !regionAncestors.has(node)) {
            if (invisible(node))
              copies[i].setAttribute('hidden', '');
          }
        }
        return copy.outerHTML;
      }, limits.maxResponseBytes).catch(error => {
        if (documentMove || proposedSource) return null;
        throw error;
      });
      if (documentMove || proposedSource) continue;
      if (html === null || Buffer.byteLength(html) > limits.maxResponseBytes) throw new ReadError('TEXT_UNAVAILABLE');
      const result = extractPage(html, source, true, undefined, awaiting);
      const assessment = assessBody(result, true);
      if (assessment.reason !== lastAssessment) {
        trace('material.assessment', { url: safeUrl(source), stage: 'rendered', ...assessment, paragraphCount: result.paragraphs.length });
        lastAssessment = assessment.reason;
      }
      // Navigation and the copyright footer can finish loading before the agreement.
      const footerOnly = shell && result.paragraphs.some(p => /©|版权所有/u.test(p.text)) &&
        result.paragraphs.every(p => /©|版权所有/u.test(p.text) || /^(?:获取数据失败|network error)[！!.。]?$/iu.test(p.text.trim()) ||
          !/[。！？]|[.!?](?:\s|$)/u.test(p.text));
      const stillMounting = footerOnly || initialPage.awaitingPublishedProse &&
        result.paragraphs.every(p => p.text.length < 40 && !/[。！？]|[.!?]$/u.test(p.text));
      let switchedPanel = true;
      if (initialParagraphs) {
        const current = compact(result.paragraphs.map(p => p.text).join(''));
        const old = initialParagraphs.join('');
        const retained = initialParagraphs.filter(p => current.includes(p)).join('').length;
        switchedPanel = retained <= old.length / 2 &&
          result.paragraphs.some(p => compact(p.text).length >= 60 && !old.includes(compact(p.text)));
      }
      const rewritten = beforeRewrite === undefined || result.paragraphs.some(p =>
        p.text.length >= 60 && !beforeRewrite?.includes(p.text));
      const policyLanding = source === initial.url || (!result.replacement && !result.movedOffOrigin &&
        /privacy|terms|agreement|协议|条款|隐私/iu.test(result.title) && result.paragraphs.some(p => p.text.length >= 100));
      if (policyLanding && assessment.state === 'readable' && !stillMounting && switchedPanel && rewritten) {
        const prose = JSON.stringify(result.paragraphs);
        if (prose !== lastProse) { lastProse = prose; unchangedSince = Date.now(); }
        else if (Date.now() - unchangedSince >= 450) return result;
      } else lastProse = undefined;
      if (!lastProse && Date.now() - lastResourceAt >= limits.renderTimeoutMs) throw new ReadError('TEXT_UNAVAILABLE');
      // A shell may insert its only document frame after it runs. Keep frame
      // navigation disabled and read the same-origin HTML as inert text.
      if (!frameRead && !hasBody(result) && result.documentFrame && remaining > 0 && ++requests <= 64) {
        frameRead = true;
        const frame = await read(result.documentFrame, network, Math.min(remaining, limits.maxResponseBytes), initialUrl.origin);
        remaining -= frame.body.length;
        if (remaining >= 0 && new URL(frame.url).origin === initialUrl.origin &&
            /^text\/html(?:\s*;|$)/i.test(frame.contentType)) {
          const charset = frame.contentType.match(/charset=["']?([\w-]+)/i)?.[1];
          const document = extractPage(new TextDecoder(charset).decode(frame.body), frame.url, false, frame.renderHeaders);
          if (hasBody(document) && !document.hasDeferredText && !document.hasUrlSelectedPanels &&
              !document.replacement && !document.movedOffOrigin) return document;
        }
      }
      await delay(150, undefined, { signal });
    }
    throw new ReadError('TEXT_UNAVAILABLE');
  } finally {
    cleanup.abort();
    signal.removeEventListener('abort', cancel);
    await browser.close();
  }
}
