import { maxBrowserTextBytes, type BrowserReadResult } from '../../src/contracts.ts';
import { secureCaptureUrl } from '../../src/link-import.ts';

// Executed in the isolated world of the top frame. Return visible policy text
// only; never serialize the document, form values, cookies or page state.
export function visiblePolicy(origin: string, expectedUrl?: string) {
  if (location.origin !== origin || document.readyState === 'loading') return;
  let finalUrl = location.href;
  if (expectedUrl && finalUrl !== expectedUrl) {
    const current = new URL(finalUrl);
    if (!/^#[A-Za-z][\w-]*$/.test(current.hash) || !document.getElementById(current.hash.slice(1))) return;
    current.hash = '';
    if (current.href !== expectedUrl) return;
    finalUrl = expectedUrl;
  }
  function extract(document: Document, browserTitle = document.title.trim()) {
    const policyTitle = (label: string) => {
      const title = label.normalize('NFKC').trim().replace(/^《([^《》]+)》$/u, '$1').replace(/\s*\([^()\n]{1,24}\)\s*$/u, '').trimEnd();
      return label.length <= 90 && /(?:隐私(?:保护协议|权政策|信息保护政策|保护政策|政策|条款|声明|保护声明|保护指引|保护白皮书)|个人信息(?:清单|收集清单|保护政策|处理规则|保护规则(?:及监护人须知)?)|(?:用户|服务|使用)协议|服务条款)$/u.test(title);
    };
    if (document.body && document.body.innerText.trim().length < 160 &&
        !document.body.querySelector('form,input,textarea,[contenteditable=true]')) {
      const viewers = [...document.querySelectorAll<HTMLIFrameElement>('iframe[src]')].filter(el =>
        el.checkVisibility() && el.getBoundingClientRect().height >= innerHeight * 0.45 &&
        el.getBoundingClientRect().width >= innerWidth * 0.55);
      if (viewers.length === 1) {
        const viewer = viewers[0];
        const pdf = URL.parse(viewer.src);
        const title = viewer.title.trim();
        if (pdf?.protocol === 'https:' && !pdf.username && !pdf.password && !pdf.port && !pdf.search &&
            !pdf.hash && /\.pdf$/i.test(pdf.pathname) &&
            (policyTitle(title) || /^(?:privacy (?:policy|notice)|terms of (?:use|service))$/iu.test(title))) {
          return { title, finalUrl, text: '', pdfUrl: pdf.href };
        }
      }
    }
    // A standalone document app can share the page with an unrelated site
    // header. Match its own title and dated introduction before reading the app.
    if (policyTitle(browserTitle)) {
      const labels = [...document.querySelectorAll<HTMLElement>('p,strong,b,h1,h2')]
        .filter(el => !el.childElementCount && el.checkVisibility() && el.innerText.trim() === browserTitle);
      if (labels.length === 1) {
        let body = '';
        for (let el = labels[0].parentElement; el && el !== document.body; el = el.parentElement) {
          if (el.querySelector('nav,header,footer,aside,form,input,textarea,[contenteditable=true]')) break;
          const text = el.innerText.trim();
          const intro = text.slice(0,650);
          if (!intro.startsWith(browserTitle) && !/^(?:版本更新提示|更新提示)[：:]/u.test(intro)) break;
          if (intro.includes(browserTitle) && /(?:更新|生效)(?:日期|时间)/u.test(intro) && text.length <= 240_000 &&
              text.split(/\n+/u).filter(line => line.length >= 60).length >= 4) body = text;
        }
        if (body) return { title: browserTitle, text: body, finalUrl };
      }
    }
    // Standalone agreement viewers may have an empty browser title, a language
    // link, or update dates before the introduction. Scope capture to the
    // document container with the dated opening and substantial policy prose.
    const dated = /(?:更新|发布|生效)(?:日期|时间)\s*[:：]\s*\d{4}/u;
    if (policyTitle(browserTitle)) {
      const titles = [...document.querySelectorAll<HTMLElement>('h1')].filter(h => h.checkVisibility() &&
        /隐私|个人信息保护/u.test(h.innerText) && h.innerText.length <= 90);
      if (titles.length === 1) {
        for (let el = titles[0].parentElement; el && el !== document.body; el = el.parentElement) {
          if (el.querySelector('nav,footer,aside,form,input,textarea,[contenteditable=true]')) break;
          const text = el.innerText.trim();
          if (!text.startsWith(titles[0].innerText.trim())) break;
          if (text.length <= 240_000 && dated.test(text.slice(0,140)) &&
              text.slice(0,480).includes('《' + browserTitle + '》') && el.querySelectorAll('p').length >= 8)
            return {title: browserTitle, text, finalUrl};
        }
      }
    }
    const mainDocuments = document.querySelectorAll<HTMLElement>('main,article,.ql-editor:not([contenteditable=true])');
    if (policyTitle(browserTitle) && mainDocuments.length === 1) {
      const main = mainDocuments[0];
      const text = main.innerText.trim();
      if (main.checkVisibility() && !main.querySelector('form,nav,footer,aside,input,textarea,[contenteditable=true]') &&
          dated.test(text.slice(0, 80)) && text.slice(0, 400).includes(browserTitle) &&
          text.length <= 240_000 && text.split(/\n+/u).filter(line => line.length >= 45).length >= 6) {
        return { title: browserTitle, text, finalUrl };
      }
    }
    // Some document viewers put the title in the tab and start the article
    // with a revision notice, followed by dated, numbered policy sections.
    if (policyTitle(browserTitle)) {
      for (const first of document.querySelectorAll<HTMLElement>('h1,h2,h3')) {
        if (!first.checkVisibility() || !/^一[、．.].*(?:隐私|个人信息)/u.test(first.innerText.trim())) continue;
        for (let el = first.parentElement; el && el !== document.body; el = el.parentElement) {
          if (el.querySelector('nav,footer,aside,form,input,textarea,[contenteditable=true]')) break;
          const text = el.innerText.trim();
          if (text.length > 240_000) break;
          if (dated.test(text.slice(0, 320)) && /隐私政策/u.test(text.slice(0, 100)) &&
              el.querySelectorAll('p').length >= 8 && [...el.querySelectorAll<HTMLElement>('h1,h2,h3')]
                .some(h => h.checkVisibility() && /^二[、．.]/u.test(h.innerText.trim()))) {
            return { title: browserTitle, text, finalUrl };
          }
        }
      }
    }
    const labels = [...document.querySelectorAll<HTMLElement>('h1,h2,h3,p,strong,b,span:only-child')].filter(el => {
      const label = el.innerText?.trim() ?? '';
      return label.length > 0 && label.length <= 90 && el.checkVisibility() &&
        (policyTitle(label) || (/privacy/i.test(location.pathname) && dated.test(label)));
    });
    for (const label of labels) {
      let candidate: { title: string; text: string; finalUrl: string } | undefined;
      for (let el = label.parentElement; el && el !== document.body; el = el.parentElement) {
        if (el.querySelector('nav,footer,aside,form,input,textarea,[contenteditable=true]')) break;
        const text = el.innerText.trim();
        const opening = text.slice(0, 320);
        const first = label.innerText.trim();
        const at = opening.indexOf(first);
        if (at < 0 || (at > 0 && !/^(?:English Version|中文版|下载)$/iu.test(opening.slice(0, at).trim()))) break;
        if (!dated.test(opening) || text.length > 240_000 ||
            text.split(/\n+/u).filter(line => line.length >= 45).length < 4) continue;
        const named = policyTitle(first);
        if (!named && !(at === 0 && /(?:制定|本)[^。\n]{0,12}隐私政策/u.test(opening))) continue;
        candidate = {title: named ? first : '隐私政策', text, finalUrl};
      }
      if (candidate) return candidate;
    }
    const legal = /privacy (?:and cookies? )?(?:policy|notice|statement)|terms (?:of|and)|(?:user|licen[cs]e|service) agreement|^EULA$|^Datenschutz(?:erklärung)?$|隐私政策|隐私条例|隐私声明|用户协议|服务条款/i;
    let headings = [...document.querySelectorAll<HTMLElement>('h1,[role=heading][aria-level="1"]')]
      .filter(h => h.checkVisibility() && legal.test(h.innerText));
    let standalone = false;
    if (!headings.length) {
      // A document title can be styled text above the revision date while
      // semantic headings are reserved for the individual clauses.
      const titles = [...document.querySelectorAll<HTMLElement>('div:first-child,p:first-child')].filter(el =>
        !el.childElementCount && /(?:privacy policy|terms of (?:use|service))$/iu.test(el.textContent.trim()) &&
        el.textContent.trim().length <= 90 && el.checkVisibility());
      for (const label of titles) {
        const root = label.parentElement;
        if (!root || root === document.body || root.querySelector('form,input,textarea,[contenteditable=true],nav,footer,aside') ||
            root.querySelectorAll('p').length < 4 || root.querySelectorAll('h1,h2,h3').length < 2) continue;
        const text = root.innerText.trim();
        if (text.length >= 500 && text.length <= 240_000 && text.startsWith(label.innerText.trim()) &&
            /^\s*(?:last updated|effective date)\s*:\s*\d{4}/iu.test(text.slice(label.innerText.trim().length))) {
          return { title: label.innerText.trim(), text, finalUrl };
        }
      }
    }
    if (!headings.length) {
      // A standalone policy may use a lower-level heading or a styled title paragraph.
      headings = [...document.querySelectorAll<HTMLElement>('h2,h3,p')].filter(el => {
        if (!el.checkVisibility() || el.closest('nav,footer,aside,form')) return false;
        const label = el.innerText.trim();
        if (!policyTitle(label) && !(el.tagName === 'H2' && label.length <= 90 && legal.test(label))) return false;
        if (el.tagName !== 'P' || label === browserTitle) return true;
        const container = el.parentElement;
        if (!container || container === document.body || container.firstElementChild !== el ||
            container.querySelector('form,textarea,input,[contenteditable=true]')) return false;
        const introduction = container.innerText.slice(label.length, label.length + 120);
        return /(?:更新|生效).{0,8}日期/u.test(introduction) && container.querySelectorAll('p').length >= 4;
      });
      standalone = true;
    }
    // Some standalone policies use styled blocks for both title and prose.
    let blockRoot: HTMLElement | null = null;
    // A document can use a cover section for its title and introductions,
    // followed by separate sections for its clauses inside one main landmark.
    const landmarks = [...document.querySelectorAll<HTMLElement>('main,[role=main]')].filter(el => el.checkVisibility());
    if (landmarks.length === 1) {
      const main = landmarks[0];
      const sections = [...main.children].filter(el => el.tagName === 'SECTION');
      const first = sections[0]?.querySelector<HTMLElement>('h1,h2');
      if (first && sections.length >= 2 && first.checkVisibility() &&
          /^(?:privacy (?:policy|notice|statement)|terms of (?:service|use))$/iu.test(first.innerText.trim()) &&
          main.innerText.trimStart().startsWith(first.innerText.trim()) &&
          sections.slice(1).some(el => el.querySelectorAll('p').length >= 3) &&
          !main.querySelector('form,input,textarea,[contenteditable=true]')) {
        headings = [first];
        blockRoot = main;
      }
    }
    // Some publishers render a notice as a sequence of peer sections, with
    // the document title in the first and the clauses in subsequent sections.
    const firstSections = [...document.querySelectorAll<HTMLElement>('section:first-child > h1,section:first-child > h2')]
      .filter(el => el.checkVisibility() && /(?:privacy (?:policy|statement|notice)|terms of (?:service|use))$/iu.test(el.innerText.trim()));
    if (firstSections.length === 1) {
      const label = firstSections[0];
      const group = label.parentElement?.parentElement;
      if (group && group.children.length > 2 && [...group.children].every(el =>
        el.tagName === 'SECTION' && el.querySelector(':scope > h1,:scope > h2,:scope > h3')) &&
        !group.querySelector('form,input,textarea,[contenteditable=true]')) {
        headings = [label]; blockRoot = group;
      }
    }
    if (!headings.length) {
      // Older tabbed viewers pair the selected menu item with a visible sibling
      // panel at the same index. Ignore ambiguous and partially visible layouts.
      const selected = [...document.querySelectorAll<HTMLElement>('[aria-selected=true],.current,.active')]
        .filter(el => el.checkVisibility() && policyTitle(el.innerText.trim()));
      if (selected.length === 1) {
        const label = selected[0];
        const tabs = [...(label.parentElement?.children ?? [])].filter(el => el.tagName === label.tagName);
        for (let menu = label.parentElement; menu && menu !== document.body; menu = menu.parentElement) {
          const sibling = menu.nextElementSibling;
          if (sibling instanceof HTMLElement && sibling.checkVisibility() && tabs.length >= 2 &&
              menu.innerText.trim().length < 180 && !sibling.querySelector('nav,footer,aside,form,input,textarea,[contenteditable=true]')) {
            const text = sibling.innerText.trim();
            if (text.length <= 240_000 && dated.test(text.slice(0, 100)) &&
                text.slice(0, 400).includes('本' + label.innerText.trim()) &&
                text.split(/\n+/u).filter(line => line.length >= 45).length >= 6) {
              return {title: label.innerText.trim(), text, finalUrl};
            }
          }
          const panels = menu.nextElementSibling?.children;
          if (!panels || tabs.length < 2 || panels.length !== tabs.length) continue;
          const panel = panels[tabs.indexOf(label)];
          if (!(panel instanceof HTMLElement) || !panel.checkVisibility() ||
              [...panels].filter(el => el.checkVisibility()).length !== 1 ||
              panel.querySelector('form,input,textarea,[contenteditable=true]') ||
              panel.innerText.trim().length < 500) continue;
          headings = [label]; blockRoot = panel; break;
        }
      }
    }
    if (!headings.length) {
      const candidates = [...document.querySelectorAll<HTMLElement>('div,span')].filter(el => {
        if (el.childElementCount || !el.checkVisibility() || !policyTitle(el.innerText.trim())) return false;
        const parent = el.parentElement;
        if (!parent || parent.firstElementChild !== el || parent.closest('nav,aside,footer,form') ||
            parent.querySelector('form,input,textarea,[contenteditable=true]')) return false;
        const text = parent.innerText.trim();
        return /(?:更新|生效|发布).{0,8}(?:日期|时间)/u.test(text.slice(0,260)) &&
          text.split(/\n+/u).filter(line => line.length >= 40).length >= 4;
      });
      if (candidates.length === 1) { headings = candidates; blockRoot = candidates[0].parentElement; }
    }
    // Document viewers can put the title in a table of contents beside the dated body.
    if (!headings.length) {
      const matches = [...document.querySelectorAll<HTMLElement>('nav,aside,[role=navigation],[class*="-nav"],[class~="side-bar"]')]
        .flatMap(index => {
          const body = index.nextElementSibling;
          if (!(body instanceof HTMLElement) || !index.checkVisibility() || !body.checkVisibility() ||
              body.querySelector('form,input,textarea,[contenteditable=true]')) return [];
          const label = index.innerText.trim().split('\n')[0].trim();
          if (!policyTitle(label)) return [];
          const text = body.innerText.trim();
          if (!/(?:更新|生效).{0,12}日期|更新日期/u.test(text.slice(0,180)) ||
              text.split(/\n+/u).filter(line => line.length >= 28).length < 3) return [];
          const heading = [...index.querySelectorAll<HTMLElement>('*')].find(el =>
            el.checkVisibility() && !el.childElementCount && el.innerText?.trim() === label);
          return heading ? [{ heading, body }] : [];
        });
      if (matches.length === 1) {
        headings = [matches[0].heading];
        blockRoot = matches[0].body;
      }
    }
    if (!headings.length) {
      const firstLine = document.body.innerText.trimStart().split('\n', 1)[0].trim();
      const charter = /^(?:社区公约|社群公约|社区准则|community guidelines)$/iu;
      if (firstLine.length <= 90 && (policyTitle(firstLine) ||
          (charter.test(firstLine) && browserTitle.toLowerCase().endsWith(firstLine.toLowerCase())))) {
        const title = [...document.querySelectorAll<HTMLElement>('h1,h2,p,div,span')].find(el =>
          !el.childElementCount && el.checkVisibility() && !el.closest('nav,header,footer,form') &&
          el.innerText.trim() === firstLine);
        for (let el = title?.parentElement; el && el !== document.body; el = el.parentElement) {
          if (!el.innerText.trimStart().startsWith(firstLine) || el.querySelector('form,input,textarea,[contenteditable=true]')) break;
          const prose = el.innerText.split(/\n+/u).filter(line => line.trim().length >= 28 && /[。.!?！？]/u.test(line));
          if (title && new Set(prose).size >= 3) { blockRoot = el; headings = [title]; break; }
        }
      }
    }
    if (headings.length > 1) {
      const pageTitle = browserTitle.split(/\s+[|•–—]\s+/)[0].trim().toLowerCase();
      headings = headings.filter(h => h.innerText.trim().toLowerCase() === pageTitle);
    }
    if ((!headings.length || (headings.length === 1 && headings[0].parentElement === document.body)) && policyTitle(browserTitle)) {
      // Some standalone agreements publish the document title only in browser chrome.
      const roots = [...document.querySelectorAll<HTMLElement>('main,article,[role="main"],.main')]
        .filter(el => el.checkVisibility());
      const root = roots.length === 1 ? roots[0] : roots.length === 0 ? document.body : null;
      if (root && !root.querySelector('nav,aside,header,footer,form,input,textarea,[contenteditable=true],[role=dialog]')) {
        const text = root.innerText.trim();
        const lines = [...root.querySelectorAll('p')].filter(p => p.checkVisibility()).map(p => p.innerText.trim());
        if (text.length >= 500 && text.length <= 240_000 && lines.filter(line => line.length >= 40).length >= 3 &&
            lines.join('').length >= text.length * 0.70 && /(?:本协议|本政策|本声明|个人信息)/u.test(text)) {
          return { title: browserTitle, text, finalUrl };
        }
      }
    }
    if (headings.length !== 1) return;
    const heading = headings[0];
    if (/^隐私(?:条例|政策|声明)$/u.test(heading.innerText.trim())) {
      for (let el = heading.parentElement; el && el !== document.body; el = el.parentElement) {
        if (el.querySelector('nav,footer,form,input,textarea,button,details,[contenteditable=true]')) break;
        const text = el.innerText.trim();
        if (!text.startsWith(heading.innerText.trim())) break;
        if (text.length <= 240_000 && /个人(?:信息|数据|资料)/u.test(text) &&
            text.split(/\n+/u).filter(line => line.length >= 35).length >= 5) {
          return {title: heading.innerText.trim(), text, finalUrl};
        }
      }
    }
    let root = blockRoot ?? (standalone ? null : heading.closest<HTMLElement>('main,article,[role=main]'));
    if (!root) {
      root = heading.parentElement;
      // Standalone summaries can lay out all clauses in divs and lists.
      const datedIntroduction = root?.innerText.trimStart().slice(heading.innerText.trim().length, heading.innerText.trim().length + 100).trimStart();
      if (root && root !== document.body && (heading.innerText.trim() === browserTitle ||
          (legal.test(heading.innerText) && /^(?:last updated|effective date)\b/i.test(datedIntroduction ?? ''))) &&
          root.innerText.trimStart().startsWith(heading.innerText.trim()) &&
          !root.querySelector('form,input,textarea,[contenteditable=true]') &&
          new Set(root.innerText.split(/\n+/u).filter(line => line.trim().length >= 28 && /[。.!?！？]/u.test(line))).size >= 3) {
        blockRoot = root;
      }
      while (!blockRoot && root && root !== document.body && !(root.innerText.length >= 500 &&
        (standalone ? root.innerText.trimStart().startsWith(heading.innerText.trim()) &&
          root.querySelectorAll('p').length >= 3 : root.querySelector('h2,h3') ||
          (root.innerText.trimStart().startsWith(heading.innerText.trim()) && root.querySelectorAll('p').length >= 3))))
        root = root.parentElement;
    }
    if (!root || root === document.body || root.querySelector('input[type=password],textarea,[contenteditable=true]')) return;
    const articles = root.querySelectorAll<HTMLElement>('article');
    if (!root.matches('article,main,[role=main]') && articles.length === 1 &&
        !articles[0].contains(heading) && articles[0].querySelectorAll('p').length >= 3) root = articles[0];
    const controls = [...root.querySelectorAll<HTMLButtonElement>('button[type=button][aria-expanded]')].filter(b =>
      b.checkVisibility() && !b.closest('form,nav,header,footer,aside,[role=dialog]'));
    if (controls.length > 64) return;
    let expanding = false;
    for (const control of controls) {
      const target = control.getAttribute('aria-controls');
      const heading = control.parentElement;
      const sibling = heading?.matches('h2,h3,h4,h5,h6') && heading.nextElementSibling;
      const panel = target ? document.getElementById(target) : sibling || null;
      if (!panel || !root.contains(panel) || panel.getAttribute('role') !== 'region' ||
          !(panel === sibling || (control.id && panel.getAttribute('aria-labelledby') === control.id))) continue;
      if (control.getAttribute('aria-expanded') === 'false') {
        control.click();
        expanding = true;
      } else if (!(panel as HTMLElement).innerText.trim()) return;
    }
    if (expanding) return;
    const text = root.innerText.trim();
    if (text.length < 200 || text.length > 240_000) return;
    return { title: heading.innerText.trim().slice(0, 300), text, finalUrl };
  }
  const direct = extract(document);
  if (direct) return { ...direct, embedded: false };
  // Desktop viewers can render the complete policy in one inline document.
  // Only inspect a visible srcdoc owned by this page, never arbitrary frame URLs.
  const frames = document.querySelectorAll<HTMLIFrameElement>('iframe');
  const frame = frames.length === 1 ? frames[0] : undefined;
  if (!frame?.hasAttribute('srcdoc') || !frame.checkVisibility() ||
      frame.getBoundingClientRect().width < 300 || frame.getBoundingClientRect().height < 300 ||
      document.body.innerText.trim().length >= 160 || document.body.querySelector('form,input,textarea,[contenteditable=true]')) return;
  const inner = frame.contentDocument;
  if (!inner?.body || inner.URL !== 'about:srcdoc' || inner.readyState === 'loading' ||
      inner.querySelector('iframe,form,input,textarea,[contenteditable=true]')) return;
  const embedded = extract(inner, inner.title.trim() || document.title.trim());
  if (embedded) return { ...embedded, embedded: true };
}

// A scrollable document viewer can mount later paragraphs only when they
// approach the viewport. This runs in the temporary reading tab.
export async function readScrollablePolicy({expected, opening, embedded = false}: {expected: string; opening: string; embedded?: boolean}) {
  if (location.href !== expected) return { kind: 'skip' } as const;
  const document = embedded ? globalThis.document.querySelector<HTMLIFrameElement>('iframe[srcdoc]')?.contentDocument : globalThis.document;
  if (!document) return { kind: 'incomplete' } as const;
  const mains = [...document.querySelectorAll<HTMLElement>('main,[role=main]')].filter(el => el.checkVisibility());
  if (mains.length !== 1) return { kind: 'skip' } as const;
  const main = mains[0];
  if (main.innerText.trim() !== opening || main.querySelector('form,input,textarea,[contenteditable=true]') ||
      !main.querySelector('[data-block-id],[aria-posinset]')) return { kind: 'skip' } as const;
  const panes = [main, ...main.querySelectorAll<HTMLElement>('div')].filter(el =>
    el.clientHeight >= 180 && el.scrollHeight > el.clientHeight * 1.3 &&
    /^(auto|scroll)$/.test(getComputedStyle(el).overflowY));
  if (panes.length !== 1) return { kind: 'skip' } as const;
  const pane = panes[0];
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const start = pane.scrollTop;
  // Timers in an inactive tab may fire only once a second.
  const stop = Date.now() + 45_000;
  let bottomSince = 0;
  let previousHeight = 0;
  const lines = (text: string) => text.split(/\n+/u).map(line => line.trim()).filter(Boolean);
  const assembled = lines(opening);
  let assembledLength = opening.length;
  try {
    while (Date.now() < stop && location.href === expected && pane.isConnected) {
      const view = lines(main.innerText);
      const last = assembled[assembled.length - 1];
      const end = view.lastIndexOf(last);
      if (end >= 0 && end + 1 < view.length) {
        let overlap = 1;
        while (end >= overlap && assembled.length > overlap &&
            view[end - overlap] === assembled[assembled.length - 1 - overlap]) overlap++;
        if (overlap < 2 && (last.length < 20 || view.indexOf(last) !== end)) return { kind: 'incomplete' } as const;
        for (const line of view.slice(end + 1)) {
          assembledLength += line.length + 2;
          if (assembledLength > 240_000) return { kind: 'incomplete' } as const;
          assembled.push(line);
        }
      } else if (end < 0 && !assembled.join('\n').includes(view.join('\n'))) {
        return { kind: 'incomplete' } as const;
      }
      if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2 && previousHeight === pane.scrollHeight) {
        if (!bottomSince) bottomSince = Date.now();
        if (Date.now() - bottomSince >= 1100) return { kind: 'full', text: assembled.join('\n\n') } as const;
      } else bottomSince = 0;
      previousHeight = pane.scrollHeight;
      pane.scrollTop += Math.max(100, pane.clientHeight * 0.45);
      await delay(260);
    }
    return { kind: 'incomplete' } as const;
  } finally { pane.scrollTop = start; }
}

