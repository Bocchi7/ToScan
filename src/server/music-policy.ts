import { parse } from 'parse5';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage } from './extract.ts';
import { hasBody } from './document-body.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const routes = new Map([
  ['/official-terms/service', ['网易云音乐服务条款中文', '网易云音乐服务条款']],
  ['/official-terms/privacy', ['网易云音乐隐私政策中文', '网易云音乐隐私政策']],
  ['/official-terms/children', ['网易云音乐儿童个人信息保护规则及监护人须知', '儿童隐私政策']],
]);
const cdn = 'https://s5.music.126.net';
const publisher = 'https://y.music.163.com';

// These viewers publish a locale-keyed URL table in the entry bundle. Treat
// it as data only. Unknown editions and changed layouts use normal rendering.
export async function readMusicPolicy(initial: WebResource, html: string, parent: AbortSignal, read: typeof readPublicResource) {
  const page = new URL(initial.url);
  const route = routes.get(page.pathname);
  if (page.origin !== 'https://st.music.163.com' || !route || page.search || page.hash) return;
  const root = parse(html).childNodes.find(node => node.nodeName === 'html');
  const body = root && 'childNodes' in root && root.childNodes.find(node => node.nodeName === 'body');
  if (!body || !('childNodes' in body)) return;
  const scripts = body.childNodes.flatMap(node => {
    if (!('tagName' in node) || node.tagName !== 'script') return [];
    if (node.attrs.some(a => a.name === 'nomodule' ||
      (a.name === 'type' && !/^(?:(?:application|text)\/javascript|module)?$/i.test(a.value)))) return [];
    const src = URL.parse(node.attrs.find(a => a.name === 'src')?.value ?? '', page);
    return src?.origin === cdn && !src.username && !src.password && !src.search && !src.hash &&
      /^\/static_public\/[\da-f]+\/main\.[\da-f]+\.js$/.test(src.pathname) ? [src.href] : [];
  });
  if (scripts.length !== 1) return;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(config.limits.fetchTimeoutMs)]);
  let remaining = config.limits.maxResponseBytes - initial.body.length;
  if (remaining <= 0) return;
  const bundle = await read(scripts[0], signal, remaining, cdn, false, true);
  if (bundle.url !== scripts[0] || !/^(?:application|text)\/javascript\b/i.test(bundle.contentType)) return;
  remaining -= bundle.body.length;
  if (remaining <= 0) return;
  const [key, title] = route;
  const name = key.replace(/中文$/, '');
  const script = bundle.body.toString('utf8');
  const entries = [...script.matchAll(/"([^"\\\r\n]{1,60})"\s*:\s*"(https:\/\/y\.music\.163\.com\/g\/yida\/[\da-f]{32})"/g)]
    .filter(match => match[1] === key);
  if (entries.length !== 1) return;
  const target = entries[0][2];
  const resource = await read(target, signal, remaining, publisher, true, true);
  if (resource.url !== target || !/^text\/html\b/i.test(resource.contentType)) return;
  const doc = extractPage(resource.body.toString('utf8'), target);
  if (doc.title === title && hasBody(doc) && !doc.replacement && !doc.movedOffOrigin &&
      !doc.hasDeferredText && !doc.hasUrlSelectedPanels && doc.paragraphs.some(p => p.text.length >= 100) &&
      doc.paragraphs.some(p => p.section?.includes(name) || p.text.includes(name)))
    return doc;
}
