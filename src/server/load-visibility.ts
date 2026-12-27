import type { DefaultTreeAdapterTypes as Tree } from 'parse5';

type Element = Tree.Element;
const attr = (el: Element, key: string) => el.attrs.find(a => a.name === key)?.value;

// Some static documents hide their whole body until the window load event.
// Prove the event assignment is unconditional. Never run publisher code,
// follow a branch target, or apply this shortcut on a requested variant.
function revealsBody(source: string, id: string | undefined) {
  if (source.length > 32_768 || /\s{128}/.test(source)) return false;
  let offset = 0;
  function take(pattern: RegExp) {
    pattern.lastIndex = offset;
    const m = pattern.exec(source);
    if (m) offset = pattern.lastIndex;
    return m;
  }

  // A small subset of responsive page setup. Only viewport measurements
  // and a root font size are allowed, never arbitrary DOM mutations.
  const defined = new Set<string>(['document','window','location','decodeURIComponent','onload','URLSearchParams']);
  function define(name: string) {
    if (!/^[A-Za-z_]\w*$/.test(name) || defined.has(name) || name in Object.prototype) return false;
    defined.add(name);
    return true;
  }
  const layout = take(/(?:var|let|const)\s+(\w+)\s*=\s*document\.documentElement\s*,\s*(\w+)\s*=\s*window\.screen\.(?:avail)?[Ww]idth\s*,\s*(\w+)\s*=\s*window\.screen\.(?:avail)?[Hh]eight\s*;\s*/y);
  if (layout) {
    if (!layout.slice(1).every(define)) return false;
    const size = take(/(\w+)\.style\.fontSize\s*=\s*\((\w+)\s*[<>]\s*(\w+)\s*\?\s*(\w+)\s*:\s*(\w+)\)\s*\/\s*\d+\s*\+\s*(?:'px'|"px")\s*;\s*/y);
    if (!size || size[1] !== layout[1] || !size.slice(2).every(n => layout.slice(2).includes(n))) return false;
  }

  // Legacy query readers turn location.search into a dictionary. With
  // an empty search they cannot supply a value for any named parameter.
  const query = take(/function\s+(\w+)\s*\(\s*\)\s*\{\s*(?:var|let|const)\s+(\w+)\s*=\s*\{\s*\}\s*;\s*/y);
  if (query) {
    if (!define(query[1])) return false;
    const split = take(/(?:var|let|const)\s+(\w+)\s*=\s*(?:decodeURIComponent\(location\.search\)|location\.search)\.(?:slice|substring)\(1\)\.split\((['"])&\2\)\s*;\s*/y);
    const each = take(/(\w+)\.forEach\(\s*function\s*\((\w+)\)\s*\{\s*(\w+)\[\2\.split\((['"])=\4\)\[0\]\]\s*=\s*\2\.split\((['"])=\5\)\[1\]\s*;?\s*\}\s*\)\s*;\s*return[ \t]+(\w+)\s*;?\s*\}\s*;?\s*/y);
    if (!split || !each || split[1] !== each[1] || query[2] !== each[3] || query[2] !== each[6]) return false;
    const names = [query[2],split[1],each[2]];
    if (new Set(names).size !== names.length || names.some(n => defined.has(n))) return false;
  }

  // Optional URL construction is read-only. A guarded redirect is only
  // inert when it tests a missing query key against a nonempty string.
  const host = take(/function\s+(\w+)\s*\(\)\s*\{\s*(?:var|let|const)\s+(\w+)\s*=\s*location\.hostname\.split\((['"])\.\3\)\.(?:slice|splice)\(-\d\)\.join\((['"])\.\4\)\s*;?\s+return[ \t]+location\.protocol\s*\+\s*(['"])\/\/[\w.-]*\5\s*\+\s*\2\s*;?\s*\}\s*;?\s*(?:var|let|const)\s+(\w+)\s*=\s*\1\(\)\s*;\s*/y);
  if (host && (!define(host[1]) || !define(host[6]) || defined.has(host[2]))) return false;
  while (true) {
    const route = take(/if\s*\(\s*(?:(\w+)\(\)\.(\w+)|new URLSearchParams\(location\.search\)\.get\((['"])[\w-]+\3\))\s*===?\s*(['"])[\w.-]+\4\s*\)\s*\{\s*(?:window\.)?location\.href\s*=\s*(?:(\w+)\s*\+\s*)?(['"])[^'"\\\s]+\6\s*;?\s*\}\s*/y);
    if (!route) break;
    if (route[1] && (route[1] !== query?.[1] || !/^[A-Za-z_]\w*$/.test(route[2]) || route[2] in Object.prototype)) return false;
    if (route[5] && route[5] !== host?.[6]) return false;
  }
  if (!take(/window\.onload\s*=\s*(?:function\s*\(\s*\)|\(\)[ \t]*=>)\s*\{\s*/y)) return false;
  const show = take(/document\.(?:body|getElementById\((['"])([\w-]+)\1\))\.style\.display\s*=\s*(['"])(?:block|flex|grid)?\3\s*;?\s*\}\s*;?/y);
  return !!show && (!show[2] || show[2] === id) && offset === source.length;
}

export function restoreLoadVisibility(tree: Tree.Document, url: URL) {
  if (url.search || url.hash) return;
  let body: Element | undefined;
  let script: Element | undefined;
  const ids = new Set<string>();
  const pending: Tree.Node[] = [tree];
  while (pending.length) {
    const el = pending.pop()!;
    if (!('childNodes' in el)) continue;
    for (const child of el.childNodes) pending.push(child);
    if (!('tagName' in el)) continue;
    if (['style','template','noscript','iframe','form','object','embed','svg'].includes(el.tagName) ||
        el.attrs.some(a => a.name.startsWith('on')) ||
        (el.tagName === 'meta' && /^(?:refresh|content-security-policy)$/i.test(attr(el,'http-equiv') ?? ''))) return;
    const id = attr(el,'id');
    if (id && ids.has(id)) return;
    if (id) ids.add(id);
    if (el.tagName === 'body') body = el;
    if (el.tagName === 'script') {
      if (script || el.attrs.some(a => a.name !== 'type' || !/^text\/javascript$/i.test(a.value))) return;
      script = el;
    }
  }
  if (!body || !script || !/^\s*display\s*:\s*none\s*;?\s*$/i.test(attr(body, 'style') ?? '')) return;
  const source = script.childNodes.map(n => 'value' in n ? n.value : '').join('').trim();
  if (revealsBody(source, attr(body, 'id'))) body.attrs = body.attrs.filter(a => a.name !== 'style');
}
