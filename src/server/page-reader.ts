import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, type WebResource } from './public-web.ts';
import { hasBody, renderPage } from './render-page.ts';

export type PageReader = (url: string, signal: AbortSignal, claimRender?: () => boolean) => Promise<ExtractedPage>;
const limits = config.limits;

function decode(resource: WebResource) {
  const label = resource.contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
    ?? resource.body.subarray(0, 1024).toString('latin1').match(/<meta\s+[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1];
  try { return new TextDecoder(label).decode(resource.body); }
  catch { return new TextDecoder().decode(resource.body); }
}

export function createPageReader(read = readPublicResource): PageReader {
  return async (url, signal, claimRender = () => limits.maxRenderAttempts > 0) => {
    const initial = await read(url, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
      limits.maxResponseBytes);
    const mime = initial.contentType.split(';')[0].trim().toLowerCase();
    if (mime === 'text/plain') {
      const lines = decode(initial).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!lines.length) throw new ReadError('TEXT_UNAVAILABLE');
      return { url: initial.url, title: new URL(initial.url).hostname, links: [],
        paragraphs: lines.map((text, i) => ({ id: 'p' + (i + 1), section: null, text })) };
    }
    if (mime && !['text/html', 'application/xhtml+xml'].includes(mime)) throw new ReadError('TEXT_UNAVAILABLE');
    const html = decode(initial);
    const result = extractPage(html, initial.url);
    if (hasBody(result)) return result;
    if (!claimRender()) throw new ReadError('TEXT_UNAVAILABLE');
    try {
      // Chromium and the static extractor must interpret the initial bytes identically.
      return await renderPage({ ...initial, body: Buffer.from(html), contentType: 'text/html; charset=utf-8' }, signal, read);
    } catch {
      signal.throwIfAborted();
      throw new ReadError('TEXT_UNAVAILABLE');
    }
  };
}

export const readPage = createPageReader();
