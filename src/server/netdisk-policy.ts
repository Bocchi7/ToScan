import { z } from 'zod';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage } from './extract.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const routes = new Map([
  ['/disk/main#/protocol/duty_mobi', 'nd_duty_protocol'],
  ['/disk/main#/protocol/privacy_policy', 'nd_privacy_protocol'],
  ['/disk/agreement#/', 'privacy_book_config'],
]);
const whitePaper = z.strictObject({ title: z.string(), content: z.array(z.strictObject({
  title: z.string(), desc: z.array(z.strictObject({data: z.string()})),
  contList: z.array(z.strictObject({topic: z.string(), itemList: z.array(z.strictObject({
    text: z.string(), img: z.string().optional(), link: z.string().optional(),
  }))})),
}))});
const escape = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const blockSchema = z.strictObject({type:z.string(), content:z.union([z.string(), z.array(z.unknown())])});
function formatBlock(value: unknown, depth = 0, inline = false): string {
  const {type, content} = blockSchema.parse(value);
  if (depth > 12 || !/^(?:title|textlight(?: right)?|textblod|textbold|indent\d+)$/u.test(type))
    throw Error('Unsupported policy block');
  const indent = type.startsWith('indent');
  const tag = indent ? 'div' : inline ? 'span' : 'p';
  // Leaf content is publisher HTML, including inline policy links. It goes
  // only to the inert extractor, never into the workbench's DOM.
  const body = typeof content === 'string' ? content :
    content.map(child => formatBlock(child,depth + 1,!indent)).join('');
  return '<' + tag + '>' + body + '</' + tag + '>';
}

// The selected hash route determines which entry the public viewer requests.
// Resolve the current entry on every read instead of pinning a dated CDN URL.
export async function readNetdiskPolicy(initial: WebResource, signal: AbortSignal, read: typeof readPublicResource) {
  const page = new URL(initial.url);
  const key = routes.get(page.pathname + page.hash);
  if (page.origin !== 'https://pan.baidu.com' || page.search || !key) return;
  const category = key === 'privacy_book_config' ? key : 'netdisk_wangpan_protocol';
  const api = new URL('/api/getsyscfg', page.origin);
  api.search = new URLSearchParams({clienttype:'0', app_id:'250528', web:'1',
    cfg_category_keys:JSON.stringify([{cfg_category_key:category,cfg_version:0}]), version:'1.0.0'}).toString();
  let remaining = config.limits.maxResponseBytes - initial.body.length;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(config.limits.documentFetchTimeoutMs)]);
  async function json(url: URL) {
    if (remaining <= 0) return;
    const response = await read(url.href, deadline, remaining, url.origin, false, true);
    remaining -= response.body.length;
    if (remaining < 0 || response.url !== url.href) return;
    return JSON.parse(response.body.toString('utf8'));
  }
  const directory = await json(api);
  if (directory?.errno !== 0 || !Array.isArray(directory[category]?.cfg_list)) return;
  const entries = directory[category].cfg_list.filter((e: {node_key?: string}) => e?.node_key === key);
  if (entries.length !== 1) return;
  let title: string;
  const html: string[] = [];
  if (category === 'privacy_book_config') {
    const parsed = whitePaper.safeParse(JSON.parse(entries[0].privacy_book_base_config));
    if (!parsed.success || !parsed.data.content.length) return;
    title = parsed.data.title;
    for (const section of parsed.data.content) {
      html.push('<h2>' + escape(section.title) + '</h2>');
      for (const intro of section.desc) html.push('<p>' + escape(intro.data) + '</p>');
      for (const topic of section.contList) {
        html.push('<h3>' + escape(topic.topic) + '</h3>');
        for (const item of topic.itemList) {
          const link = item.link ? URL.parse(item.link) : null;
          html.push('<p>' + escape(item.text) + (link?.protocol === 'https:' ?
            '<a href="' + escape(link.href) + '">' + escape(link.href) + '</a>' : '') + '</p>');
        }
      }
    }
  } else {
    const source = URL.parse(entries[0].url);
    if (!source || source.username || source.password || !['https://staticsns.cdn.bcebos.com','https://s0-ant.baidu.com'].includes(source.origin) ||
        !source.pathname.endsWith('.json')) return;
    const items = await json(source);
    if (!Array.isArray(items) || items.length < 2 || items[0]?.type !== 'title' || typeof items[0].content !== 'string') return;
    title = items[0].content;
    html.push(...items.map(item => formatBlock(item)));
  }
  const document = extractPage('<title>' + escape(title) + '</title><main>' + html.join('') + '</main>', initial.url);
  if (!document.movedOffOrigin && !document.replacement && document.paragraphs.some(p=>p.text.length >= 80)) return document;
}
