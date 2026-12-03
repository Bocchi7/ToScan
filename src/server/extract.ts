import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { Paragraph } from '../contracts.ts';
import { parseWebUrl } from '../link-import.ts';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;
const skip = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'canvas', 'iframe', 'form', 'nav']);
const block = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'li', 'main',
  'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);
const tidy = (text: string) => text.replace(/\s+/gu, ' ').trim();
const attribute = (el: Element, key: string) => el.attrs.find(a => a.name === key)?.value;

export interface ExtractedPage {
  url: string;
  title: string;
  paragraphs: Paragraph[];
  links: Array<{ url: string; label: string }>;
}

// An explicit stack also handles deeply nested pages without recursive JS calls.
function visit(root: Node, enter: (node: Node) => boolean | void, leave?: (el: Element) => void) {
  const stack: Array<{ node: Node; closing?: boolean }> = [{ node: root }];
  while (stack.length) {
    const { node, closing } = stack.pop()!;
    if (closing) { leave?.(node as Element); continue; }
    if (enter(node) === false || !('childNodes' in node)) continue;
    if (leave && 'tagName' in node) stack.push({ node, closing: true });
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push({ node: node.childNodes[i] });
  }
}

function textOf(el: Element) {
  const parts: string[] = [];
  visit(el, node => {
    if ('tagName' in node && (skip.has(node.tagName) || attribute(node, 'hidden') !== undefined)) return false;
    if ('value' in node && node.nodeName === '#text') parts.push(node.value);
  });
  return tidy(parts.join(''));
}

export function extractPage(html: string, url: string): ExtractedPage {
  const tree = parse(html);
  let main: Element | undefined;
  let article: Element | undefined;
  let title = '';
  let base = url;
  let baseFound = false;
  const links = new Map<string, string>();
  visit(tree, node => {
    if (!('tagName' in node)) return;
    const tag = node.tagName;
    if (tag === 'script' || tag === 'style' || tag === 'template' || attribute(node, 'hidden') !== undefined) return false;
    if (tag === 'title' && !title) title = textOf(node);
    if (tag === 'main') main ??= node;
    if (tag === 'article') article ??= node;
    const href = attribute(node, 'href');
    if (tag === 'base' && href && !baseFound) {
      const resolved = URL.parse(href, url);
      if (resolved && parseWebUrl(resolved.href)) base = resolved.href;
      baseFound = true;
    }
    if (tag === 'a' && href && !href.startsWith('#') && links.size < 150) {
      const resolved = URL.parse(href, base);
      if (resolved && parseWebUrl(resolved.href) && resolved.href !== url) {
        links.set(resolved.href, textOf(node) || attribute(node, 'aria-label') || resolved.hostname);
      }
    }
  });
  const paragraphs: Paragraph[] = [];
  let section: string | null = null;
  let parts: string[] = [];
  function flush() {
    const text = tidy(parts.join(''));
    parts = [];
    if (text) paragraphs.push({ id: 'p' + (paragraphs.length + 1), section, text });
  }
  visit(main ?? article ?? tree, node => {
    if ('value' in node && node.nodeName === '#text') parts.push(node.value);
    if (!('tagName' in node)) return;
    if (skip.has(node.tagName) || attribute(node, 'hidden') !== undefined || attribute(node, 'aria-hidden') === 'true') return false;
    if (/^h[1-6]$/.test(node.tagName)) {
      flush();
      section = textOf(node) || null;
      return false;
    }
    if (block.has(node.tagName)) flush();
  }, node => { if (block.has(node.tagName)) flush(); });
  flush();
  return { url, title: title || new URL(url).hostname, paragraphs,
    links: Array.from(links, ([url, label]) => ({ url, label })) };
}
