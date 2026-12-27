import { parseFragment, type DefaultTreeAdapterTypes as Tree } from 'parse5';

type Element = Tree.Element;
const attr = (el: Element, key: string) => el.attrs.find(a => a.name === key)?.value;

// Keep side notes and disclosures. A list of links to other documents is
// navigation, not a continuation of the preceding legal clause. The link
// collector has already seen these links and may still offer them as sources.
export function isDocumentMenu(aside: Element) {
  const links = new Set<string>();
  const stack = [...aside.childNodes];
  while (stack.length) {
    const node = stack.pop()!;
    if (!('tagName' in node)) {
      if ('value' in node && node.value.trim()) return false;
      continue;
    }
    if (node.tagName === 'a') {
      const href = attr(node, 'href')?.trim();
      if (!href || href.startsWith('#') || node.childNodes.some(n => 'tagName' in n)) return false;
      const label = node.childNodes.map(n => 'value' in n ? n.value : '').join('').trim();
      if (!label || label.length > 80 || /[。！？.!?]$/u.test(label)) return false;
      links.add(href);
    } else {
      if (!['ul', 'ol', 'li'].includes(node.tagName)) return false;
      for (const child of node.childNodes) stack.push(child);
    }
  }
  return links.size >= 2;
}

// Only balanced, attribute-free prose can be inserted into the HTML stream.
// In particular a document.write inside a sentence cannot close its parent,
// change the DOM outside the insertion point, or introduce a new link.
function inertFragment(parent: Element, markup: string) {
  const inline = !['body','main','article','section','div'].includes(parent.tagName);
  if (inline && !['p','span','strong','em','b','i'].includes(parent.tagName)) return;
  const tags: string[] = [];
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\s*(\/?)>/y;
  for (let i = markup.indexOf('<'); i !== -1; i = markup.indexOf('<', tag.lastIndex)) {
    tag.lastIndex = i;
    const m = tag.exec(markup);
    if (!m) return;
    const name = m[2].toLowerCase();
    if (name === 'br' && !m[1]) continue;
    if (m[3] || tags.length > 64) return;
    if (m[1]) {
      if (tags.pop() !== name) return;
    } else {
      if (!/^(?:span|b|strong|em|i|u|small|sup|sub)$/.test(name) &&
          (inline || !/^(?:div|article|section|p|h[1-6]|ul|ol|li)$/.test(name))) return;
      tags.push(name);
    }
  }
  if (tags.length) return;
  return parseFragment(parent, markup, {}).childNodes;
}

export function restoreDocumentWrite(tree: Tree.Document) {
  let script: Element | undefined;
  const stack: Tree.Node[] = [tree];
  while (stack.length) {
    const node = stack.pop()!;
    if (!('childNodes' in node)) continue;
    for (const child of node.childNodes) stack.push(child);
    if (!('tagName' in node)) continue;
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
        ['style','template','noscript','iframe','object','embed'].includes(node.tagName) ||
        node.attrs.some(a => a.name.startsWith('on')) ||
        (node.tagName === 'link' && /\bstylesheet\b/i.test(attr(node,'rel') ?? '')) ||
        (node.tagName === 'meta' && /^(?:refresh|content-security-policy)$/i.test(attr(node,'http-equiv') ?? ''))) return;
    if (node.tagName !== 'script') continue;
    if (script || node.attrs.some(a => a.name !== 'type') ||
        !/^(?:(?:text|application)\/javascript)?$/i.test(attr(node,'type') ?? '')) return;
    script = node;
  }
  const parent = script?.parentNode;
  if (!script || !parent || !('tagName' in parent)) return;
  const source = script.childNodes.map(n => 'value' in n ? n.value : '').join('').trim();
  if (source.length > 128_000) return;
  const write = /^document\s*\.\s*write(ln)?\s*\(\s*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')\s*\)\s*;?$/.exec(source);
  if (!write) return;
  const children = inertFragment(parent, (write[2] ?? write[3]) + (write[1] ? '\n' : ''));
  if (!children || children.length > 4096) return;
  parent.childNodes.splice(parent.childNodes.indexOf(script), 1, ...children);
  for (const child of children) child.parentNode = parent;
}
