import { trace, safeUrl } from '../diagnostics.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, type WebResource } from './public-web.ts';

const limits = config.limits;
const allowedTypes = new Set(['script', 'stylesheet', 'xhr', 'fetch']);
const policy = "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src https: http: 'unsafe-inline'; " +
  "connect-src https: http:; style-src https: http: 'unsafe-inline'; form-action 'none'; frame-src 'none'; worker-src 'none'";

function hasExtractedProse(page: ExtractedPage) {
  if (page.awaitingPublishedProse) return false;
  if (page.paragraphs.length === 1 &&
      /^(?:正文|文本|内容|页面|数据)加载失败[，,。 ]*(?:请刷新(?:页面)?(?:后)?重试|请稍后重试)[。！!]?$/u.test(page.paragraphs[0].text.trim())) return false;
  if (page.paragraphs.length <= 4 && page.paragraphs.some(p => /正在.{0,10}加载/u.test(p.text)) &&
      page.paragraphs.every(p => /^(?:正在.{0,10}加载|请稍(?:后|候)|放松一下吧)[\s~～…。.！!]*$/u.test(p.text.trim()))) return false;
  const shortStatus = /^(?:(?:啊[，, ]*)?发生了一个错误[，, ]*(?:我们会尽快修复该问题|请稍后再试)[！!。]?|(?:对不起[，, ]*)?连接需要一些时间[。…]*|(?:already (?:a subscriber|a member|registered)\?\s*)?sign in|log in)$/iu;
  if (page.paragraphs.length <= 2 && shortStatus.test(page.paragraphs.map(p => p.text.trim()).join(' '))) return false;
  if (page.paragraphs.length === 1 && /^(?:we|this (?:site|website)) (?:use|uses) cookies\b/i.test(page.paragraphs[0].text) &&
      /learn more about our (?:privacy|cookie) policy\s*[.!]?$/i.test(page.paragraphs[0].text.trim()) &&
      page.links.some(link => /(?:privacy|cookie) policy/i.test(link.label))) return false;
  if (page.links.length >= 2) {
    const labels = new Set(page.links.map(link => link.label.trim()));
    const chrome = /^(?:©\s|(?:sign in|log in|登录|登入)$)/iu;
    if (page.paragraphs.every(p => !p.section && (labels.has(p.text.trim()) || chrome.test(p.text.trim())))) return false;
  }
  const networkNotice = /^(?:当前)?网络(?:异常|错误|出现了?(?:一些)?问题)[，,。 ]*(?:请稍后(?:再试|重试))?[。.!！]?$/u;
  if (page.paragraphs.length === 1 && networkNotice.test(page.paragraphs[0].text.trim())) return false;
  if (page.paragraphs.every(p => /^(?:下载|下載|download)$/iu.test(p.text.trim()))) return false;
  if (page.paragraphs.length === 1 && /^(?:选择版本|select (?:a )?version)\s*[:：]?$/iu.test(page.paragraphs[0].text.trim())) return false;
  const shortError = /^(?:(?:很抱歉|对不起)[！!，, ]*)?(?:您(?:浏览|访问)的)?(?:网页|页面)(?:不存在|已删除)|^(?:404\s*[-:：]?\s*)?page not found\b/iu;
  if (page.paragraphs.length <= 6 && page.paragraphs.every(p => p.text.length < 100) &&
      [page.title, ...page.paragraphs.map(p => p.text)].some(text => shortError.test(text))) return false;
  return page.paragraphs.some(p => !/^(?:loading[. …]*|(?:页面)?加载中[。.… ]*|please enable javascript.*)$/iu.test(p.text.trim()));
}

export interface BodyAssessment {
  state: 'readable' | 'needs-render' | 'unavailable';
  reason: 'PROSE_FOUND' | 'EMPTY_CONTENT_ROOT' | 'TITLE_PLACEHOLDER' | 'AWAITING_PROSE' | 'NO_PROSE' | 'DEFERRED_CONTENT';
  hasProse: boolean;
}

/** A static suspicion asks for confirmation; a rendered placeholder is not prose. */
export function assessBody(page: ExtractedPage, rendered = false): BodyAssessment {
  const signals = page.contentSignals;
  let reason: BodyAssessment['reason'] | undefined;
  if (signals?.emptyContentRoot && signals.hasExecutableScripts) reason = 'EMPTY_CONTENT_ROOT';
  else if (signals?.titleOnly && (signals.hasExecutableScripts || signals.visibilityUncertain || rendered)) reason = 'TITLE_PLACEHOLDER';
  else if (page.awaitingPublishedProse) reason = 'AWAITING_PROSE';
  else if (!hasExtractedProse(page)) reason = 'NO_PROSE';
  if (reason) return { state: rendered ? 'unavailable' : 'needs-render', reason, hasProse: false };
  if (page.hasDeferredText || (!rendered && page.hasUrlSelectedPanels)) {
    return { state: 'needs-render', reason: 'DEFERRED_CONTENT', hasProse: true };
  }
  return { state: 'readable', reason: 'PROSE_FOUND', hasProse: true };
}

export function hasBody(page: ExtractedPage) { return assessBody(page).hasProse; }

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
    let initialPage = extractPage(initial.body.toString('utf8'), source);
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
            const doc = extractPage(new TextDecoder(charset).decode(moved.body), moved.url);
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
              !regionAncestors.has(node) && getComputedStyle(node).display === 'none') copies[i].setAttribute('hidden', '');
        }
        return copy.outerHTML;
      }, limits.maxResponseBytes).catch(error => {
        if (documentMove || proposedSource) return null;
        throw error;
      });
      if (documentMove || proposedSource) continue;
      if (html === null || Buffer.byteLength(html) > limits.maxResponseBytes) throw new ReadError('TEXT_UNAVAILABLE');
      const result = extractPage(html, source, true);
      const assessment = assessBody(result, true);
      if (assessment.reason !== lastAssessment) {
        trace('material.assessment', { url: safeUrl(source), stage: 'rendered', ...assessment, paragraphCount: result.paragraphs.length });
        lastAssessment = assessment.reason;
      }
      // Navigation and the copyright footer can finish loading before the agreement.
      const footerOnly = shell && result.paragraphs.some(p => /©|版权所有/u.test(p.text)) &&
        result.paragraphs.every(p => /©|版权所有/u.test(p.text) || /^(?:获取数据失败|network error)[！!.。]?$/iu.test(p.text.trim()) ||
          !/[。！？]|[.!?](?:\s|$)/u.test(p.text));
      const stillMounting = footerOnly || initialPage.awaitingPublishedProse && result.paragraphs.every(p => p.text.length < 40);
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
          const document = extractPage(new TextDecoder(charset).decode(frame.body), frame.url);
          if (hasBody(document) && !document.hasDeferredText) return document;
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
