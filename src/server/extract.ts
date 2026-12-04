import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { Paragraph } from '../contracts.ts';
import { parseWebUrl } from '../link-import.ts';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;
const skip = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'canvas', 'iframe', 'nav',
  'input', 'button', 'label', 'select', 'textarea']);
const block = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'li', 'main',
  'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'tr', 'ul']);
const tidy = (text: string) => text.replace(/\s+/gu, ' ').trim();
const attribute = (el: Element, key: string) => el.attrs.find(a => a.name === key)?.value;

export interface ExtractedPage {
  url: string;
  title: string;
  paragraphs: Paragraph[];
  links: Array<{ url: string; label: string }>;
  documentFrame?: string;
  replacement?: string;
  htmlAlternate?: string;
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

// Some legacy agreement viewers wrap the published text and a close button in
// a form. Read static prose only when the form has no submission or data fields.
function isEntryForm(el: Element) {
  if (attribute(el, 'action') !== undefined || attribute(el, 'method') !== undefined) return true;
  let editable = false;
  visit(el, node => {
    if (editable || !('tagName' in node)) return false;
    if (attribute(node, 'contenteditable') !== undefined || ['select', 'textarea'].includes(node.tagName) ||
        (node.tagName === 'input' && attribute(node, 'type')?.toLowerCase() !== 'button')) editable = true;
  });
  return editable;
}

const children = (el: Element) => el.childNodes.filter((n): n is Element => 'tagName' in n);

// Older viewers often pair a list of short tab labels with a sibling group
// of documents. Require a unique label matching each title, in source order.
function documentTabs(group: Element) {
  const pair = children(group);
  if (pair.length !== 2) return;
  const [menu, content] = pair;
  const list = menu.tagName === 'ul' || menu.tagName === 'ol' ? menu :
    children(menu).find(el => el.tagName === 'ul' || el.tagName === 'ol');
  if (!list) return;
  const items = children(list);
  const panels = children(content);
  if (items.length < 2 || items.length > 32 || items.length !== panels.length ||
      items.some(el => el.tagName !== 'li') || panels.some(el => !['div', 'section', 'article'].includes(el.tagName))) return;
  const labels = items.map(textOf);
  if (new Set(labels).size !== items.length || labels.some(label => label.length < 2 || label.length > 80)) return;
  const titles: Element[] = [];
  for (const [i, panel] of panels.entries()) {
    const [heading, body] = children(panel);
    if (!body || !heading || !/^(p|h[1-6])$/.test(heading.tagName)) return;
    const name = textOf(heading);
    if (name.length > 120 || !name.endsWith(labels[i])) return;
    titles.push(heading);
  }
  return { menu, panels, titles };
}

export function extractPage(html: string, url: string): ExtractedPage {
  const tree = parse(html);
  const pageUrl = new URL(url);
  // An unlabelled numeric query has no standard tab-selection semantics.
  const numberedTab = pageUrl.origin + pageUrl.pathname === 'https://pages.ctrip.com/Public/serve%20guideline.htm'
    ? ['?1', '?2', '?3'].indexOf(pageUrl.search) : -1;
  const tabTitles = new Set<Element>();
  const omitted = new Set<Element>();
  const tabPanels = new Set<Element>();
  const alternates: string[] = [];
  let main: Element | undefined;
  let article: Element | undefined;
  const legacyArticles: Element[] = [];
  const frames: string[] = [];
  const replacements: string[] = [];
  let title = '';
  let base = url;
  let baseFound = false;
  const links = new Map<string, string>();
  visit(tree, node => {
    if (!('tagName' in node)) return;
    const tag = node.tagName;
    if (tag === 'script' && attribute(node, 'src') === undefined && attribute(node, 'nomodule') === undefined &&
        !attribute(node, 'type') && node.parentNode && 'tagName' in node.parentNode && ['head', 'body'].includes(node.parentNode.tagName)) {
      const script = node.childNodes.map(child => 'value' in child ? child.value : '').join('').trim();
      const match = /^(?:window\.)?location\.replace\(\s*(['"])([^'"\\\s]+)\1\s*\)\s*;?$/.exec(script);
      if (match) replacements.push(match[2]);
    }
    if (tag === 'script' || tag === 'style' || tag === 'template' || attribute(node, 'hidden') !== undefined ||
        attribute(node, 'aria-hidden') === 'true') return false;
    if (tag === 'title' && !title) title = textOf(node);
    if (tag === 'main') main ??= node;
    if (['main', 'div', 'section', 'article'].includes(tag)) {
      const tabs = documentTabs(node);
      if (tabs) {
        omitted.add(tabs.menu);
        tabs.panels.forEach(panel => tabPanels.add(panel));
        tabs.titles.forEach(heading => tabTitles.add(heading));
        if (tabs.panels[numberedTab]) tabs.panels.forEach((panel, i) => { if (i !== numberedTab) omitted.add(panel); });
      }
    }
    if (tag === 'article') article ??= node;
    if (tag === 'div' && attribute(node, 'class')?.split(/\s+/).some(token => ['article', 'agreement', 'main'].includes(token))) {
      legacyArticles.push(node);
    }
    if (tag === 'iframe') frames.push(attribute(node, 'src') ?? '');
    const href = attribute(node, 'href');
    if (tag === 'link' && href && node.parentNode && 'tagName' in node.parentNode && node.parentNode.tagName === 'head' &&
        attribute(node, 'rel')?.toLowerCase() === 'alternate' && attribute(node, 'type')?.toLowerCase() === 'text/html' &&
        !attribute(node, 'hreflang') && !attribute(node, 'media')) alternates.push(href);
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
  const legacyArticle = legacyArticles.length === 1 && textOf(legacyArticles[0]).length >= 200 ? legacyArticles[0] : undefined;
  const parentSections = new Map<Element, string | null>();
  visit(main ?? (article && !tabPanels.has(article) ? article : undefined) ?? legacyArticle ?? tree, node => {
    if ('value' in node && node.nodeName === '#text') parts.push(node.value);
    if (!('tagName' in node)) return;
    if (omitted.has(node) || skip.has(node.tagName) || (node.tagName === 'form' && isEntryForm(node)) ||
        attribute(node, 'hidden') !== undefined || attribute(node, 'aria-hidden') === 'true') return false;
    if (tabPanels.has(node)) parentSections.set(node, section);
    if (tabTitles.has(node) || /^h[1-6]$/.test(node.tagName)) {
      flush();
      const heading = textOf(node);
      if (/^\d+(?:\.\d+)+\s+\S/u.test(heading)) {
        parts.push(heading);
        flush();
      } else section = heading || null;
      return false;
    }
    if (block.has(node.tagName)) flush();
  }, node => {
    if (block.has(node.tagName)) flush();
    if (parentSections.has(node)) section = parentSections.get(node) ?? null;
  });
  flush();
  function sameOriginDocument(values: string[]) {
    const target = values.length === 1 && values[0] ? URL.parse(values[0], base) : null;
    if (!target) return;
    target.hash = '';
    if (target.protocol === 'https:' && target.origin === new URL(url).origin && parseWebUrl(target.href) &&
        target.href !== url.split('#')[0]) return target.href;
  }
  const documentFrame = sameOriginDocument(frames);
  const replacement = sameOriginDocument(replacements);
  const htmlAlternate = sameOriginDocument(alternates);
  return { url, title: title || new URL(url).hostname, paragraphs, ...(documentFrame && { documentFrame }),
    ...(replacement && { replacement }), ...(htmlAlternate && { htmlAlternate }),
    links: Array.from(links, ([url, label]) => ({ url, label })) };
}
