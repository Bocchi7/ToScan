import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, resolvePublicTargets, type WebResource } from './public-web.ts';
import { hasBody, renderPage } from './render-page.ts';
import { readBilibiliPolicy } from './bilibili-policy.ts';
import { createHash } from 'node:crypto';
import verifiedCopies from '../../config/verified-policy-copies.json' with { type: 'json' };
import { secureCaptureUrl } from '../link-import.ts';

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

export function createPageReader(read = readPublicResource): PageReader {
  const readDocument: PageReader = async (url, signal, claimRender = () => limits.maxRenderAttempts > 0, browserAvailable = false) => {
    const initial = await read(url, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
      limits.maxResponseBytes);
    const mime = initial.contentType.split(';')[0].trim().toLowerCase();
    // An empty successful response contains no document regardless of its media type.
    if (browserAvailable && !initial.body.length && new URL(initial.url).origin === new URL(url).origin)
      throw new ReadError('TEXT_UNAVAILABLE', url);
    const verified = initial.body.length === 0 && verifiedCopies.find(entry => entry.source === initial.url);
    if (verified) {
      const copy = await read(verified.copy, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
        limits.maxResponseBytes, new URL(verified.copy).origin);
      if (copy.url !== verified.copy || copy.contentType.split(';')[0].trim().toLowerCase() !== 'text/html')
        throw new ReadError('TEXT_UNAVAILABLE');
      const document = extractPage(decode(copy), copy.url);
      const text = (document.title + document.paragraphs.map(p => p.text).join('')).replace(/\s/gu, '');
      if (createHash('sha256').update(text).digest('hex') !== verified.sha256) throw new ReadError('TEXT_UNAVAILABLE');
      return document;
    }
    if (mime === 'text/plain') {
      const lines = decode(initial).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!lines.length) throw new ReadError('TEXT_UNAVAILABLE');
      return { url: initial.url, title: new URL(initial.url).hostname, links: [],
        paragraphs: lines.map((text, i) => ({ id: 'p' + (i + 1), section: null, text })) };
    }
    if (mime && !['text/html', 'application/xhtml+xml'].includes(mime)) throw new ReadError('TEXT_UNAVAILABLE');
    let renderResource = initial;
    let html = decode(initial);
    const result = extractPage(html, initial.url);
    if (result.movedOffOrigin) {
      if (browserAvailable && url.startsWith('https://') && initial.url.startsWith('https://') && result.publishedDestination) {
        const target = secureCaptureUrl(result.publishedDestination);
        if (target && !target.port) {
          // Do not follow cross-origin scripts on the server. Offer the exact
          // public destination for separately authorized browser capture.
          await resolvePublicTargets(target, signal);
          throw new ReadError('TEXT_UNAVAILABLE', url, target.href);
        }
      }
      throw new ReadError('TEXT_UNAVAILABLE');
    }
    let staticBody = !result.replacement && !result.hasUrlSelectedPanels && hasBody(result) ? result : undefined;
    if (staticBody && !staticBody.hasDeferredText) return staticBody;
    // A legacy viewer may put its entire document in one same-origin frame.
    // Read only one static document and share the wrapper's byte allowance.
    const target = staticBody ? undefined : result.replacement ?? result.documentFrame ?? result.htmlAlternate;
    if (target) {
      if (initial.body.length >= limits.maxResponseBytes) throw new ReadError('TEXT_UNAVAILABLE');
      const frame = await read(target, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
        limits.maxResponseBytes - initial.body.length, new URL(initial.url).origin);
      if (new URL(frame.url).origin === new URL(initial.url).origin &&
          /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(frame.contentType)) {
        html = decode(frame);
        const document = extractPage(html, frame.url);
        if (document.replacement || document.movedOffOrigin) throw new ReadError('TEXT_UNAVAILABLE');
        if (hasBody(document)) {
          if (!document.hasDeferredText) return document;
          staticBody = document;
        }
        renderResource = frame;
      } else throw new ReadError('TEXT_UNAVAILABLE');
    }
    const policy = browserAvailable ? undefined : await readBilibiliPolicy(renderResource.url, html, result.title, signal, read);
    if (policy) return policy;
    const browserSource = renderResource.url === initial.url && initial.url.startsWith('https://') ? url : undefined;
    const browserTarget = browserSource && new URL(initial.url).origin !== new URL(url).origin ? initial.url : undefined;
    if (!claimRender()) {
      if (staticBody) return staticBody;
      throw new ReadError('TEXT_UNAVAILABLE', browserSource, browserTarget);
    }
    try {
      // Chromium and the static extractor must interpret the initial bytes identically.
      return await renderPage({ ...renderResource, body: Buffer.from(html), contentType: 'text/html; charset=utf-8' }, signal, read);
    } catch {
      signal.throwIfAborted();
      if (staticBody) return staticBody;
      throw new ReadError('TEXT_UNAVAILABLE', browserSource, browserTarget);
    }
  };
  return async (url, signal, claimRender, browserAvailable) => {
    try {
      return await readDocument(url, signal, claimRender, browserAvailable);
    } catch (error) {
      if (!browserAvailable || !(error instanceof ReadError) || error.code !== 'TEXT_UNAVAILABLE' || !url.startsWith('http://')) throw error;
      const secure = secureCaptureUrl(url);
      if (!secure) throw error;
      try {
        // Independently establish the public HTTPS destination. Do not trust
        // a redirect learned only from a cleartext response.
        return await readDocument(secure.href, signal, () => false, true);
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