export class DestinationPermissionNeeded extends Error {
  readonly source: string;
  readonly target: string;
  constructor(source: string, target: string) {
    super('Destination permission required');
    this.source = source;
    this.target = target;
  }
}

async function requestDestination(source: string, target: URL) {
  if (await chrome.permissions.contains({ origins: [target.origin + '/*'] })) return true;
  // The caller returns an inline prompt after captureSelected's finally closes
  // its background tab. Resume only after a separate user-triggered grant.
  throw new DestinationPermissionNeeded(source, target.href);
}

export async function captureSelected(url: string, expectedUrl?: string): Promise<BrowserReadResult | undefined> {
  const start = secureCaptureUrl(url);
  if (!start || (start.href !== url && !expectedUrl)) return;
  const origin = start.origin;
  const target = expectedUrl ? new URL(expectedUrl) : undefined;
  if (target && (target.protocol !== 'https:' || target.username || target.password ||
      (target.origin === origin && expectedUrl !== start.href && start.href === url && !/^#!?\//.test(target.hash)))) return;
  if (!await chrome.permissions.contains({ origins: [origin + '/*'] })) throw new DestinationPermissionNeeded(url, start.href);
  const tab = await chrome.tabs.create({ url: start.href, active: false });
  if (tab.id === undefined) return;
  const tabId = tab.id;
  try {
    let previous: ReturnType<typeof visiblePolicy>;
    let stableSince = 0;
    let authorized = false;
    let openedExactTarget = false;
    let samePathSince = 0;
    // A client-rendered intermediate page must boot before it can hand off
    // to the verified destination. Direct document reads retain their limit.
    let deadline = Date.now() + (target && target.origin !== origin ? 45_000 : 40_000);
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 450));
      if (target && target.origin !== origin && !authorized) {
        const document = await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
        if (!document?.url) continue;
        const landing = new URL(document.url);
        if (!target.hash && /^#[A-Za-z][\w-]*$/.test(landing.hash)) landing.hash = '';
        if (landing.href !== target.href) {
          // A site may append routing parameters during navigation. Use the
          // published address itself for capture and check it again on load.
          if (!openedExactTarget && landing.origin === target.origin && landing.pathname === target.pathname &&
              !target.search && !target.hash && !landing.hash && landing.search) {
            // Let the app finish canonicalizing its own address before
            // reloading. Reloading during startup can discard its document.
            if (!samePathSince) samePathSince = Date.now();
            if (Date.now() - samePathSince < 10_000) continue;
            openedExactTarget = true;
            if (!await requestDestination(start.href, target)) return;
            await chrome.tabs.update(tabId, { url: target.href });
            deadline = Date.now() + 35_000;
          }
          continue;
        }
        if (!await requestDestination(start.href, target)) return;
        authorized = true;
        deadline = Date.now() + 35_000;
      }
      const [frame] = await chrome.scripting.executeScript({ target: { tabId }, func: visiblePolicy, args: [target?.origin ?? origin, expectedUrl ?? ''] })
        .catch(() => []);
      const now = frame?.result;
      if (!now || previous?.text !== now.text || previous.finalUrl !== now.finalUrl || previous.pdfUrl !== now.pdfUrl || previous.embedded !== now.embedded) stableSince = Date.now();
      // A viewer may display its bundled policy before replacing it with the
      // published revision. Give that first complete-looking text time to settle.
      if (now && Date.now() - stableSince >= 2000 &&
          new TextEncoder().encode(now.text).length <= maxBrowserTextBytes) {
        if (now.pdfUrl) return { url, title: now.title, pdfUrl: now.pdfUrl };
        const [scrolled] = await chrome.scripting.executeScript({target: {tabId}, func: readScrollablePolicy,
          args: [{expected: now.finalUrl, opening: now.text, embedded: now.embedded}]});
        if (!scrolled?.result || scrolled.result.kind === 'incomplete') return;
        const text = scrolled.result.kind === 'full' ? scrolled.result.text : now.text;
        if (new TextEncoder().encode(text).length > maxBrowserTextBytes) return;
        const [anchors] = await chrome.scripting.executeScript({ target: { tabId },
          func: (locationAtRead: string, capturedText: string, embedded: boolean) => {
            if (location.href !== locationAtRead) return [];
            const document = embedded ? globalThis.document.querySelector<HTMLIFrameElement>('iframe[srcdoc]')?.contentDocument : globalThis.document;
            if (!document) return [];
            const links = new Map<string, string>();
            for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
              const label = anchor.innerText.trim();
              const target = URL.parse(anchor.href);
              if (!target || target.protocol !== 'https:' || target.username || target.password ||
                  target.href.length > 2048 || target.href === location.href || !anchor.getClientRects().length ||
                  !label || label.length > 300 || !capturedText.includes(label) || !anchor.checkVisibility()) continue;
              links.set(target.href, label);
              if (links.size >= 150) break;
            }
            return Array.from(links, ([url, label]) => ({ url, label }));
          }, args: [now.finalUrl, text, now.embedded] }).catch(() => []);
        return { url, title: now.title, text, finalUrl: now.finalUrl, links: anchors?.result,
          ...((authorized || start.href !== url || (target?.origin === origin && target.href === now.finalUrl && target.href !== url)) &&
            { authorizedRedirect: true as const }) };
      }
      previous = now;
    }
  } finally { await chrome.tabs.remove(tabId).catch(() => {}); }
}
