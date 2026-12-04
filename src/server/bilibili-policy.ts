import config from '../../config/default.json' with { type: 'json' };
import { extractPage } from './extract.ts';
import { ReadError, type readPublicResource } from './public-web.ts';

const keys = new Map([
  ['/protocal/licence.html', 'licence'],
  ['/blackboard/privacy-pc.html', 'privacy-pc'],
]);

// These two public viewers load an ordered version list, then display its final entry.
// Read only the JSON assignment, never evaluate the surrounding publisher script.
function assignment(body: string, name: string) {
  const match = /^\s*\(function\s*\(\)\s*\{\s*window\.(\w+)\s*=\s*([\s\S]*?)\s*;?\s*\}\)\(\);?\s*$/.exec(body);
  if (!match || match[1] !== name) throw new ReadError('TEXT_UNAVAILABLE');
  try { return JSON.parse(match[2]); }
  catch { throw new ReadError('TEXT_UNAVAILABLE'); }
}

export async function readBilibiliPolicy(url: string, html: string, title: string, signal: AbortSignal,
  read: typeof readPublicResource) {
  const page = new URL(url);
  const key = keys.get(page.pathname);
  if (page.origin !== 'https://www.bilibili.com' || !key) return;
  const list = /\/\/activity\.hdslb\.com\/blackboard\/static\/jsonlist\/(\d{1,12})\/[\w-]+\.js\b/.exec(html);
  if (!list) return;
  let remaining = config.limits.maxResponseBytes;
  async function data(address: string, name: string) {
    const resource = await read(address, AbortSignal.any([signal, AbortSignal.timeout(config.limits.fetchTimeoutMs)]), remaining);
    if (resource.url !== address) throw new ReadError('TEXT_UNAVAILABLE');
    remaining -= resource.body.length;
    if (remaining <= 0) throw new ReadError('TEXT_UNAVAILABLE');
    return assignment(resource.body.toString('utf8'), name);
  }
  const versions = await data('https:' + list[0], '_activity_json_' + list[1]);
  const entry = Array.isArray(versions) && versions.find(item => item?.urlKey === key);
  const id = entry && Array.isArray(entry.idList) && entry.idList.at(-1)?.id;
  if (typeof id !== 'string' || !/^\d{1,12}$/.test(id)) throw new ReadError('TEXT_UNAVAILABLE');
  const manifest = await data('https://i0.hdslb.com/bfs/activity-plat/manifest/production/' + id + '.js',
    '__BILIACT_MANIFEST_PLACEHOLDER__' + id);
  const children = manifest?.structure?.root?.children;
  if (String(manifest?.pageid) !== id || !Array.isArray(children)) throw new ReadError('TEXT_UNAVAILABLE');
  const fragments: string[] = [];
  for (const child of children) {
    const module = manifest.modules?.[child];
    const fragment = module?.config?.htmlObj?.dangerHtml;
    if (!['pc-rich-text2', 'h5-rich-text2'].includes(module?.tag) || typeof fragment !== 'string')
      throw new ReadError('TEXT_UNAVAILABLE');
    fragments.push(fragment);
  }
  const result = extractPage(fragments.join('\n'), url);
  if (!result.paragraphs.length) throw new ReadError('TEXT_UNAVAILABLE');
  return { ...result, title };
}
