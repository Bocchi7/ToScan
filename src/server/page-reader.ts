import config from '../../config/default.json' with { type: 'json' };
import { extractPage, type ExtractedPage } from './extract.ts';
import { ReadError, readPublicResource, type WebResource } from './public-web.ts';

export type PageReader = (url: string, signal: AbortSignal) => Promise<ExtractedPage>;
const limits = config.limits;

function decode(resource: WebResource) {
  const label = resource.contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
    ?? resource.body.subarray(0, 1024).toString('latin1').match(/<meta\s+[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1];
  try { return new TextDecoder(label).decode(resource.body); }
  catch { return new TextDecoder().decode(resource.body); }
}

export const readPage: PageReader = async (url, signal) => {
  const initial = await readPublicResource(url, AbortSignal.any([signal, AbortSignal.timeout(limits.fetchTimeoutMs)]),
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
  const hasText = result.paragraphs.some(p => !/^(loading[. …]*|加载中[。.… ]*|please enable javascript.*)$/iu.test(p.text));
  if (!hasText) throw new ReadError('TEXT_UNAVAILABLE');
  return result;
};
