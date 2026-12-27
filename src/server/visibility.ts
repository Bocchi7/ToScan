import type { DefaultTreeAdapterTypes as Tree } from 'parse5';

type Display = { hidden: boolean; important: boolean; specificity: number; order: number };
type Rules = Map<string, Display>;

// A comment separates tokens. Do not turn dis/**/play into a declaration or
// .a/**/.b into a simple class selector. Scan unfinished comments once.
function withoutComments(css: string): string | null {
  const parts: string[] = [];
  let start = 0;
  for (;;) {
    const open = css.indexOf('/*', start);
    if (open < 0) break;
    const close = css.indexOf('*/', open + 2);
    if (close < 0) return null;
    parts.push(css.slice(start, open));
    start = close + 2;
  }
  parts.push(css.slice(start));
  return parts.join(' ');
}

function winner(previous: Display | undefined, next: Display): Display {
  if (!previous) return next;
  if (previous.important !== next.important) return next.important ? next : previous;
  if (previous.specificity !== next.specificity) return next.specificity > previous.specificity ? next : previous;
  return next.order > previous.order ? next : previous;
}

// Resolve only isolated class/ID rules. A single unknown declaration that can
// change visibility invalidates the shortcut, including in a later sheet.
function readStyles(css: string, rules: Rules, invisible: Set<string>, quirks: boolean, order: number): number | null {
  if (/[^\t\n\r\f -~]|[\\@"'()/[\]]/.test(css)) return null;
  const blocks = css.split('}');
  if (blocks.pop()?.trim()) return null;
  for (const block of blocks) {
    const parts = block.split('{');
    if (parts.length !== 2) return null;
    const selectors = parts[0].split(',').map(s => s.trim());
    if (selectors.some(s => !/^[.#][a-zA-Z_][\w-]*$/.test(s))) return null;
    let display: Display | undefined;
    let hidden = false;
    for (const declaration of parts[1].split(';')) {
      if (!declaration.trim()) continue;
      const pair = declaration.split(':');
      if (pair.length !== 2) return null;
      const property = pair[0].trim().toLowerCase();
      if (!/^[a-z-]+$/.test(property) || /^(?:all|content-visibility|opacity)$/.test(property) ||
          /^(?:-\w+-)?(?:transition|animation)\b/.test(property)) return null;
      // Unlike display:none, visibility can be restored on descendants.
      // Only decide it statically when no other visibility value exists.
      if (property === 'visibility') {
        if (!/^hidden\s*(?:!\s*important)?$/i.test(pair[1].trim())) return null;
        hidden = true;
      }
      if (property !== 'display') continue;
      const match = /^(none|block|inline|inline-block|flex|grid|contents|list-item|table)\s*(!\s*important)?$/i.exec(pair[1].trim());
      if (!match) return null;
      display = winner(display, { hidden: match[1].toLowerCase() === 'none', important: !!match[2], specificity: 0, order: ++order });
    }
    if (!display && !hidden) continue;
    for (const selector of selectors) {
      const key = quirks ? selector.toLowerCase() : selector;
      if (hidden) invisible.add(key);
      if (display) rules.set(key, winner(rules.get(key), { ...display, specificity: key.startsWith('#') ? 2 : 1 }));
    }
  }
  return order;
}

function selectorKeys(node: Tree.Element, quirks: boolean) {
  const keys: string[] = [];
  for (const {name, value} of node.attrs) {
    if (name !== 'class' && name !== 'id') continue;
    const names = name === 'id' ? [value] : value.split(/[\t\n\r\f ]+/);
    for (const token of names) {
      if (token) keys.push((name === 'id' ? '#' : '.') + (quirks ? token.replace(/[A-Z]/g, c => c.toLowerCase()) : token));
    }
  }
  return keys;
}

// Do not modify even one node until the whole document has been checked.
export function markStaticVisibility(tree: Tree.Document): boolean {
  const quirks = tree.mode === 'quirks';
  const rules: Rules = new Map();
  const invisible = new Set<string>();
  const elements: Tree.Element[] = [];
  const pending: Tree.Node[] = [tree];
  let order = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (!('childNodes' in node)) continue;
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    if (!('tagName' in node)) continue;
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
    if (node.tagName === 'script' || node.tagName === 'template' || node.tagName === 'noscript' ||
        node.attrs.some(a => /^on/.test(a.name) || a.name === 'aria-controls') ||
        (node.tagName === 'link' && /\bstylesheet\b/i.test(attr('rel') ?? '')) ||
        (node.tagName === 'meta' && /^content-security-policy$/i.test(attr('http-equiv') ?? '')) ||
        /[\\\/]|(?:display|visibility|opacity|all|animation|transition)\b/i.test(attr('style') ?? '')) return false;
    if (node.tagName === 'style') {
      if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
          node.attrs.some(a => a.name !== 'type' || a.value.toLowerCase() !== 'text/css')) return false;
      const css = withoutComments(node.childNodes.map(n => 'value' in n ? n.value : '').join(''));
      if (css === null) return false;
      const result = readStyles(css, rules, invisible, quirks, order);
      if (result == null) return false;
      order = result;
    } else {
      elements.push(node);
    }
  }
  if (!rules.size && !invisible.size) return false;
  for (const node of elements) {
    let display: Display | undefined;
    let hidden = false;
    for (const key of selectorKeys(node, quirks)) {
      if (invisible.has(key)) hidden = true;
      const rule = rules.get(key);
      if (rule) display = winner(display, rule);
    }
    if ((hidden || display?.hidden) && !node.attrs.some(a => a.name === 'hidden')) node.attrs.push({ name: 'hidden', value: '' });
  }
  return true;
}

// Inline declarations have equal specificity; priority and source order
// decide duplicate properties. Only classify definite hiding values here.
export function inlineHidden(css: string) {
  if (!/none|hidden|collapse/i.test(css)) return false;
  let display: Display | undefined;
  let visibility: Display | undefined;
  let order = 0;
  for (const declaration of css.split(';')) {
    const match = /^\s*(display|visibility)\s*:\s*([a-z-]+)\s*(!\s*important)?\s*$/i.exec(declaration);
    if (!match) continue;
    const value = match[2].toLowerCase();
    const priority = { important: !!match[3], specificity: 0, order: ++order };
    if (match[1].toLowerCase() === 'display') display = winner(display, { ...priority, hidden: value === 'none' });
    else visibility = winner(visibility, { ...priority, hidden: value === 'hidden' || value === 'collapse' });
  }
  return !!(display?.hidden || visibility?.hidden);
}

export const visualEffect = /(?:^|;)\s*(?:content-visibility\s*:\s*hidden|opacity\s*:\s*(?:0+(?:\.0*)?|\.0+)%?)\s*(?:!\s*important\s*)?(?:;|$)/i;
const hiddenStyle = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!\s*important\s*)?(?:;|$)/i;

export type VisibilityHints = Map<string, Array<{ tag: string; required: string[] }>>;

// A complex or dynamic sheet can request a browser check, never delete text.
// Check the selector target, not an ancestor or the originating element of
// a pseudo-element. All classes in the target compound must be present.
export function collectVisibilityHints(css: string, hints: VisibilityHints, quirks: boolean) {
  const clean = withoutComments(css) ?? css;
  for (const rule of clean.split('}')) {
    const brace = rule.lastIndexOf('{');
    const declarations = rule.slice(brace + 1);
    if (brace < 0 || !(hiddenStyle.test(declarations) || visualEffect.test(declarations))) continue;
    const selectors = rule.slice(rule.lastIndexOf('{', brace - 1) + 1, brace);
    for (const selector of selectors.split(',')) {
      const target = selector.trim().split(/[\s>+~]+/).pop() ?? '';
      if (/::|:(?:before|after|first-letter|first-line)\b/i.test(target)) continue;
      const parts = /^([\w*-]*)((?:[.#][\w-]+)+)/.exec(target);
      if (!parts) continue;
      const [key, ...required] = (quirks ? parts[2].toLowerCase() : parts[2]).match(/[.#][\w-]+/g)!;
      const rules = hints.get(key) ?? [];
      rules.push({ tag: parts[1].toLowerCase(), required });
      hints.set(key, rules);
    }
  }
}

export function matchesVisibilityHint(node: Tree.Element, hints: VisibilityHints, quirks: boolean) {
  const keys = selectorKeys(node, quirks);
  return keys.some(key => hints.get(key)?.some(rule =>
    (!rule.tag || rule.tag === '*' || rule.tag === node.tagName) && rule.required.every(name => keys.includes(name))));
}
