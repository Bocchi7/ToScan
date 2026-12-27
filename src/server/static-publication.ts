import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
const attr = (el: Element, key: string) => el.attrs.find(a => a.name === key)?.value;

// A deliberately narrow grammar for a *whole* publisher script. No JS is
// evaluated. Only scalar declarations and one unconditional template write
// to the unique empty document container are supported.
function templateBody(code: string, target: string) {
  if (code.length > 600_000) return;
  const bindings = new Map<string, string>();
  const scalar = /(?:var|let|const)\s+([A-Za-z_]\w*)\s*=\s*(['"])([^"'\\<>&\r\n]{0,512})\2[ \t]*(?:;|\r?\n)\s*/y;
  for (;;) {
    const start = scalar.lastIndex;
    const match = scalar.exec(code);
    if (!match) { scalar.lastIndex = start; break; }
    if (match[1] === 'document' || bindings.has(match[1]) || bindings.size >= 32) return;
    bindings.set(match[1], match[3]);
  }
  const declaration = /(?:var|let|const)\s+([A-Za-z_]\w*)\s*=\s*/y;
  declaration.lastIndex = scalar.lastIndex;
  const name = declaration.exec(code)?.[1];
  if (!name || name === 'document' || bindings.has(name)) return;
  const fragment = /\x60([^\x60\\]*)\x60(\s*)/y;
  fragment.lastIndex = declaration.lastIndex;
  const parts: string[] = [];
  let budget = 500_000;
  for (;;) {
    const literal = fragment.exec(code);
    if (!literal) return;
    if (parts.length >= 4096) return;
    budget -= literal[1].length;
    if (budget < 0) return;
    let valid = true;
    const value = literal[1].replace(/\$\{([A-Za-z_]\w*)\}/g, (_, key) => {
      const replacement = bindings.get(key);
      if (replacement === undefined || (budget -= replacement.length) < 0) {
        valid = false;
        return '';
      }
      return replacement;
    });
    if (!valid || value.includes('$' + '{')) return;
    parts.push(value);
    if (code[fragment.lastIndex] !== '+') {
      if (code[fragment.lastIndex] !== ';' && !/[\r\n]/.test(literal[2])) return;
      break;
    }
    fragment.lastIndex++;
    while (fragment.lastIndex < code.length && /\s/u.test(code[fragment.lastIndex])) fragment.lastIndex++;
  }
  const end = /^;?\s*document\.getElementById\(\s*(['"])([\w-]+)\1\s*\)\.innerHTML\s*=\s*(\w+)\s*;?$/.exec(code.slice(fragment.lastIndex));
  if (end?.[2] !== target || end[3] !== name) return;
  return parts.join('');
}

// Parse the entire program before changing the tree. No expression is
// evaluated. A single timer may fill an empty mount, never replace a clause.
type Write = { id: string; sink: string; value: string; delayed: boolean };
function literalWrites(code: string) {
  if (code.length > 600_000) return;
  let offset = 0;
  function take(pattern: RegExp) {
    pattern.lastIndex = offset;
    const match = pattern.exec(code);
    if (match) offset = pattern.lastIndex;
    return match;
  }
  const timer = take(/setTimeout\s*\(\s*/y);
  let block = false;
  if (timer) {
    if (take(/\(\s*\)[ \t]*=>\s*/y)) block = !!take(/\{\s*/y);
    else if (take(/function\s*\(\s*\)\s*\{\s*/y)) block = true;
    else return;
  }
  const writes: Write[] = [];
  let remaining = 500_000;
  do {
    const lookup = take(/document\s*\.\s*(getElementById|querySelector)\s*\(\s*(['"])(#?)([A-Za-z_][\w-]*)\2\s*\)\s*\.\s*/y);
    if (!lookup || (lookup[1] === 'querySelector') !== (lookup[3] === '#') || writes.length === 32) return;
    const operation = take(/(?:(innerHTML|textContent|innerText)\s*=\s*|replaceChildren\s*\(\s*)/y);
    if (!operation) return;
    const sink = operation[1] ?? 'replaceChildren';
    // innerText inserts line breaks. Decode only newline escapes in this
    // branch, leaving the grammars of textContent and markup unchanged.
    const literal = sink === 'innerText'
      ? take(/(?:"([^"\r\n]*)"|'([^'\r\n]*)')\s*/y)
      : take(/(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)'|\x60([^\x60\\]*)\x60)\s*/y);
    if (!literal || literal[3]?.includes('$' + '{')) return;
    let value = literal[1] ?? literal[2] ?? literal[3];
    if (sink === 'innerText') {
      if (/\\(?![nr])/.test(value)) return;
      value = value.replace(/\\r\\n|\\[nr]/g, '\n');
    }
    if (!value.trim() || (remaining -= value.length) < 0) return;
    if (sink === 'replaceChildren' && !take(/\)\s*/y)) return;
    writes.push({ id: lookup[4], sink, value, delayed: !!timer });
    if (timer && !block) break;
    if (!take(/;\s*/y)) break;
  } while (!timer && offset < code.length);
  if (block && !take(/\}\s*/y)) return;
  if (timer) {
    const delay = take(/,\s*(0|[1-9]\d{0,2})\s*\)\s*;?/y);
    if (!delay || Number(delay[1]) > 500) return;
  }
  if (offset === code.length) return writes;
}

const prose = /^(?:main|section|article|div|p|span|strong|b|em|i|h[1-6]|li|td|th)$/;
const loading = /^(?:loading|(?:正在)?加载中?)(?:\.{1,3}|…{1,2})?$/iu;
const sourceText = (node: Element) => node.childNodes.map(n => 'value' in n ? n.value : '').join('').trim();

function safeMarkup(mount: Element, html: string, template = false) {
  const content = parseFragment(mount, html, {});
  const stack = [...content.childNodes];
  while (stack.length) {
    const node = stack.pop()!;
    if (!('tagName' in node)) continue;
    if (!/^(?:p|span|strong|b|em|i|br|h[1-6]|ul|ol|li|table|tbody|tr|td|th)$/.test(node.tagName) ||
        node.attrs.some(a => !template || a.name !== 'class')) return;
    for (const child of node.childNodes) stack.push(child);
  }
  return content.childNodes;
}

function replacement(mount: Element, write: Write) {
  if (write.sink === 'innerHTML') return safeMarkup(mount, write.value);
  // Strings are text nodes, including literal angle brackets and entities.
  const fragment = defaultTreeAdapter.createDocumentFragment();
  const lines = write.sink === 'innerText' ? write.value.split('\n') : [write.value];
  if (lines.length > 4096) return;
  for (let i = 0; i < lines.length; i++) {
    if (i) defaultTreeAdapter.appendChild(fragment, defaultTreeAdapter.createElement('br', mount.namespaceURI, []));
    if (lines[i]) defaultTreeAdapter.insertText(fragment, lines[i]);
  }
  return fragment.childNodes;
}

// An unsupported script is a reason to withhold stale text only if it
// references a prose target and writes to it (directly or via a local
// binding). This scanner is never used to recover values or run code.
function targetsProse(code: string, ids: Map<string, Element>, record?: (id: string) => void) {
  if (!ids.size || !/innerHTML|textContent|innerText|replaceChildren/.test(code)) return false;
  const skip = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\r\n]|\\[\s\S])*"?|'(?:[^'\\\r\n]|\\[\s\S])*'?|\x60(?:[^\x60\\]|\\[\s\S])*\x60?/;
  const lookup = /\b(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*)?document\s*\.\s*(getElementById|querySelector)\s*\(\s*(['"])(#?)([\w-]+)\3\s*\)/;
  const variable = /(?<![\w$.])([A-Za-z_$][\w$]*)(?=\s*\.)/;
  const tokens = new RegExp([skip.source, lookup.source, variable.source].join('|'), 'g');
  const assignment = /\s*\.\s*(?:(?:innerHTML|textContent|innerText)\s*\+?=(?!=)|replaceChildren\s*\()/y;
  const aliases = new Map<string, string>();
  let found = false;
  for (const token of code.matchAll(tokens)) {
    if (token[2] && (token[2] === 'querySelector') === (token[4] === '#') && ids.has(token[5])) {
      if (token[1]) aliases.set(token[1], token[5]);
    } else if (!aliases.has(token[6])) continue;
    assignment.lastIndex = token.index + token[0].length;
    if (assignment.test(code)) {
      const id = token[5] ?? aliases.get(token[6])!;
      // Clearing an already empty placeholder (e.g. a dialog) cannot
      // invalidate nearby terms. Still inspect every subsequent assignment.
      const empty = /\s*(?:''|"")\s*(?:;|$)/y;
      empty.lastIndex = assignment.lastIndex;
      if (!ids.get(id)!.childNodes.length && empty.test(code)) continue;
      if (!record) return true;
      found = true;
      record(id);
    }
  }
  return found;
}

export function restorePublishedTemplate(body: Element, allowInline = true, observe?: (id: string, target: Element) => void): 'restored' | 'uncertain' | undefined {
  const root = body.parentNode;
  if (!root || !('tagName' in root) || root.tagName !== 'html') return;
  if (allowInline && restoreBoundTemplate(body)) return 'restored';

  const mounts = new Map<string, Element>();
  const allIds = new Set<string>();
  const scripts: Element[] = [];
  let safe = allowInline;
  const stack = [{ node: root, excluded: false }];
  while (stack.length) {
    const { node, excluded } = stack.pop()!;
    const tag = node.tagName;
    const id = attr(node, 'id');
    const outside = excluded || /^(?:head|nav|header|footer|aside|button|form|template|noscript)$/.test(tag) ||
      attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true';
    if (id) {
      if (allIds.has(id.toLowerCase())) safe = false;
      allIds.add(id.toLowerCase());
      if (!outside && prose.test(tag)) mounts.set(id, node);
    }
    if (tag === 'script') {
      const type = (attr(node, 'type') ?? '').trim();
      const classic = /^(?:(?:text|application)\/(?:java|ecma)script)?$/i.test(type);
      if ((classic || type === 'module') && attr(node, 'src') === undefined && attr(node, 'nomodule') === undefined)
        scripts.push(node);
      if (!classic || node.parentNode !== body || node.attrs.some(a => a.name !== 'type')) safe = false;
    } else if (tag === 'meta') {
      if (node.attrs.some(a => !['name', 'charset', 'content'].includes(a.name))) safe = false;
    } else if ((!prose.test(tag) && !/^(?:html|head|body|title|br|ul|ol|table|tbody|tr)$/.test(tag)) ||
        node.attrs.some(a => !['id', 'lang', 'dir'].includes(a.name))) safe = false;
    for (const child of node.childNodes) if ('tagName' in child) stack.push({ node: child, excluded: outside });
  }
  if (!mounts.size || !scripts.length) return;
  const codes = scripts.map(sourceText);
  const uncertain = () => {
    const record = observe && ((id: string) => observe(id, mounts.get(id)!));
    let found = false;
    for (const code of codes) if (targetsProse(code, mounts, record)) found = true;
    if (found) return 'uncertain' as const;
  };
  const last = body.childNodes.findLast(node => 'tagName' in node);
  if (!safe || scripts.length !== 1 || last !== scripts[0]) return uncertain();
  const writes = literalWrites(codes[0]);
  if (!writes) return uncertain();

  // Resolve all targets and validate all fragments before committing any
  // edits. An ancestor write could detach another target or change its ID.
  const pending = new Map<Element, Element['childNodes']>();
  for (const write of writes) {
    const mount = mounts.get(write.id);
    if (!mount || pending.has(mount)) return uncertain();
    if (write.delayed && (mount.childNodes.some(n => 'tagName' in n) ||
        (sourceText(mount) && !loading.test(sourceText(mount))))) return uncertain();
    const children = replacement(mount, write);
    if (!children) return uncertain();
    pending.set(mount, children);
  }
  for (const mount of pending.keys()) {
    for (let p = mount.parentNode; p && 'tagName' in p; p = p.parentNode) {
      if (pending.has(p)) return uncertain();
    }
  }
  for (const [mount, children] of pending) {
    mount.childNodes = children;
    for (const child of children) child.parentNode = mount;
  }
  return 'restored';
}

function restoreBoundTemplate(body: Element) {
  const elements = body.childNodes.filter((node): node is Element => 'tagName' in node);
  if (elements.length !== 2 || body.childNodes.some(n => 'value' in n && n.value.trim()) ||
      body.attrs.some(a => a.name.startsWith('on'))) return;
  const [mount, script] = elements;
  const id = attr(mount, 'id');
  if (!id || !['div','main','article'].includes(mount.tagName) || mount.childNodes.some(node => 'tagName' in node)) return;
  if (sourceText(mount)) return;
  // A matching ID in the head or on the script changes the target.
  if (!body.parentNode || !('childNodes' in body.parentNode)) return;
  const rest = [...body.parentNode.childNodes, script];
  if ('tagName' in body.parentNode && attr(body.parentNode, 'id') === id) return;
  while (rest.length) {
    const node = rest.pop()!;
    if (!('tagName' in node)) continue;
    if (attr(node, 'id') === id) return;
    if (node.tagName === 'meta' && /^(?:refresh|content-security-policy)$/i.test((attr(node, 'http-equiv') ?? '').trim())) return;
    if (node !== script && node.tagName === 'script' &&
        (attr(node, 'src') !== undefined || node.childNodes.some(child =>
          'value' in child && (/\bdocument\.write/.test(child.value) ||
            (child.value.includes(id) && /innerHTML|replaceChildren|textContent/.test(child.value)))))) return;
    if (node !== body) for (const child of node.childNodes) rest.push(child);
  }
  if (script.tagName !== 'script' || attr(script, 'src') !== undefined || attr(script, 'nomodule') !== undefined ||
      !/^(?:(?:text|application)\/javascript)?$/i.test(attr(script, 'type') ?? '')) return;
  const code = script.childNodes.map(node => 'value' in node ? node.value : '').join('').trim();
  const template = templateBody(code, id);
  if (!template) return;
  const children = safeMarkup(mount, template, true);
  if (!children) return;
  mount.childNodes = children;
  for (const child of children) child.parentNode = mount;
  return true;
}

// Only accept the publisher's visible contact when both independent fields
// agree. Missing, malformed or mismatched markup still requires rendering.
export function publishedContact(el: Element) {
  if (el.tagName !== 'span' || !el.parentNode || !('tagName' in el.parentNode) || el.parentNode.tagName !== 'a') return;
  const encoded = attr(el, 'data-cfemail');
  const link = /^\/cdn-cgi\/l\/email-protection#([\da-f]+)$/i.exec(attr(el.parentNode, 'href') ?? '')?.[1];
  if (!link || !encoded || encoded.length !== link.length || !/^(?:[\da-f]{2}){6,255}$/i.test(encoded)) return;
  function contact(value: string) {
    const bytes = Buffer.from(value, 'hex');
    for (let i = 1; i < bytes.length; i++) bytes[i] ^= bytes[0];
    return bytes.subarray(1).toString('utf8');
  }
  const address = contact(encoded);
  if (address === contact(link) && /^[\w.+%-]+@[\w.-]+\.[a-z]{2,}$/i.test(address)) return address;
}
