import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import config from '../../config/default.json' with { type:'json' };
import { extractPage } from './extract.ts';
import { assessBody } from './document-body.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const entry = 'https://image.jt.beijing.gov.cn/jingtong-secondary-page/index.html';
const attr = (el: DefaultTreeAdapterTypes.Element, key: string) => el.attrs.find(a => a.name === key)?.value;

function mainBundle(html: string) {
  const stack: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  let mount = false;
  let script: string | undefined;
  while (stack.length) {
    const el = stack.pop()!;
    if ('tagName' in el) {
      if (el.tagName === 'base' || (el.tagName === 'meta' && /^(refresh|content-security-policy)$/i.test(
        attr(el, 'http-equiv')?.trim() ?? ''))) return;
      if (attr(el, 'id') === 'root') {
        if (mount || el.tagName !== 'div' || el.attrs.length !== 1 || el.childNodes.length || el.parentNode?.nodeName !== 'body') return;
        mount = true;
      }
      if (el.tagName === 'body' && el.attrs.length) return;
      if (el.tagName === 'script') {
        const src = attr(el, 'src') ?? '';
        if (/\/main\.[^/]*\.chunk\.js(?:[?#]|$)/.test(src)) {
          if (!/^\.\/static\/js\/main\.[\da-f]{6,32}\.chunk\.js$/.test(src)) return;
          if (script || el.parentNode?.nodeName !== 'body' || el.attrs.length !== 1) return;
          script = new URL(src, entry).href;
        }
      }
    }
    if ('childNodes' in el) for (const child of el.childNodes) stack.push(child);
  }
  return mount ? script : undefined;
}

// The publisher bundles many versions, including iOS and children's notices.
// Bind an exact Route to a unique, literal-only Markdown component. Never
// execute bundle code or fall back to the first/longest/most recent version.
function routedMarkdown(js: string, route: string) {
  const path = 'path:"' + route + '"';
  const start = js.indexOf(path);
  if (start < 0 || js.lastIndexOf(path) !== start || !js.slice(0, start).endsWith('.Route,{')) return;
  const name = /^,exact:!0,component:(\w{1,32})\}\)/.exec(js.slice(start + path.length))?.[1];
  if (!name) return;
  const binding = 'var ' + name + '=';
  const offset = js.indexOf(binding);
  if (offset < 0 || offset !== js.lastIndexOf(binding)) return;
  const component = js.slice(offset + binding.length);
  const prefix = /^\w+=>Object\(\w+\.jsx\)\("div",\{className:\w+\.a\.wrapper,children:Object\(\w+\.jsx\)\(\w+\.a,\{className:\w+\.a\.markdown,remarkPlugins:\[\w+\.a\],children:'/.exec(component);
  if (!prefix) return;
  const end = component.indexOf("'", prefix[0].length);
  if (end < 0 || end > 300_000 || !/^'\}\)\}\)[,;]/.test(component.slice(end))) return;
  const literal = component.slice(prefix[0].length, end);
  if (/\\(?!n|u[\da-fA-F]{4})/.test(literal) || /[\r\n]/.test(literal)) return;
  return literal.replace(/\\(n|u[\da-fA-F]{4})/g, (_, value: string) =>
    value === 'n' ? '\n' : String.fromCharCode(parseInt(value.slice(1), 16)));
}

// Only the observed subset of GFM is accepted. Unknown markup falls back
// to rendering. All publisher text is escaped before adding structural tags.
function article(markdown: string, version: string) {
  const blocks = markdown.trim().split(/\n[ \t]*\n+/);
  if (!/^# [“"]京通[”"]隐私政策$/.test(blocks[0]) || !blocks[1]?.startsWith('更新日期') ||
      !blocks[2]?.startsWith('生效日期') || !blocks.some(b => /^## .*联系方式$/.test(b))) return;
  if (blocks.length < 6 || !markdown.isWellFormed() || !/[。！？]$/.test(blocks.at(-1) ?? '')) return;
  const parts: string[] = [];
  function inline(value: string) {
    if (/[\x00-\x09\x0b-\x1f\\\x60~&_]|<[^\d]|^\s*(?:[-*>+] |\d+[.)] )/m.test(value) ||
        (value.match(/\*\*/g)?.length ?? 0) % 2) return;
    let valid = true;
    const text = value.replaceAll('**','').replaceAll('<','&lt;').replaceAll('>','&gt;')
      .replace(/\[([^\[\]\n]{1,128})\]\(#\/(v\d{8})\/([a-z]{1,60})\)/g, (_, label, edition, page) => {
        if (edition !== version) valid = false;
        return '<a href="#/' + edition + '/' + page + '">' + label + '</a>';
      });
    if (valid && !/[\[\]*]/.test(text)) return text;
  }
  for (const block of blocks) {
    if (block.trimStart().startsWith('|')) {
      const rows = block.trim().split('\n').map(line => line.trim().replace(/\|$/, '').split('|'));
      if (rows.length < 3 || rows.some(r => r[0] !== '')) return;
      const width = rows[0].length - 1;
      if (width < 2 || width > 16 || rows[1].length !== width + 1 || rows[1].slice(1).some(c => !/^:?-+:?$/.test(c.trim()))) return;
      parts.push('<table>');
      for (const [i, row] of rows.entries()) {
        if (i === 1) continue;
        if (row.length < width + 1) return;
        parts.push('<tr>');
        // GFM displays only cells with a corresponding header column.
        for (const cell of row.slice(1, width + 1)) {
          const text = inline(cell.trim());
          if (text === undefined) return;
          parts.push('<td>' + text + '</td>');
        }
        parts.push('</tr>');
      }
      parts.push('</table>');
    } else {
      const heading = /^(#{1,3}) ([^\n]+)$/.exec(block);
      const tag = heading ? 'h' + heading[1].length : 'p';
      const source = heading?.[2] ?? block;
      if (/^\s*#|\|/m.test(source)) return;
      const text = inline(source);
      if (!text) return;
      parts.push('<' + tag + '>' + text + '</' + tag + '>');
    }
  }
  return parts.join('');
}

export async function readJingtongPolicy(initial: WebResource, html: string, parent: AbortSignal, read: typeof readPublicResource) {
  if (!initial.url.startsWith(entry + '#/') || !/^text\/html(?:\s*;|$)/i.test(initial.contentType) ||
      initial.body.length > 64 * 1024 || initial.renderHeaders?.['content-security-policy']) return;
  const route = initial.url.slice(entry.length + 1);
  const version = /^\/(v\d{8})\/yinsizhengce$/.exec(route)?.[1];
  if (!version) return;
  const script = mainBundle(html);
  const remaining = config.limits.maxResponseBytes - initial.body.length;
  if (!script || remaining <= 0) return;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(config.limits.fetchTimeoutMs)]);
  signal.throwIfAborted();
  const resource = await read(script, signal, remaining, new URL(entry).origin, false, true);
  signal.throwIfAborted();
  if (resource.url !== script || resource.body.length > remaining ||
      !/^(text|application)\/javascript(?:\s*;\s*charset="?utf-8"?)?$/i.test(resource.contentType)) return;
  let scriptText: string;
  try { scriptText = new TextDecoder('utf8', { fatal: true }).decode(resource.body); } catch { return; }
  const markdown = routedMarkdown(scriptText, route);
  const body = markdown && article(markdown, version);
  if (!body) return;
  const doc = extractPage('<title>京通</title><main>' + body + '</main>', initial.url);
  if (assessBody(doc).state === 'readable' && doc.paragraphs.some(p => p.text.length >= 100)) return doc;
}
