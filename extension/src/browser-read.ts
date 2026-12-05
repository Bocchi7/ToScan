import type { BrowserDocument } from '../../src/contracts.ts';
import { secureCaptureUrl } from '../../src/link-import.ts';

// Executed in the isolated world of the top frame. Return visible policy text
// only; never serialize the document, form values, cookies or page state.
export function visiblePolicy(origin: string, expectedUrl?: string) {
  if (location.origin !== origin || (expectedUrl && location.href !== expectedUrl) || document.readyState === 'loading') return;
  const legal = /privacy (?:policy|notice|statement)|terms (?:of|and)|user agreement|隐私政策|隐私声明|用户协议|服务条款/i;
  let headings = [...document.querySelectorAll<HTMLElement>('h1,[role=heading][aria-level="1"]')]
    .filter(h => h.checkVisibility() && legal.test(h.innerText));
  let standalone = false;
  if (!headings.length) {
    // A standalone policy may use a lower-level heading or a styled title paragraph.
    headings = [...document.querySelectorAll<HTMLElement>('h2,h3,p')].filter(el => {
      if (!el.checkVisibility() || el.closest('nav,footer,aside,form')) return false;
      const label = el.innerText.trim();
      return label.length <= 90 && /(?:隐私政策|隐私声明|(?:用户|服务|使用)协议|服务条款)$/.test(label) &&
        (el.tagName !== 'P' || label === document.title.trim());
    });
    standalone = true;
  }
  // Some standalone policies use styled blocks for both title and prose.
  let blockRoot: HTMLElement | null = null;
  if (!headings.length) {
    const firstLine = document.body.innerText.trimStart().split('\n', 1)[0].trim();
    const charter = /^(?:社区公约|社群公约|社区准则|community guidelines)$/iu;
    const policy = /(?:隐私(?:政策|声明|保护指引)|(?:用户|服务|使用)协议|服务条款)$/u;
    if (firstLine.length <= 64 && (policy.test(firstLine) ||
        (charter.test(firstLine) && document.title.toLowerCase().trim().endsWith(firstLine.toLowerCase())))) {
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
    const pageTitle = document.title.split(/\s+[|•–—]\s+/)[0].trim().toLowerCase();
    headings = headings.filter(h => h.innerText.trim().toLowerCase() === pageTitle);
  }
  if (headings.length !== 1) return;
  const heading = headings[0];
  let root = blockRoot ?? (standalone ? null : heading.closest<HTMLElement>('main,article,[role=main]'));
  if (!root) {
    root = heading.parentElement;
    // Standalone summaries can lay out all clauses in divs and lists.
    if (root && root !== document.body && heading.innerText.trim() === document.title.trim() &&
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
  return { title: heading.innerText.trim().slice(0, 300), text, finalUrl: location.href };
}

async function requestDestination(source: string, target: URL) {
  const pattern = target.origin + '/*';
  if (await chrome.permissions.contains({ origins: [pattern] })) return true;
  const page = new URL(chrome.runtime.getURL('popup.html'));
  page.search = new URLSearchParams({ source: new URL(source).origin, redirect: target.origin }).toString();
  const prompt = await chrome.tabs.create({ url: page.href });
  if (prompt.id === undefined) return false;
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 300));
      if (await chrome.permissions.contains({ origins: [pattern] })) return true;
      if (!await chrome.tabs.get(prompt.id).catch(() => null)) return false;
    }
    return false;
  } finally { await chrome.tabs.remove(prompt.id).catch(() => {}); }
}

export async function captureSelected(url: string, expectedUrl?: string): Promise<BrowserDocument | undefined> {
  const start = secureCaptureUrl(url);
  if (!start || (start.href !== url && !expectedUrl)) return;
  const origin = start.origin;
  if (!await chrome.permissions.contains({ origins: [origin + '/*'] })) return;
  const target = expectedUrl ? new URL(expectedUrl) : undefined;
  if (target && (target.protocol !== 'https:' || target.username || target.password || (target.origin === origin && expectedUrl !== start.href))) return;
  const tab = await chrome.tabs.create({ url: start.href, active: false });
  if (tab.id === undefined) return;
  const tabId = tab.id;
  try {
    let previous: ReturnType<typeof visiblePolicy>;
    let authorized = false;
    let deadline = Date.now() + 18_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 450));
      if (target && target.origin !== origin && !authorized) {
        const document = await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
        if (document?.url !== target.href) continue;
        if (!await requestDestination(start.href, target)) return;
        authorized = true;
        deadline = Date.now() + 18_000;
      }
      const [frame] = await chrome.scripting.executeScript({ target: { tabId }, func: visiblePolicy, args: [target?.origin ?? origin, expectedUrl ?? ''] })
        .catch(() => []);
      const now = frame?.result;
      if (now && previous?.text === now.text && previous.finalUrl === now.finalUrl &&
          new TextEncoder().encode(now.text).length <= 240_000) return { url, ...now, ...((authorized || start.href !== url) && { authorizedRedirect: true as const }) };
      previous = now;
    }
  } finally { await chrome.tabs.remove(tabId).catch(() => {}); }
}
