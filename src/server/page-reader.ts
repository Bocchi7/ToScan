import { trace, safeUrl } from '../diagnostics.ts';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, resolvePublicTargets, type WebResource } from './public-web.ts';
import { assessBody, hasBody } from './document-body.ts';
import { renderPage } from './render-page.ts';
import { readBilibiliPolicy } from './bilibili-policy.ts';
import { readTencentRule } from './tencent-rule.ts';
import { readMusicPolicy } from './music-policy.ts';
import { readJingtongPolicy } from './jingtong-policy.ts';
import { readMujiPolicy } from './muji-policy.ts';
import { readNetdiskPolicy } from './netdisk-policy.ts';
import { createHash } from 'node:crypto';
import verifiedCopies from '../../config/verified-policy-copies.json' with { type: 'json' };
import { secureCaptureUrl } from '../link-import.ts';
import { extractPdf } from './pdf-text.ts';

export type PageReader = (url: string, signal: AbortSignal, claimRender?: () => boolean, browserAvailable?: boolean) => Promise<ExtractedPage>;
const limits = config.limits;

function decode(resource: WebResource) {
  const bom = resource.body.subarray(0, 2).toString('hex');
  if (bom === 'fffe' || bom === 'feff') return new TextDecoder(bom === 'fffe' ? 'utf-16le' : 'utf-16be').decode(resource.body);
  const label = resource.contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
    ?? resource.body.subarray(0, 1024).toString('latin1').match(/<meta\s+[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1];
  try { return new TextDecoder(label).decode(resource.body); }
  catch { return new TextDecoder().decode(resource.body); }
}

// Some agreement directories publish their default tab as a JSON array.
// Only classify a matching tab consisting entirely of named policy links.
// Never evaluate its script or present the directory as agreement text.
function isPublishedIndex(html: string, page: ExtractedPage) {
  if (page.paragraphs.length || page.replacement || page.movedOffOrigin || !html.includes('window.fdConfig')) return false;
  const assignment = /<script(?:\s+type=["']text\/javascript["'])?\s*>\s*window\.fdConfig\s*=\s*(\[[^\r\n]+\]);/i.exec(html);
  if (!assignment) return false;
  try {
    const tabs = JSON.parse(assignment[1]);
    if (!Array.isArray(tabs)) return false;
    const defaults = tabs.filter(tab => tab?.default === true);
    const tab = defaults[0];
    if (defaults.length !== 1 || tab.title !== page.title || typeof tab.content !== 'string') return false;
    const index = extractPage(tab.content, page.url);
    const labels = new Set(index.links.map(link => link.label));
    return labels.size >= 2 && index.paragraphs.length === labels.size &&
      index.paragraphs.every(p => labels.has(p.text) && /协议|条款|隐私|agreement|terms|privacy/iu.test(p.text));
  } catch { return false; }
}

export function createPageReader(read = readPublicResource, render = renderPage): PageReader {
  const readDocument = async (url: string, signal: AbortSignal, claimRender = () => limits.maxRenderAttempts > 0, browserAvailable = false, upgrading = false): Promise<ExtractedPage> => {
    const initial = await read(url, AbortSignal.any([signal, AbortSignal.timeout(limits.documentFetchTimeoutMs)]),
      limits.maxResponseBytes, undefined, true);
    const mime = initial.contentType.split(';')[0].trim().toLowerCase();
    if (mime === 'application/pdf' || (mime === 'application/octet-stream' && initial.body.subarray(0,5).equals(Buffer.from('%PDF-')))) {
      return extractPdf(initial.body, initial.url, AbortSignal.any([signal, AbortSignal.timeout(limits.renderTimeoutMs)]));
    }
    // An empty successful response contains no document regardless of its media type.
    const verified = initial.body.length === 0 && verifiedCopies.find(entry => entry.source === initial.url);
    if (verified) {
      try {
        const copy = await read(verified.copy, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
          limits.maxResponseBytes, new URL(verified.copy).origin);
        if (copy.url === verified.copy && copy.contentType.split(';')[0].trim().toLowerCase() === 'text/html') {
          const document = extractPage(decode(copy), copy.url, false, copy.renderHeaders);
          const text = (document.title + document.paragraphs.map(p => p.text).join('')).replace(/\s/gu, '');
          if (createHash('sha256').update(text).digest('hex') === verified.sha256) return document;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (!browserAvailable) throw error;
      }
      throw new ReadError('TEXT_UNAVAILABLE', browserAvailable ? url : undefined);
    }
    if (!initial.body.length && new URL(initial.url).origin === new URL(url).origin)
      throw new ReadError('TEXT_UNAVAILABLE', browserAvailable ? url : undefined);
    if (mime === 'text/plain') {
      const lines = decode(initial).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const text = { url: initial.url, title: new URL(initial.url).hostname, links: [],
        paragraphs: lines.map((text, i) => ({ id: 'p' + (i + 1), section: null, text })) };
      if (!hasBody(text)) throw new ReadError('TEXT_UNAVAILABLE');
      return text;
    }
    if (mime && !['text/html', 'application/xhtml+xml'].includes(mime)) throw new ReadError('TEXT_UNAVAILABLE');
    let renderResource = initial;
    let html = decode(initial);
    const result = extractPage(html, initial.url, false, initial.renderHeaders);
    const assessment = assessBody(result);
    trace('material.assessment', { url: safeUrl(url), stage: 'static', ...assessment,
      paragraphCount: result.paragraphs.length, signals: result.contentSignals });
    const requestedPath = new URL(url).pathname;
    const destination = new URL(initial.url);
    const destinationPath = destination.pathname;
    if (browserAvailable && initial.url === url && destination.protocol === 'https:' && result.replacement &&
        /^#!?\//.test(new URL(result.replacement).hash)) {
      throw new ReadError('TEXT_UNAVAILABLE', url, result.replacement);
    }
    if (isPublishedIndex(html, result)) throw new ReadError('POLICY_INDEX');
    // A language index can have a privacy title and substantial site chrome.
    // Check for an explicit translation index linking multiple editions.
    const languageIndex = /(?:choose|select) (?:your |a )?(?:preferred )?language\b/i.test(html) &&
      result.paragraphs.some(p => /\blinks?\b[^.!?]{0,100}\btranslations?\b/i.test(p.text));
    if (languageIndex) {
      const editions = new Map<string, Set<string>>();
      for (const link of result.links) {
        const target = new URL(link.url);
        const match = /^\/([a-z]{2}-[a-z]{2})(\/.*(?:privacy|terms).*?)$/i.exec(target.pathname);
        if (!match || target.origin !== destination.origin) continue;
        const locales = editions.get(match[2]) ?? new Set<string>();
        locales.add(match[1]);
        editions.set(match[2], locales);
      }
      if ([...editions.values()].some(locales => locales.size >= 3)) throw new ReadError('POLICY_INDEX');
    }
    if (result.indexedFrames && !result.movedOffOrigin && !result.replacement) {
      const paragraphs: ExtractedPage['paragraphs'] = [];
      let remaining = limits.maxResponseBytes - initial.body.length;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.documentFetchTimeoutMs)]);
      for (const frame of result.indexedFrames) {
        if (remaining <= 0) throw new ReadError('TEXT_UNAVAILABLE');
        const resource = await read(frame.url, deadline, remaining, new URL(frame.url).origin, true, true);
        remaining -= resource.body.length;
        if (resource.url !== frame.url || !/^text\/html\b/i.test(resource.contentType)) throw new ReadError('TEXT_UNAVAILABLE');
        const doc = extractPage(decode(resource), resource.url, false, resource.renderHeaders);
        if (!hasBody(doc) || doc.movedOffOrigin || doc.replacement || doc.hasDeferredText ||
            doc.title.trim() !== frame.title) throw new ReadError('TEXT_UNAVAILABLE');
        for (const p of doc.paragraphs) paragraphs.push({...p, id: 'p' + (paragraphs.length + 1),
          section: p.section ? frame.title + ' · ' + p.section : frame.title});
      }
      return {url: initial.url, title: result.indexedFrames.map(f => f.title).join('、'), paragraphs, links: []};
    }
    // Some servers send their marketing homepage for an extensionless policy
    // path. The page itself can identify the matching HTML document.
    const policyLabel = /^(?:privacy(?: policy| notice)?|terms(?: of (?:service|use))?|隐私政策|用户协议)$/i;
    const canonicalLinks = !destination.hash && !destination.search &&
      /\/(?:privacy|privacy-policy|terms|terms-of-use)\/?$/i.test(destinationPath) &&
      !/privacy|terms|隐私政策|用户协议/i.test(result.title) &&
      !result.paragraphs.some(p => policyLabel.test(p.section ?? ''))
      ? result.links.filter(link => {
        const target = new URL(link.url);
        return target.origin === destination.origin && !target.hash && policyLabel.test(link.label.trim()) &&
          target.pathname.replace(/\.html?$/i, '') === destinationPath.replace(/\/$/, '') &&
          /\.html?$/i.test(target.pathname);
      }) : [];
    if (canonicalLinks.length === 1) {
      const remaining = limits.maxResponseBytes - initial.body.length;
      if (remaining <= 0) throw new ReadError('TEXT_UNAVAILABLE');
      const linked = await read(canonicalLinks[0].url, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
        remaining, destination.origin);
      if (linked.url !== canonicalLinks[0].url || !/^text\/html\b/i.test(linked.contentType)) throw new ReadError('TEXT_UNAVAILABLE');
      const document = extractPage(decode(linked), linked.url, false, linked.renderHeaders);
      if (hasBody(document) && !document.hasDeferredText && !document.movedOffOrigin && !document.replacement &&
          /privacy|terms|隐私政策|用户协议/i.test(document.title)) return document;
      throw new ReadError('TEXT_UNAVAILABLE');
    }
    const promotionalHome = result.paragraphs.some(p => /\b(?:shop now|shop safer|buy now|\d+% off)\b/i.test(p.section ?? '')) &&
      result.links.some(link => policyLabel.test(link.label.trim()) && new URL(link.url).pathname !== destinationPath);
    if (requestedPath !== destinationPath && /privacy|terms|datenschutz|confidentialit|agreement/i.test(requestedPath) &&
        (!destination.search || promotionalHome) && !destination.hash && hasBody(result) && result.links.length >= 2 &&
        /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(destinationPath) &&
        (!/privacy|terms|agreement|datenschutz|confidentialit|隐私|协议/i.test(result.title) || promotionalHome) &&
        !result.paragraphs.some(p => /privacy (?:policy|notice)|terms of (?:service|use)|datenschutzerklärung|隐私政策/i.test(p.section ?? '') ||
          /\b(?:this|our) (?:privacy (?:policy|notice)|agreement)\b|本(?:隐私政策|协议)/i.test(p.text))) {
      throw new ReadError('POLICY_REDIRECTED');
    }
    if (result.movedOffOrigin) {
      if (url.startsWith('https://') && initial.url.startsWith('https://') && result.publishedDestination) {
        const target = secureCaptureUrl(result.publishedDestination);
        if (target && !target.port) {
          // Inspect the explicitly published destination as inert HTML.
          await resolvePublicTargets(target, signal);
          // A declared document can have further HTTP redirects. Establish
          // its final HTTPS address before requesting permission in the browser.
          let destination = target;
          const remaining = limits.maxResponseBytes - initial.body.length;
          if (remaining > 0) {
            try {
              const linked = await read(target.href, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
                remaining, undefined, true, true);
              const final = new URL(linked.url);
              if (final.protocol !== 'https:' || final.port || final.username || final.password) throw new ReadError('BLOCKED_URL');
              destination = final;
              if (/^text\/html\b/i.test(linked.contentType)) {
                const intermediate = extractPage(decode(linked), final.href, false, linked.renderHeaders);
                if (result.publishedDestination.startsWith('https://') && final.pathname !== '/' && !intermediate.replacement && !intermediate.movedOffOrigin &&
                    !intermediate.hasDeferredText && !intermediate.hasUrlSelectedPanels && hasBody(intermediate) &&
                    /privacy|terms|agreement|隐私|协议|条款/i.test(intermediate.title) &&
                    intermediate.paragraphs.some(p => p.text.length >= 100)) return intermediate;
                if (result.publishedDestination.startsWith('https://') && final.pathname !== '/' &&
                    !intermediate.replacement && !intermediate.movedOffOrigin &&
                    (!hasBody(intermediate) || intermediate.hasDeferredText || intermediate.hasUrlSelectedPanels) &&
                    claimRender()) {
                  const rendered = await render({
                    ...linked, body: Buffer.from(decode(linked)), contentType: 'text/html; charset=utf-8',
                  }, signal, read);
                  if (rendered.url === final.href && !rendered.replacement && !rendered.movedOffOrigin &&
                      /privacy|terms|agreement|隐私|协议|条款/i.test(rendered.title) &&
                      rendered.paragraphs.some(p => p.text.length >= 100)) return rendered;
                }
                const next = intermediate.movedOffOrigin && intermediate.publishedDestination ?
                  URL.parse(intermediate.publishedDestination) : null;
                if (next?.protocol === 'https:' && !next.port && !next.username && !next.password &&
                    next.href !== target.href && next.href !== url) {
                  await resolvePublicTargets(next, signal);
                  destination = next;
                }
              }
            } catch (error) {
              signal.throwIfAborted();
              if (error instanceof ReadError && error.code === 'BLOCKED_URL') throw error;
            }
          }
          throw new ReadError('TEXT_UNAVAILABLE', browserAvailable ? url : undefined, browserAvailable ? destination.href : undefined);
        }
      }
      throw new ReadError('TEXT_UNAVAILABLE');
    }
    let staticBody = !result.replacement && !result.hasUrlSelectedPanels && assessment.hasProse ? result : undefined;
    if (staticBody && assessment.state === 'readable') return staticBody;
    try {
      const publishedRule = await readTencentRule(initial, signal, read) ?? await readNetdiskPolicy(initial, signal, read)
        ?? await readMusicPolicy(initial, html, signal, read);
      if (publishedRule) return publishedRule;
      // Only empty, unchanged app entries may use a version-specific publisher resource.
      if (initial.url === url && !result.paragraphs.length && !result.replacement && !result.documentFrame &&
          !result.htmlAlternate && !result.hasUrlSelectedPanels && !result.movedOffOrigin) {
        const policy = await readJingtongPolicy(initial, html, signal, read) ?? await readMujiPolicy(initial, html, signal, read);
        if (policy) return policy;
      }
    } catch {
      signal.throwIfAborted();
    }
    // Follow a short chain of explicit same-origin viewer transitions. All
    // steps share the original byte allowance and one fetch deadline.
    let target = staticBody ? undefined : result.replacement ?? result.documentFrame ?? result.htmlAlternate;
    if (target) {
      const visited = new Set([initial.url]);
      let remaining = limits.maxResponseBytes - initial.body.length;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]);
      while (target) {
        if (remaining <= 0 || visited.size >= 3 || visited.has(target)) throw new ReadError('TEXT_UNAVAILABLE');
        const frame = await read(target, deadline, remaining, destination.origin);
        remaining -= frame.body.length;
        if (remaining < 0 || visited.has(frame.url) || new URL(frame.url).origin !== destination.origin ||
            !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(frame.contentType))
          throw new ReadError('TEXT_UNAVAILABLE');
        visited.add(frame.url);
        html = decode(frame);
        renderResource = frame;
        const document = extractPage(html, frame.url, false, frame.renderHeaders);
        if (document.movedOffOrigin) throw new ReadError('TEXT_UNAVAILABLE');
        if (!document.replacement && !document.hasUrlSelectedPanels && hasBody(document)) {
          if (!document.hasDeferredText) return document;
          staticBody = document;
          break;
        }
        target = document.replacement ?? document.documentFrame ?? document.htmlAlternate;
      }
    }
    const browserSource = renderResource.url === initial.url && initial.url.startsWith('https://') ? url : undefined;
    try {
      const policy = await readBilibiliPolicy(renderResource.url, html, result.title, signal, read);
      if (policy) return policy;
    } catch (error) {
      if (!browserAvailable || !browserSource) throw error;
      signal.throwIfAborted();
    }
    // When a default document is still hydrating and offers localized routes,
    // let the user's browser select the actual language before extracting it.
    if (browserAvailable && browserSource && initial.url === url && result.hasLanguageRoutes && result.hasDeferredText)
      throw new ReadError('TEXT_UNAVAILABLE', browserSource);
    let browserTarget = browserSource && (new URL(initial.url).origin !== new URL(url).origin || (upgrading && initial.url !== url)) ? initial.url : undefined;
    if (browserAvailable && browserTarget && result.publishedPageId && /^\?pvs=\d+$/.test(destination.search) &&
        !destination.hash && initial.body.length < limits.maxResponseBytes) {
      const clean = new URL(destination.pathname, destination.origin);
      try {
        const resource = await read(clean.href, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
          limits.maxResponseBytes - initial.body.length, clean.origin, true, true);
        if (resource.url === clean.href && /^text\/html\b/i.test(resource.contentType) &&
            extractPage(decode(resource), clean.href, false, resource.renderHeaders).publishedPageId === result.publishedPageId) browserTarget = clean.href;
      } catch { signal.throwIfAborted(); }
    }
    // A hosted privacy center can route its empty home page to the published
    // policy for its default locale. Only suggest the route for an enabled
    // policy module. Browser capture must independently land on the exact URL.
    if (browserAvailable && browserTarget && destinationPath === '/' && !destination.search && !destination.hash &&
        !result.paragraphs.length && html.includes('__pcInlineHeadMetadataCore') && html.includes('privacyCenter.json') &&
        html.includes('"/static/"+location.host') && initial.body.length < limits.maxResponseBytes) {
      const configUrl = new URL('/static/' + destination.host + '/privacyCenter.json', destination);
      try {
        const settings = await read(configUrl.href, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
          Math.min(128_000, limits.maxResponseBytes - initial.body.length), destination.origin);
        if (settings.url === configUrl.href && /^application\/json\b/i.test(settings.contentType)) {
          const center = JSON.parse(decode(settings));
          if (center?.url === destination.origin && center.isDisabled === false && center.showPolicies === true &&
              Array.isArray(center.pages) && center.pages.some((page: {type?: string} | null) => page?.type === 'POLICIES') &&
              typeof center.defaultLocale === 'string' && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(center.defaultLocale) &&
              Array.isArray(center.locales) && center.locales.includes(center.defaultLocale)) {
            browserTarget = new URL('/policies/' + center.defaultLocale + '/', destination).href;
          }
        }
      } catch { signal.throwIfAborted(); }
    }
    if (!claimRender()) {
      trace('material.render_skipped', { url: safeUrl(url), reason: 'RENDER_BUDGET', hasStaticProse: !!staticBody });
      if (staticBody && !(browserAvailable && browserSource && staticBody.hasDeferredText)) return staticBody;
      throw new ReadError('TEXT_UNAVAILABLE', browserSource, browserTarget);
    }
    try {
      // Chromium and the static extractor must interpret the initial bytes identically.
      trace('material.render_start', { url: safeUrl(renderResource.url) });
      const rendered = await render({ ...renderResource, body: Buffer.from(html), contentType: 'text/html; charset=utf-8' }, signal, read);
      if (!hasBody(rendered) || rendered.movedOffOrigin || rendered.replacement || rendered.hasDeferredText)
        throw new ReadError('TEXT_UNAVAILABLE');
      trace('material.render_end', { url: safeUrl(rendered.url), paragraphCount: rendered.paragraphs.length });
      return rendered;
    } catch (error) {
      trace('material.render_error', { url: safeUrl(url), code: error instanceof ReadError ? error.code : signal.aborted ? 'CANCELLED' : 'RENDER_FAILED',
        ...(error instanceof ReadError && error.browserTarget ? { target: safeUrl(error.browserTarget) } : {}), hasStaticProse: !!staticBody });
      signal.throwIfAborted();
      if (browserAvailable && browserSource && error instanceof ReadError && error.browserSource === renderResource.url &&
          error.code === 'TEXT_UNAVAILABLE' && error.proposedSource) {
        const proposed = new URL(error.proposedSource);
        await resolvePublicTargets(proposed, signal);
        throw new ReadError('TEXT_UNAVAILABLE', browserSource, undefined, proposed.href);
      }
      if (browserAvailable && browserSource && error instanceof ReadError && error.browserSource === renderResource.url &&
          error.browserTarget && error.code === 'TEXT_UNAVAILABLE') {
        const published = new URL(error.browserTarget);
        if (published.origin !== new URL(browserSource).origin) {
          await resolvePublicTargets(published, signal);
          throw new ReadError('TEXT_UNAVAILABLE', browserSource, published.href);
        }
      }
      if (staticBody && !(browserAvailable && browserSource && staticBody.hasDeferredText)) return staticBody;
      throw new ReadError('TEXT_UNAVAILABLE', browserSource, browserTarget);
    }
  };
  return async (url, signal, claimRender, browserAvailable) => {
    try {
      return await readDocument(url, signal, claimRender, browserAvailable);
    } catch (error) {
      if (!(error instanceof ReadError) || error.code !== 'TEXT_UNAVAILABLE' || !url.startsWith('http://')) throw error;
      const secure = secureCaptureUrl(url);
      if (!secure) throw error;
      try {
        // Independently establish the public HTTPS destination. Do not trust
        // a redirect learned only from a cleartext response.
        return await readDocument(secure.href, signal, () => false, browserAvailable, true);
      } catch (verified) {
        if (!(verified instanceof ReadError) || verified.browserSource !== secure.href) throw verified;
        const target = verified.browserTarget ?? secure.href;
        if (!target.startsWith('https://')) throw error;
        throw new ReadError(verified.code, url, target);
      }
    }
  };
}

export const readPage = createPageReader();
