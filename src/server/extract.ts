import { restoreLoadVisibility } from './load-visibility.ts';
import { isDocumentMenu, restoreDocumentWrite } from './document-stream.ts';
import { publishedContact, restorePublishedTemplate } from './static-publication.ts';
import { publishedContent } from './published-content.ts';
import { collectVisibilityHints, inlineHidden, markStaticVisibility, matchesVisibilityHint, visualEffect,
  type VisibilityHints } from './visibility.ts';
import { parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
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
const styledHidden = (el: Element) => inlineHidden(attribute(el, 'style') ?? '');

export interface ExtractedPage {
  url: string;
  title: string;
  paragraphs: Paragraph[];
  links: Array<{ url: string; label: string }>;
  documentFrame?: string;
  indexedFrames?: {url: string; title: string}[];
  replacement?: string;
  movedOffOrigin?: true;
  publishedDestination?: string;
  publishedPageId?: string;
  htmlAlternate?: string;
  hasDeferredText?: true;
  hasLanguageRoutes?: true;
  rewritesVisibleText?: true;
  awaitingPublishedProse?: true;
  hasSignInField?: true;
  contentSignals?: {
    emptyContentRoot: boolean;
    titleOnly: boolean;
    hasExecutableScripts: boolean;
    visibilityUncertain: boolean;
  };
  hasUrlSelectedPanels?: true;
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

// Some published documents wrap whole lists and paragraphs in <label>.
// A real field label, including one wrapping a nested control, is still UI.
function proseLabel(el: Element) {
  if (el.tagName !== 'label' || attribute(el, 'for') !== undefined) return false;
  let prose = false;
  let control = false;
  visit(el, node => {
    if (!('tagName' in node)) return;
    if (node !== el && ['input','button','select','textarea','label','form'].includes(node.tagName)) {
      control = true;
      return false;
    }
    if (['p','li','table'].includes(node.tagName)) prose = true;
  });
  return prose && !control;
}

function textOf(el: Element, includeDisclosureLabels = false, inspect?: (child: Element) => void) {
  const parts: string[] = [];
  visit(el, node => {
    if ('tagName' in node) {
      const disclosure = includeDisclosureLabels && node.tagName === 'button' &&
        attribute(node, 'aria-expanded') !== undefined;
      // The caller may be inspecting a collapsed panel itself. Its hidden
      // descendants should never contribute to a heading or link label.
      if ((skip.has(node.tagName) && !disclosure && !proseLabel(node)) || attribute(node, 'hidden') !== undefined ||
          (node !== el && (styledHidden(node) || attribute(node, 'aria-hidden') === 'true'))) return false;
      if (node !== el) inspect?.(node);
    }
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

// Give generic links their own sentence, never a neighbouring link's description.
// Keep the paragraph itself unchanged for verbatim citations.
function linkLabel(anchor: Element, fallback: string) {
  const label = textOf(anchor) || attribute(anchor, 'aria-label') || fallback;
  if (!/^(?:点击此处|点此|此处|查看详情|click here|here)$/iu.test(label)) return label;
  let parent = anchor.parentNode;
  while (parent && 'tagName' in parent && !block.has(parent.tagName)) parent = parent.parentNode;
  if (!parent || !('tagName' in parent) || !['p','li','td'].includes(parent.tagName)) return label;
  const parts: string[] = [];
  let links = 0;
  visit(parent, node => {
    if ('tagName' in node) {
      if (skip.has(node.tagName) || styledHidden(node) || attribute(node,'hidden') !== undefined ||
          attribute(node,'aria-hidden') === 'true') return false;
      if (node.tagName === 'a') links++;
    }
    if ('value' in node && node.nodeName === '#text') parts.push(node.value);
  });
  if (links !== 1) return label;
  const context = tidy(parts.join(''));
  if (context.indexOf(label) !== context.lastIndexOf(label)) return label;
  const sentence = context.split(/[。！？；]|[.!?]\s/u).find(s => s.includes(label))?.trim();
  return sentence && sentence.length <= 100 ? sentence : label;
}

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
  const labels = items.map(item => textOf(item));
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

export function extractPage(html: string, url: string, rendered = false,
    headers?: Record<string, string>, awaiting?: Map<string, string>): ExtractedPage {
  // CSP may prevent an inline write or style from taking effect. Browser
  // rendering enforces the original headers. Do not guess at policy semantics.
  const allowInline = !rendered && !headers?.['content-security-policy'];
  const tree = parse(html);
  const staticVisibility = allowInline && /<style\b/i.test(html) && /(?:display|visibility)\b/i.test(html) && markStaticVisibility(tree);
  if (allowInline && /\bdocument\s*\.\s*write(?:ln)?\s*\(/.test(html)) restoreDocumentWrite(tree);
  const pageUrl = new URL(url);
  if (allowInline && html.includes('window.onload') && /<body\b[^>]*display\s*:\s*none/i.test(html))
    restoreLoadVisibility(tree, pageUrl);
  const directoryHome = pageUrl.pathname === '/' && !pageUrl.search && !pageUrl.hash;
  const noticeLabels = new Set<string>();
  const noticeDialogs: Array<{label: string; body: Element}> = [];
  // An unlabelled numeric query has no standard tab-selection semantics.
  const numberedTab = pageUrl.origin + pageUrl.pathname === 'https://pages.ctrip.com/Public/serve%20guideline.htm'
    ? ['?1', '?2', '?3'].indexOf(pageUrl.search) : -1;
  const tabTitles = new Set<Element>();
  const omitted = new Set<Element>();
  const disclosureIds = new Set<string>();
  const disclosureRegions = new Set<Element>();
  const disclosureButtons: Element[] = [];
  const regionLabels = new Map<string, string>();
  const contentRoots: Element[] = [];
  const documentMounts: Element[] = [];
  const richTextWidgets: Element[] = [];
  const entryContents: Element[] = [];
  const authoredBodies: Element[] = [];
  const proseContainers: Element[] = [];
  const tabPanels = new Set<Element>();
  const alternates: string[] = [];
  let main: Element | undefined;
  let linkedPolicyHeading: Element | undefined;
  let article: Element | undefined;
  const titleDates: string[] = [];
  const legacyArticles: Element[] = [];
  const frames: string[] = [];
  const frameElements: Element[] = [];
  const replacements: string[] = [];
  const pageIds = new Set<string>();
  let title = '';
  const flight: string[] = [];
  const headings = new Map<string,string>();
  const emptyPanels = new Map<string,Element>();
  let hasSerializedParagraphs = false;
  let rewritesVisibleText = false;
  let policyApp: Element | undefined;
  let applicationMount = false;
  let hasExecutableScripts = false;
  let visibilityUncertain = false;
  const insertedBodyIds = new Set<string>();
  let language = '';
  let localizedText = false;
  let offersChinese = false;
  let hasLanguageRoutes = false;
  let needsVisibilityCheck = false;
  let restoredWrites = false;
  const substitutedClasses = new Set<string>();
  const visibilityClasses = new Set<string>();
  const possiblyHidden: VisibilityHints = new Map();
  const toggledClasses = new Set<string>();
  let hasSignInField = false;
  let hasUrlSelectedPanels = false;
  let base = url;
  let baseFound = false;
  const surroundingLinks = new Map<string, string>();
  const links = new Map<string, string>();
  function collectLink(node: Element, into: Map<string, string>) {
    if (into.size >= 150) return;
    const href = attribute(node, 'href')?.trim();
    if (!href || (href.startsWith('#') && !/^#!?\//u.test(href))) return;
    const resolved = URL.parse(href, base);
    if (!resolved || !parseWebUrl(resolved.href) || resolved.href === pageUrl.href ||
        resolved.pathname.startsWith('/cdn-cgi/l/email-protection')) return;
    if (resolved.href.split('#')[0] === pageUrl.href.split('#')[0] &&
        resolved.hash && !/^#!?\//u.test(resolved.hash)) return;
    const label = linkLabel(node, resolved.hostname);
    if (!into.has(resolved.href) || label.length > into.get(resolved.href)!.length)
      into.set(resolved.href, label);
  }
  visit(tree, node => {
    if (!('tagName' in node)) return;
    const tag = node.tagName;
    // Do not accept an old edition just because the browser emitted two
    // identical snapshots while its replacement was still being fetched.
    if (rendered && awaiting?.size) {
      const prior = awaiting.get(attribute(node, 'id') ?? '');
      if (prior !== undefined) {
        const current = textOf(node);
        if (!current || prior === current) needsVisibilityCheck = true;
      }
    }
    if (tag === 'input' && (attribute(node, 'type')?.toLowerCase() === 'password' ||
        /^(?:current-password|one-time-code)$/i.test(attribute(node, 'autocomplete') ?? ''))) hasSignInField = true;
    if (tag === 'script' && /^(?:|module|(?:text|application)\/(?:java|ecma)script)$/i.test(attribute(node, 'type')?.trim() ?? '') &&
        (attribute(node, 'src') || node.childNodes.some(child => 'value' in child && child.value.trim()))) hasExecutableScripts = true;
    if (!rendered && !staticVisibility && tag === 'style') {
      const css = node.childNodes.map(child => 'value' in child ? child.value : '').join('');
      collectVisibilityHints(css, possiblyHidden, tree.mode === 'quirks');
    }
    if (directoryHome && tag === 'a' && attribute(node, 'href') === '#') {
      const label = textOf(node);
      if (/^(privacy (notice|policy)|terms of (use|service))$/i.test(label)) noticeLabels.add(label);
    }
    if (directoryHome && tag === 'div' && attribute(node, 'class')?.split(/\s+/).includes('modal')) {
      const contents = children(node);
      const heading = contents.flatMap(children).find(el => el.tagName === 'h1');
      const bodies = contents.filter(el => attribute(el, 'class')?.split(/\s+/).includes('modal-body'));
      if (heading && bodies.length === 1 && !bodies[0].childNodes.some(el => 'tagName' in el && el.tagName === 'form')) {
        noticeDialogs.push({label: textOf(heading), body: bodies[0]});
      }
    }
    if (tag === 'p' && node.parentNode && 'tagName' in node.parentNode) {
      const date = textOf(node);
      if (date.length <= 90 && /^(?:last updated|effective date|更新日期|生效日期)\s*[:：]\s*[^\n]*\d{4}/iu.test(date) &&
          children(node.parentNode).some(el => el.tagName === 'h1' && textOf(el) === title)) {
        let visible = true;
        for (let el: Element | undefined = node; el; el = el.parentNode && 'tagName' in el.parentNode ? el.parentNode : undefined) {
          if (['nav', 'footer', 'aside', 'form', 'template'].includes(el.tagName) || styledHidden(el) ||
              attribute(el, 'hidden') !== undefined || attribute(el, 'aria-hidden') === 'true') { visible = false; break; }
        }
        if (visible) titleDates.push(date);
      }
    }
    if (tag === 'button' && attribute(node, 'aria-expanded') !== undefined && attribute(node, 'aria-controls') && attribute(node, 'id'))
      disclosureButtons.push(node);
    if (attribute(node, 'role') === 'region' && attribute(node, 'id') && attribute(node, 'aria-labelledby'))
      regionLabels.set(attribute(node, 'id')!, attribute(node, 'aria-labelledby')!);
    // A locale handoff may auto-submit a hidden form before restoring the
    // same document path on another host. Only offer the possible landing
    // to the browser, which must observe that exact URL before capture.
    if (!rendered && tag === 'body' && /(?:getElementById|querySelector)/.test(html)) {
      const status = restorePublishedTemplate(node, allowInline, awaiting && ((id, target) => {
        if (awaiting.size < 32 && !awaiting.has(id)) awaiting.set(id, textOf(target));
      }));
      if (status === 'uncertain') needsVisibilityCheck = true;
      restoredWrites = status === 'restored';
    }
    if (tag === 'body' && /^document\.forms\[0\]\.submit\(\);?$/.test((attribute(node, 'onload') ?? '').trim())) {
      const [form, ...other] = children(node);
      if (!other.length && form?.tagName === 'form' && attribute(form, 'method')?.toLowerCase() === 'post' &&
          children(form).every(el => el.tagName === 'noscript' ||
            (el.tagName === 'input' && attribute(el, 'type')?.toLowerCase() === 'hidden'))) {
        const action = parseWebUrl(attribute(form, 'action') ?? '');
        if (pageUrl.protocol === 'https:' && action?.protocol === 'https:' && action.origin !== pageUrl.origin) {
          const landing = new URL(pageUrl.href);
          landing.host = action.host;
          replacements.push(landing.href);
        }
      }
    }
    if (tag === 'html') language = attribute(node, 'lang') ?? '';
    if (attribute(node, 'data-i18n') && ['p','li','h1','h2'].includes(tag)) localizedText = true;
    if (/^zh\b/i.test(attribute(node, 'data-lang') ?? '')) offersChinese = true;
    if (tag === 'div' && /^(?:root|app|__next)$/i.test(attribute(node, 'id') ?? '') &&
        /(?:privacy|\bterms?\b|agreement|protocol|隐私|协议|服務條款)/i.test(pageUrl.pathname + ' ' + title)) policyApp ??= node;
    if (tag === 'script' && pageUrl.search && !attribute(node, 'src')) {
      const script = node.childNodes.map(child => 'value' in child ? child.value : '').join('');
      if (/\.hide\(\)/.test(script) && /\.show\(\)/.test(script)) {
        for (const match of script.matchAll(/(?:document\.URL|location\.href)\.(?:indexOf|includes)\(\s*['"]([^'"]+)['"]\s*\)/g)) {
          if (match[1].includes('=') && pageUrl.search.slice(1).split('&').includes(match[1])) hasUrlSelectedPanels = true;
        }
      }
    }
    if (tag === 'button' && attribute(node, 'aria-expanded') !== undefined &&
        node.parentNode && 'tagName' in node.parentNode && /^h[1-6]$/.test(node.parentNode.tagName)) {
      const heading = node.parentNode;
      const id = attribute(node, 'id') || attribute(heading, 'id');
      const parent = heading.parentNode;
      if (parent && 'tagName' in parent && id) {
        const pair = children(parent);
        if (pair.length === 2 && pair[0] === heading && attribute(pair[1], 'role') === 'region') {
          headings.set(id, textOf(heading, true));
          if (attribute(node, 'aria-expanded') === 'false' && !pair[1].childNodes.length) emptyPanels.set(id, pair[1]);
        }
      }
    }
    if (tag === 'script' && attribute(node, 'src') === undefined) {
      const code = node.childNodes.map(child => 'value' in child ? child.value : '').join('').trim();
      // A streamed navigation instruction may publish the next document before
      // the application boots. Treat the payload as data and never execute it.
      const instruction = /^[\w$.]+\.push\(\s*"requiredRedirectMetadata"\s*,\s*(\{[^{}]*\})\s*\);?$/.exec(code);
      if (instruction) {
        try {
          const metadata = JSON.parse(instruction[1]);
          if (metadata.requiresRedirect === false && typeof metadata.pageId === 'string' &&
              /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(metadata.pageId) &&
              pageUrl.pathname.toLowerCase().endsWith(metadata.pageId.toLowerCase().replaceAll('-', ''))) {
            pageIds.add(metadata.pageId.toLowerCase());
          }
          const target = typeof metadata.redirectUrl === 'string' && parseWebUrl(metadata.redirectUrl);
          if (metadata.requiresRedirect === true && target && target.protocol === 'https:' &&
              pageUrl.protocol === 'https:' && target.origin !== pageUrl.origin) replacements.push(target.href);
        } catch { /* Malformed navigation data declares no destination. */ }
      }
      for (const match of code.matchAll(/\$\(\s*['"]\.([\w-]+)['"]\s*\)\.text\(\s*[\w$]+\s*\)/g)) substitutedClasses.add(match[1]);
      if (!rendered) for (const match of code.matchAll(/\.(?:addClass|removeClass)\(\s*['"]([\w-]+)['"]\s*\)/g))
        toggledClasses.add(match[1]);
      if (!rendered && /\.style\.display\s*=\s*['"]block['"]/.test(code)) {
        for (const match of code.matchAll(/getElementsByClassName\(\s*['"]([\w-]+)['"]\s*\)/g)) visibilityClasses.add(match[1]);
      }
      if (!rendered && /\bcreateTreeWalker\s*\(/.test(code) && /\bSHOW_TEXT\b/.test(code) &&
          /\.nodeValue\s*=(?!=)/.test(code) && /\.replace(?:All)?\s*\(/.test(code)) rewritesVisibleText = true;
      for (const match of code.matchAll(/document\.getElementById\(\s*['"]([\w-]+)['"]\s*\)\.innerHTML\s*=\s*[\w$]+\s*;/g)) {
        insertedBodyIds.add(match[1]);
      }
      const wrapper = /^self\.__next_f\.push\((\[1,[\s\S]*\])\);?$/.exec(code);
      if (wrapper) {
        try {
          const chunk = JSON.parse(wrapper[1]);
          if (chunk.length === 2 && typeof chunk[1] === 'string') flight.push(chunk[1]);
        } catch { /* Ignore non-data scripts. */ }
      }
    }
    if (tag === 'script' && !hasSerializedParagraphs && attribute(node, 'src') === undefined) {
      const data = node.childNodes.map(child => 'value' in child ? child.value : '').join('');
      // Hydration data is a readiness signal only. Never cite script contents.
      hasSerializedParagraphs = /\\u003cp\b[\s\S]*?\\u003cp\b/i.test(data);
    }
    if (tag === 'div' && children(node).length === 2) {
      const [control, region] = children(node);
      if (control.tagName === 'details' && children(control).length === 1 &&
          children(control)[0].tagName === 'summary' && attribute(region, 'role') === 'region') {
        disclosureRegions.add(region);
      }
    }
    if (tag === 'meta' && node.parentNode && 'tagName' in node.parentNode && node.parentNode.tagName === 'head' &&
        attribute(node, 'http-equiv')?.trim().toLowerCase() === 'refresh') {
      const content = attribute(node, 'content') ?? '';
      const redirect = /^\s*0\s*;\s*url\s*=\s*(?:"([^"#]+)"|'([^'#]+)'|([^"'#\s]+))\s*$/i.exec(content);
      if (redirect) replacements.push(redirect[1] ?? redirect[2] ?? redirect[3]);
    }
    if (tag === 'script' && attribute(node, 'src') === undefined && attribute(node, 'nomodule') === undefined &&
        /^(?:text\/javascript|application\/javascript)?$/i.test(attribute(node, 'type') ?? '') &&
        node.parentNode && 'tagName' in node.parentNode && ['head', 'body'].includes(node.parentNode.tagName)) {
      const script = node.childNodes.map(child => 'value' in child ? child.value : '').join('')
        .split(/\r\n|[\r\n\u2028\u2029]/u).filter(line => !line.trimStart().startsWith('//')).join('\n').trim();
      const match = /^(?:window\.)?location\.replace\(\s*(['"])([^'"\\\s]+)\1\s*\)\s*;?$/.exec(script);
      if (match) replacements.push(match[2]);
      const assignment = /^(?:window\.)?location\.href\s*=\s*(['"])([^'"\\\s]+)\1\s*;?$/.exec(script);
      if (assignment) replacements.push(assignment[2]);
      const guarded = /^try\s*\{\s*(?:window\.)?location\.href\s*=\s*(['"])([^'"\\\s]+)\1\s*;?\s*\}\s*catch\s*\(\s*(\w+)\s*\)\s*\{\s*(?:console\.(?:log|error|warn)\(\s*\3\s*\)\s*;?)?\s*\}\s*;?$/.exec(script);
      if (guarded) replacements.push(guarded[2]);
    }
    if (styledHidden(node) && !disclosureRegions.has(node)) {
      // Some accordions animate a wrapper around their named panel. Include
      // only a wrapper whose entire content belongs to that controlled region.
      const content = children(node).filter(child => child.tagName !== 'style');
      const panel = content.length === 1 ? content[0] : undefined;
      if (!panel || attribute(panel, 'role') !== 'region' || !disclosureIds.has(attribute(panel, 'id') ?? '') ||
          node.childNodes.some(child => 'value' in child && child.value.trim())) return false;
      disclosureRegions.add(node);
    }
    if (tag === 'script' || tag === 'style' || tag === 'template' || attribute(node, 'hidden') !== undefined ||
        attribute(node, 'aria-hidden') === 'true') return false;
    if (tag === 'button' && attribute(node, 'aria-expanded') !== undefined) {
      const id = attribute(node, 'aria-controls');
      if (id) disclosureIds.add(id);
    }
    if (tag === 'title' && !title) title = textOf(node);
    if (tag === 'main' || attribute(node, 'role') === 'main') main ??= node;
    if (attribute(node, 'id') && /^h[1-6]$/.test(tag) && '#' + attribute(node, 'id') === pageUrl.hash &&
        /^(?:privacy policy|terms of service|隐私政策|用户协议)$/i.test(textOf(node))) linkedPolicyHeading = node;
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
    if (tag === 'div' && attribute(node, 'class')?.split(/\s+/).some(token => ['article', 'agreement', 'main', 'mainbox'].includes(token))) {
      legacyArticles.push(node);
    }
    if (tag === 'div') {
      if (/^(?:__next|(?:[\w]+[-_])?(?:app|root|mount))$/i.test(attribute(node, 'id') ?? ''))
        applicationMount = true;
      if (attribute(node, 'id') && !node.childNodes.some(child =>
        'tagName' in child || ('value' in child && child.value.trim())) && node.parentNode && 'tagName' in node.parentNode) {
        const peers = children(node.parentNode);
        const previous = peers[peers.indexOf(node) - 1];
        if (previous && previous.tagName === 'p' &&
            /(?:以下|如下)[^。！？\n]{0,60}(?:第三方|SDK|服务商)[^。！？\n]{0,30}[：:]$/iu.test(textOf(previous)))
          needsVisibilityCheck = true;
      }
      const tokens = (attribute(node, 'class') ?? '').split(/\s+/);
      if (attribute(node, 'itemprop')?.split(/\s+/).includes('articleBody') ||
          tokens.some(token => /^(?:blogpost|post)[-_](?:body|content)$/i.test(token))) authoredBodies.push(node);
      if (tokens.some(token => /^(?:breadcrumbs?|bread-crumbs?)$/i.test(token)) && textOf(node).length < 300)
        omitted.add(node);
      if (tokens.includes('entry-content') || attribute(node, 'id') === 'main-content') entryContents.push(node);
      if (tokens.includes('details')) contentRoots.push(node);
      // Rich-text widgets can contain only hydration data until the page renders.
      // Select their visible DOM, leaving embedded JSON out of the evidence.
      if (attribute(node, 'data-module')?.toLowerCase() === 'wysiwyg' ||
          (tokens.includes('ql-editor') && tokens.includes('rich-text-container') && textOf(node).length >= 200) ||
          (tokens.includes('rich-text-renderer') && children(node).some(el => el.tagName === 'h1') && textOf(node).length >= 500))
        richTextWidgets.push(node);
      if ([...tokens, attribute(node, 'id') ?? ''].some(token =>
        /(?:help|article|agreement|policy|document|terms|disclaimer)[-_]?(?:content|text|preview|wrapper)$/i.test(token))) documentMounts.push(node);
    }
    if (tag === 'div' && ['content', 'container'].includes(attribute(node, 'class') ?? '')) proseContainers.push(node);
    if (tag === 'iframe') {
      frames.push(attribute(node, 'src') ?? '');
      frameElements.push(node);
    }
    const href = attribute(node, 'href');
    if (tag === 'link' && href && node.parentNode && 'tagName' in node.parentNode && node.parentNode.tagName === 'head' &&
        attribute(node, 'rel')?.toLowerCase() === 'alternate' && attribute(node, 'type')?.toLowerCase() === 'text/html' &&
        !attribute(node, 'hreflang') && !attribute(node, 'media')) alternates.push(href);
    if (tag === 'base' && href && !baseFound) {
      const resolved = URL.parse(href, url);
      if (resolved && parseWebUrl(resolved.href)) base = resolved.href;
      baseFound = true;
    }
    if (tag === 'a') collectLink(node, surroundingLinks);
  });
  const paragraphs: Paragraph[] = [];
  let hasDeferredText = rewritesVisibleText && /terms|privacy|agreement|隐私|协议/i.test(title);
  let section: string | null = null;
  let pendingHeading: string | null = null;
  let proseCount = 0;
  let parts: string[] = [];
  function flush() {
    const text = tidy(parts.join(''));
    parts = [];
    if (text) {
      paragraphs.push({ id: 'p' + (paragraphs.length + 1), section, text });
      pendingHeading = null;
      proseCount++;
    }
  }
  function retainUnusedHeading() {
    if (pendingHeading) paragraphs.push({ id: 'p' + (paragraphs.length + 1), section: null, text: pendingHeading });
    pendingHeading = null;
  }
  const legacyArticle = legacyArticles.length === 1 && textOf(legacyArticles[0]).length >= 200 ? legacyArticles[0] : undefined;
  const parentSections = new Map<Element, string | null>();
  // Only use a generic wrapper if it is unique and contains substantial prose.
  const wrapper = proseContainers.length === 1 ? proseContainers[0] : undefined;
  const proseRoot = wrapper && textOf(wrapper).length >= 500 ? wrapper : undefined;
  const contentRoot = contentRoots.length === 1 && textOf(contentRoots[0]).length >= 200 ? contentRoots[0] : undefined;
  const mount = documentMounts.length === 1 ? documentMounts[0] : undefined;
  const richText = richTextWidgets.length === 1 ? richTextWidgets[0] : undefined;
  const entry = entryContents.length === 1 && textOf(entryContents[0]).length >= 500 ? entryContents[0] : undefined;
  const legalPage = /terms|privacy|agreement|隐私|协议/i.test(title);
  const authored = legalPage && authoredBodies.length === 1 && textOf(authoredBodies[0]).length >= 20 ? authoredBodies[0] : undefined;
  let insertedBody: Element | undefined;
  if (legalPage && policyApp && insertedBodyIds.size === 1) {
    visit(policyApp, node => {
      if ('tagName' in node && ['article','section','div'].includes(node.tagName) &&
          insertedBodyIds.has(attribute(node, 'id') ?? '')) insertedBody = node;
    });
    if (insertedBody && textOf(policyApp).length - textOf(insertedBody).length > 120) insertedBody = undefined;
  }
  // A title-only main landmark may sit inside the first of several document sections.
  if (main && legalPage && textOf(main).length < 100) {
    let ancestor: Node | null = main;
    while (ancestor && 'tagName' in ancestor && ancestor.tagName !== 'section') ancestor = ancestor.parentNode;
    const group = ancestor && 'parentNode' in ancestor ? ancestor.parentNode : undefined;
    if (group && 'tagName' in group) {
      const sections = children(group);
      if (sections[0] === ancestor && sections.every(el => el.tagName === 'section') &&
          sections.slice(1).some(el => textOf(el).length >= 500)) main = group;
    }
  }
  const published = legalPage && flight.length && (emptyPanels.size || hasSerializedParagraphs)
    ? publishedContent(flight, headings, url, title) : undefined;
  for (const [id, panel] of emptyPanels) {
    const body = published?.panels?.get(id);
    if (!body) continue;
    panel.childNodes = parseFragment(body).childNodes;
    disclosureRegions.add(panel);
  }
  let root: Node = authored ?? main ?? mount ?? (article && !tabPanels.has(article) ? article : undefined) ?? entry ?? insertedBody ?? policyApp ?? legacyArticle ?? contentRoot ?? richText ?? proseRoot ?? tree;
  // Independent writes to a section can include both a nested article
  // and adjacent terms. A single article must not eclipse those siblings.
  if (restoredWrites && article && root === article && article.parentNode?.nodeName === 'section') {
    const group = article.parentNode as Element;
    if (children(group).some(el => el !== article && ['p','div'].includes(el.tagName) && textOf(el))) root = group;
  }
  const linkedDialogs = noticeDialogs.filter(dialog => noticeLabels.has(dialog.label));
  if (!legalPage && noticeLabels.size === 1 && linkedDialogs.length === 1 && !authored && !linkedPolicyHeading) {
    title = linkedDialogs[0].label;
    root = linkedDialogs[0].body;
    const spans = new Map<string, Element>();
    visit(root, node => {
      if (!('tagName' in node)) return;
      if (node.tagName === 'template' || node.tagName === 'noscript') return false;
      const id = attribute(node, 'id');
      if (node.tagName === 'span' && id && !node.childNodes.length) spans.set(id, node);
      if (node.tagName !== 'script' || attribute(node, 'src') !== undefined) return;
      const type = attribute(node, 'type')?.trim().toLowerCase();
      if (type && type !== 'text/javascript' && type !== 'application/javascript') return;
      const code = node.childNodes.map(child => 'value' in child ? child.value : '').join('').trim();
      // Some notices fill otherwise empty inline spans with plain text after
      // parsing. Accept only complete sequences of unconditional literal writes.
      const write = /document\.getElementById\(\s*(['"])([\w-]+)\1\s*\)\.(?:innerText|textContent)\s*=\s*(['"])([^'"\\\r\n]*)\3\s*;?/g;
      if (allowInline && code.startsWith('document.getElementById(') && !code.replace(write, '').trim()) {
        for (const m of code.matchAll(write)) {
          const span = spans.get(m[2]);
          if (span) span.childNodes = [{nodeName: '#text', value: m[4], parentNode: span}];
        }
      }
    });
  }
  if (legalPage && article && root === article && article.parentNode?.nodeName === 'section') {
    const first = article.parentNode as Element;
    const siblings = first.parentNode && 'tagName' in first.parentNode ? children(first.parentNode) : [];
    const sections: Element[] = [];
    for (const sibling of siblings.slice(siblings.indexOf(first))) {
      if (sibling.tagName !== 'section' || children(sibling).length !== 1 || children(sibling)[0].tagName !== 'article') break;
      let heading = '';
      visit(sibling, node => { if (!heading && 'tagName' in node && /^h[1-6]$/.test(node.tagName)) heading = node.tagName; });
      if (sections.length ? !/^h[2-6]$/.test(heading) : heading !== 'h1') break;
      sections.push(sibling);
    }
    if (sections.length > 1) root = { nodeName: '#document-fragment', childNodes: sections };
  }
  if (!legalPage && linkedPolicyHeading?.parentNode) {
    const level = linkedPolicyHeading.tagName;
    const siblings = linkedPolicyHeading.parentNode.childNodes;
    const start = siblings.indexOf(linkedPolicyHeading);
    const next = siblings.findIndex((node, i) => i > start && 'tagName' in node &&
      /^h[1-6]$/.test(node.tagName) && node.tagName <= level);
    if (next > start) root = { nodeName: '#document-fragment', childNodes: siblings.slice(start, next) };
  }
  const sectionControls = new Set(disclosureButtons.filter(button =>
    regionLabels.get(attribute(button, 'aria-controls')!)?.split(/\s+/).includes(attribute(button, 'id')!)));
  // Site-wide menus often precede the actual document and can exhaust the
  // link cap before even the first appendix. Reserve the cap for prose first.
  let inChrome = 0;
  const chrome = new Set(['header', 'footer', 'aside']);
  function checkVisibility(node: Element) {
    if (rendered || needsVisibilityCheck) return;
    const match = possiblyHidden.size && matchesVisibilityHint(node, possiblyHidden, tree.mode === 'quirks');
    if ((match || visualEffect.test(attribute(node, 'style') ?? '')) &&
        !disclosureIds.has(attribute(node, 'id') ?? '') && !disclosureRegions.has(node) && textOf(node))
      needsVisibilityCheck = true;
  }
  visit(root, node => {
    if ('value' in node && node.nodeName === '#text') parts.push(node.value);
    if (!('tagName' in node)) return;
    if (sectionControls.has(node) && !styledHidden(node) && attribute(node, 'hidden') === undefined &&
        attribute(node, 'aria-hidden') !== 'true') {
      flush();
      parts.push(textOf(node, true, checkVisibility));
      flush();
      return false;
    }
    if (visibilityClasses.size && styledHidden(node) &&
        attribute(node, 'class')?.split(/\s+/).some(name => visibilityClasses.has(name)) && textOf(node, true).length >= 80)
      needsVisibilityCheck = true;
    if (node.tagName === 'tr' && attribute(node, 'class')?.split(/\s+/).some(name => toggledClasses.has(name)) &&
        textOf(node).length >= 40) needsVisibilityCheck = true;
    if (!rendered && node.tagName === 'script' && node.parentNode && 'tagName' in node.parentNode &&
        node.parentNode.tagName === 'p' && !attribute(node, 'src') &&
        node.childNodes.some(child => 'value' in child && /\bdocument\.write(?:ln)?\s*\(/.test(child.value))) {
      // An omitted amount or deadline changes the meaning of the clause.
      needsVisibilityCheck = true;
      hasDeferredText = true;
    }
    // An inline action can be part of a clause ("open the cookie preferences
    // center"). Keep its label when it sits within a sentence.
    const inlineLabel = node.tagName === 'button' && attribute(node, 'type') === 'button' &&
      node.parentNode && 'tagName' in node.parentNode && node.parentNode.tagName === 'p' &&
      node.parentNode.childNodes.some(child => 'value' in child && child.value.trim().length >= 20);
    if (node.tagName === 'aside' && isDocumentMenu(node)) return false;
    if (omitted.has(node) || (skip.has(node.tagName) && !inlineLabel && !proseLabel(node)) || (node.tagName === 'form' && isEntryForm(node)) ||
        (!disclosureRegions.has(node) && (styledHidden(node) || attribute(node, 'hidden') !== undefined || attribute(node, 'aria-hidden') === 'true') &&
          !disclosureIds.has(attribute(node, 'id') ?? ''))) return false;
    if (chrome.has(node.tagName)) inChrome++;
    if (!inChrome && node.tagName === 'a') collectLink(node, links);
    checkVisibility(node);
    if (!rendered && node.tagName === 'p' && attribute(node, 'class')?.split(/\s+/).includes('visually-hidden')) needsVisibilityCheck = true;
    if (!rendered && !visibilityUncertain && attribute(node, 'class') && textOf(node)) visibilityUncertain = true;
    if (tabPanels.has(node)) parentSections.set(node, section);
    if (node.tagName === 'span' && /^x{2,}$/i.test(textOf(node).trim()) &&
        attribute(node, 'class')?.split(/\s+/).some(name => substitutedClasses.has(name))) needsVisibilityCheck = true;
    if (attribute(node, 'data-cfemail') && /^\[email\s+protected\]$/i.test(textOf(node))) {
      const contact = publishedContact(node);
      if (contact) { parts.push(contact); return false; }
      hasDeferredText = true;
    }
    if (tabTitles.has(node) || /^h[1-6]$/.test(node.tagName)) {
      flush();
      const heading = textOf(node, true, checkVisibility);
      if (/^\d+(?:\.\d+)+\s+\S/u.test(heading) || /(?:更新|生效|施行|修订)日期\s*[:：为]/u.test(heading)) {
        parts.push(heading);
        flush();
      } else if (heading) {
        retainUnusedHeading();
        section = pendingHeading = heading;
      }
      return false;
    }
    if (block.has(node.tagName)) flush();
  }, node => {
    if (block.has(node.tagName)) flush();
    if (parentSections.has(node)) section = parentSections.get(node) ?? null;
    if (chrome.has(node.tagName)) inChrome--;
  });
  for (const [href, label] of surroundingLinks) {
    if (links.size >= 150) break;
    if (!links.has(href)) links.set(href, label);
  }
  flush();
  if (proseCount) retainUnusedHeading();
  else paragraphs.length = 0;
  if (legalPage && paragraphs.length && titleDates.length === 1 &&
      !paragraphs.some(p => p.text.includes(titleDates[0]) || p.section === titleDates[0])) {
    paragraphs.unshift({ id: 'p0', section: title, text: titleDates[0] });
  }
  function sameOriginDocument(values: string[]) {
    const target = values.length === 1 && values[0] ? URL.parse(values[0], base) : null;
    if (!target) return;
    if (!/^#!?\//.test(target.hash)) target.hash = '';
    if (target.protocol === 'https:' && target.origin === new URL(url).origin && parseWebUrl(target.href) &&
        target.href !== url.split('#')[0]) return target.href;
  }
  const documentFrame = sameOriginDocument(frames);
  const indexedFrames: {url: string; title: string}[] = [];
  const group = frameElements[0]?.parentNode;
  if (!pageUrl.hash && group && frames.length >= 2 && frames.length <= 4 &&
      !paragraphs.some(p => p.text.length >= 120) &&
      frameElements.every(frame => frame.parentNode === group)) {
    const labels: string[] = [];
    visit(group, node => {
      if (!('tagName' in node) || node.tagName !== 'a' || !/^#[\w-]+$/.test(attribute(node, 'href') ?? '')) return;
      const title = textOf(node).trim();
      if (title.length <= 90 && /隐私|个人信息|privacy|terms of (?:use|service)/iu.test(title)) labels.push(title);
    });
    if (labels.length === frames.length && new Set(labels).size === labels.length) {
      for (const [i, value] of frames.entries()) {
        const target = URL.parse(value, base);
        if (!target || target.protocol !== 'https:' || target.port || !parseWebUrl(target.href)) break;
        indexedFrames.push({url: target.href, title: labels[i]});
      }
    }
  }
  // A meta refresh and a JS fallback often declare the very same move.
  // Compare resolved URLs including the query and SPA route. Conflicting
  // destinations must never resurrect the old document or select a variant.
  const moves = [...new Set(replacements.map(value => URL.parse(value, base)?.href ?? value))];
  const replacement = sameOriginDocument(moves);
  if (!replacement && moves.some(value => {
    const destination = URL.parse(value, base);
    return destination && ['http:', 'https:'].includes(destination.protocol) && destination.origin !== pageUrl.origin;
  })) {
    // An unconditional document move invalidates the old page's clauses.
    // Keep cross-origin script navigation outside the static reader.
    const destination = moves.length === 1 ? URL.parse(moves[0]) : undefined;
    return { url, title, links: [], paragraphs: [], movedOffOrigin: true,
      ...(destination && parseWebUrl(destination.href) && { publishedDestination: destination.href }) };
  }
  if (moves.length > 1) return { url, title, links: [], paragraphs: [], awaitingPublishedProse: true };
  const htmlAlternate = sameOriginDocument(alternates);
  // Some documents ship several editions under identical headings. A script
  // chooses the visible sibling. Never concatenate them while that choice
  // is pending, even when each revision already contains complete clauses.
  if (/\.style\.display\s*=\s*['"]none['"]/.test(html) && /\.style\.display\s*=\s*['"]block['"]/.test(html)) {
    const siblings = new Map<Node, Set<string>>();
    const ids = new Set(Array.from(html.matchAll(/(['"])#([\w-]+)\1/g), match => match[2]));
    visit(tree, node => {
      if (!('tagName' in node)) return;
      if (styledHidden(node) || attribute(node, 'hidden') !== undefined) return false;
      const id = attribute(node, 'id');
      if (!id || !ids.has(id) || !node.parentNode) return;
      const heading = children(node).find(child => child.tagName === 'h1');
      if (!heading) return;
      const title = textOf(heading);
      if (!/隐私|個人資料|个人信息|privacy|agreement|协议/iu.test(title)) return;
      const seen = siblings.get(node.parentNode) ?? new Set<string>();
      if (seen.has(title)) needsVisibilityCheck = true;
      seen.add(title);
      siblings.set(node.parentNode, seen);
    });
  }
  // Hydration can place document metadata inside a hidden staging container.
  // Its alternate URLs are evidence of language routing, never policy prose.
  if (hasDeferredText && html.includes('hreflang')) visit(tree, node => {
    if (!('tagName' in node) || node.tagName !== 'link' || attribute(node, 'rel')?.toLowerCase() !== 'alternate') return;
    const lang = attribute(node, 'hreflang') ?? '';
    const dest = URL.parse(attribute(node, 'href') ?? '', base);
    if (/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(lang) && dest?.origin === pageUrl.origin &&
        dest.pathname.toLowerCase() === '/' + lang.toLowerCase() + pageUrl.pathname.toLowerCase()) hasLanguageRoutes = true;
  });
  // Publishers also use an empty #App beside a complete static agreement.
  // A dedicated document container can hold a table instead of dated prose.
  const publishedDocument = root === mount && paragraphs.length >= 3 &&
    /隐私|个人信息|协议|条款|声明|权限|共享|算法|privacy|terms|agreement/iu.test(title) &&
    paragraphs.some(p => p.text.length >= 35 && /[。！：]|[.!:]($|\s)/u.test(p.text)) &&
    paragraphs.reduce((sum, p) => sum + p.text.length, 0) >= 200;
  const separateArticle = (root === main || root === article || root === mount) &&
    paragraphs.some(p => /隐私|用户协议|条款|声明|privacy|terms|agreement/iu.test(p.section ?? title) &&
      /[。！？]|[.!?]$/u.test(p.text) && p.text.length >= 6);
  const separatePolicy = root !== policyApp && legalPage &&
    paragraphs.slice(0, 5).some(p => /(?:更新|生效)(?:日期|时间)\s*[:：]/u.test(p.text)) &&
    paragraphs.slice(0, 12).some(p => /本(?:隐私政策|政策|协议)|this (?:privacy policy|agreement)/iu.test(p.text)) &&
    paragraphs.filter(p => p.text.length >= 80).length >= 4;
  const shell = applicationMount && hasExecutableScripts && paragraphs.length <= 3 &&
    paragraphs.every(p => p.text.length <= 50 && !/[。！？]|[.!?]$/u.test(p.text.replace(/[.…]{2,}$/, '')));
  const awaitingPublishedProse = shell || needsVisibilityCheck || (localizedText && offersChinese && !/^zh\b/i.test(language)) ||
    !!policyApp && !textOf(policyApp).trim() && !separatePolicy && !publishedDocument && !separateArticle ||
    hasSerializedParagraphs && /terms|privacy|agreement|隐私|协议/i.test(title) &&
    !paragraphs.some(paragraph => paragraph.text.length >= 140);
  if (awaitingPublishedProse && published?.document) {
    const content = extractPage('<main>' + published.document + '</main>', url);
    if (content.paragraphs.length) return { ...content, title };
  }
  // Signals describe structure, not completeness. An arbitrary empty div is not
  // a content root, and a script alone does not make published prose unreadable.
  const emptyContentRoot = root !== tree && 'tagName' in root && !textOf(root).trim();
  const titleOnly = !!title && paragraphs.length > 0 &&
    paragraphs.every(p => p.text.replace(/\s/gu, '') === title.replace(/\s/gu, ''));
  return { url, title: title || new URL(url).hostname, paragraphs,
    ...((emptyContentRoot || titleOnly || hasExecutableScripts || visibilityUncertain) && {
      contentSignals: { emptyContentRoot, titleOnly, hasExecutableScripts, visibilityUncertain },
    }), ...(hasDeferredText ? { hasDeferredText: true } : {}),
    ...(rewritesVisibleText && legalPage ? { rewritesVisibleText: true } : {}),
    ...(hasSignInField ? { hasSignInField: true } : {}),
    ...(hasUrlSelectedPanels ? { hasUrlSelectedPanels: true } : {}),
    ...(hasLanguageRoutes ? { hasLanguageRoutes: true as const } : {}),
    ...(awaitingPublishedProse ? { awaitingPublishedProse: true } : {}),
    ...(documentFrame && { documentFrame }),
    ...(indexedFrames.length >= 2 && indexedFrames.length === frames.length && { indexedFrames }),
    ...(pageIds.size === 1 && { publishedPageId: [...pageIds][0] }),
    ...(replacement && { replacement }), ...(htmlAlternate && { htmlAlternate }),
    links: Array.from(links, ([url, label]) => ({ url, label })) };
}
