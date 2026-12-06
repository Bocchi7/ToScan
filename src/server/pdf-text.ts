import { Worker } from 'node:worker_threads';
import { ReadError } from './public-web.ts';
import type { ExtractedPage } from './extract.ts';

export async function extractPdf(body: Buffer, url: string, signal: AbortSignal): Promise<ExtractedPage> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./pdf-text-worker.mjs', import.meta.url), {
    workerData: body, env: {}, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
  });
  try {
    const { pages, title } = await new Promise<{ pages: string[][]; title: string }>((resolve, reject) => {
      const fail = () => reject(new ReadError('TEXT_UNAVAILABLE'));
      signal.addEventListener('abort', fail, { once: true });
      worker.once('message', value => value?.pages?.length ? resolve(value) : fail());
      worker.once('error', fail);
      worker.once('exit', () => { signal.removeEventListener('abort', fail); fail(); });
      if (signal.aborted) fail();
    });
    return { url, title, links: [],
      paragraphs: pages.flatMap((page, i) => page.map(text => ({ section: '第 ' + (i + 1) + ' 页', text })))
        .map((p, i) => ({ ...p, id: 'p' + (i + 1) })) };
  } finally { await worker.terminate(); }
}
