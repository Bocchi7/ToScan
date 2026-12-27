import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';
import config from '../../config/default.json' with { type: 'json' };
import { assessBody } from './document-body.ts';
import { extractPage } from './extract.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const origin = 'https://web-app.muji.com.cn';
const viewer = origin + '/agreement?type=PRIVACY_POLICY';
const endpoint = origin + '/user-service/api/v1/agreements/PRIVACY_POLICY/detail';
const response = z.strictObject({
  success: z.literal(true), code: z.literal('SUCCESS'),
  data: z.strictObject({
    type: z.literal('PRIVACY_POLICY'), agreementId: z.uuid(), contentType: z.literal('HTML'),
    content: z.string(),
  }),
});

const attr = (el: DefaultTreeAdapterTypes.Element, key: string) => el.attrs.find(a => a.name === key)?.value;

// Only the empty viewer can use this shortcut. Don't choose a client by
// scanning comments, a preloader, the legacy fallback or a second app.
function clientUrl(html: string) {
  const root = parse(html).childNodes.find(n => n.nodeName === 'html');
  if (!root || !('childNodes' in root)) return;
  let app = false, script: string | undefined;
  for (const section of root.childNodes) {
    if (!('tagName' in section)) continue;
    for (const node of section.childNodes) {
      if (node.nodeName === '#comment' || ('value' in node && !node.value.trim())) continue;
      if (!('tagName' in node)) return;
      if (node.tagName === 'base' || (node.tagName === 'meta' && attr(node, 'http-equiv') !== undefined)) return;
      if (node.tagName === 'script') {
        const src = attr(node, 'src');
        if (src === undefined || attr(node, 'type') !== 'module') continue;
        if (script || attr(node, 'nomodule') !== undefined || attr(node, 'integrity') !== undefined ||
            !/^\/assets\/index-[a-zA-Z0-9_-]{6,32}\.js$/.test(src)) return;
        script = origin + src;
      } else if (section.tagName === 'body') {
        if (app || node.tagName !== 'div' || attr(node, 'id') !== 'app' || node.attrs.length !== 1 ||
            node.childNodes.some(child => !('value' in child) || child.value.trim())) return;
        app = true;
      }
    }
  }
  return app ? script : undefined;
}

// Inspect the current client's route, method, selected type and HTML sink.
// Never execute the bundle or use an address supplied by it as a request URL.
function matchesClient(js: string) {
  const unique = (marker: string) => js.includes(marker) && js.indexOf(marker) === js.lastIndexOf(marker);
  const request = /const (\w{1,16})=await getAgreementDetails\(\w{1,16}\.query\.type\|\|"PRIVACY_POLICY"\);(\w{1,16})\.value=\1,/.exec(js);
  if (!request || !js.slice(request.index, request.index + 4096)
    .includes('innerHTML:' + request[2] + '.value.content,class:"richText"')) return false;
  return unique('path:"/agreement"') && js.includes('path:"/agreement",name:"agreement",component:Agreement}') &&
    unique('base_url:') && js.includes('base_url:""') && js.includes('baseURL:base_url,') &&
    unique('USER_SERVICE_API=') && js.includes('USER_SERVICE_API="/user-service/api/v1"') &&
    unique('function getAgreementDetails(') &&
    /function getAgreementDetails\((\w{1,16})\)\{return request\.get\(\{url:""\.concat\(USER_SERVICE_API,"\/agreements\/"\)\.concat\(\1,"\/detail"\)\}\)\}/.test(js) &&
    unique('await getAgreementDetails(');
}

export async function readMujiPolicy(initial: WebResource, html: string, parent: AbortSignal, read: typeof readPublicResource) {
  if (initial.url !== viewer || !/^text\/html(?:\s*;|$)/i.test(initial.contentType) ||
      initial.renderHeaders?.['content-security-policy'] || !initial.body.length || initial.body.length > 64 * 1024) return;
  const client = clientUrl(html);
  if (!client) return;

  let remaining = config.limits.maxResponseBytes - initial.body.length;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(config.limits.fetchTimeoutMs)]);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  async function fetchText(url: string, mime: RegExp, limit: number) {
    signal.throwIfAborted();
    if (limit <= 0) return;
    const resource = await read(url, signal, limit, origin, false, true);
    signal.throwIfAborted();
    if (resource.url !== url || !mime.test(resource.contentType) || resource.body.length > limit) return;
    remaining -= resource.body.length;
    try { return decoder.decode(resource.body); } catch { return; }
  }
  const js = await fetchText(client, /^(?:application|text)\/javascript(?:\s*;\s*charset="?utf-8"?)?$/i, remaining);
  if (!js || !matchesClient(js)) return;
  const json = await fetchText(endpoint, /^application\/json(?:\s*;\s*charset="?utf-8"?)?$/i, Math.min(remaining, 256 * 1024));
  if (!json) return;
  let payload: unknown;
  try { payload = JSON.parse(json); } catch { return; }
  const result = response.safeParse(payload);
  if (!result.success) return;
  const content = result.data.data.content;
  if (!/^\s*<p[\s>]/i.test(content) || !/<\/p>\s*$/i.test(content) ||
      /<(?!\/?(?:p|strong|br|u|span|a|em|b)[\s/>])/i.test(content)) return;

  const doc = extractPage(content, viewer);
  if (doc.movedOffOrigin || doc.replacement || assessBody(doc).state !== 'readable') return;
  const lines = doc.paragraphs.map(p => p.text.replace(/\s/gu, ''));
  // Reject a cover, a table of contents or a truncated excerpt. Require
  // substantive text and a contact section with actual details near the end.
  if (lines[0] !== 'MUJI无印良品应用程序' || !/^隐私与个人信息保护政策[（(]应用程序[）)]$/.test(lines[1]) ||
      !lines[2]?.includes('生效日期') || !lines.some(s => s.length >= 100 && s.includes('个人信息')) ||
      !lines.slice(-10, -1).some(s => /^[一二三四五六七八九十]+、我们的联系方式$/.test(s)) ||
      !/(?:联系方式|邮箱)[：:][^@]*@muji\.com\.cn$/i.test(lines.at(-1) ?? '')) return;
  return { ...doc, title: lines[0] + ' ' + lines[1] };
}
