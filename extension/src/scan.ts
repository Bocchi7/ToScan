export interface LinkCandidate {
  url: string;
  label: string;
  domain: string;
  score: number;
  sourceId?: string;
}

export interface ScriptLink {
  label: string;
  canResolve?: true;
}

export interface ScanResult {
  framePath: string;
  candidates: LinkCandidate[];
  controls: ScriptLink[];
  frames: Array<{ path: string; url: string }>;
}

export function orderLinks(candidates: LinkCandidate[]) {
  const byUrl = new Map<string, LinkCandidate>();
  for (const item of candidates) {
    const previous = byUrl.get(item.url);
    if (!previous || previous.score < item.score) byUrl.set(item.url, item);
  }
  return [...byUrl.values()].sort((a, b) => b.score - a.score);
}

// Chromium serializes this function before running it in the active tab.
export function scanPageLinks(
  allowedFrames?: string[] | null,
  resolve?: { labels: string[]; frameUrl: string } | null,
  trackSources = false,
): ScanResult | null {
  function framePath(view: Window | null) {
    const path: number[] = [];
    while (view && view !== view.top) {
      const parent: Window = view.parent;
      let index = 0;
      while (index < parent.length && parent.frames[index] !== view) index++;
      if (index === parent.length) return undefined;
      path.unshift(index);
      view = parent;
    }
    return path.join('/');
  }

  const scope = framePath(window);
  if (scope === undefined || (allowedFrames && !allowedFrames.includes(scope))) {
    return null;
  }
  if (resolve && location.href !== resolve.frameUrl) return null;
  const privacyTitle = /(?:隐私|隱私)(?:权|權)?(?:政策|协议|協議|条款|條款|保护(?:声明|指引|政策|白皮书)?|保護(?:聲明|指引|政策|白皮書)?|声明|聲明|指引|说明|說明|权|權)?$/u;
  const dataTitle = /(?:个人信息|個人資料)(?:(?:网络|網絡)?(?:保护|保護|处理|處理|收集|使用|共享|分享|出境|公开|公開)(?:政策|规则|規則|条款|條款|声明|聲明|指引|说明|說明|清单|清單)?|清单|清單)$/u;
  const agreementTitle = /(?:用户|用戶|会员|會員|账号|帳號|平台|服务|服務|网络|網絡|使用|许可|許可|注册|註冊|软件|軟體|授权|授權|法律|续费|續費)(?:协议|協議|条款|條款|条件|條件)$|(?:内容|內容)(?:授权|授權)(?:协议|協議|条款|條款)?$|(?:Cookie|数据保护|資料保護)(?:政策|条款|條款)$|(?:法律声明|法律聲明|条款与条件|條款與條件|协议(?:与|和)?须知|協議(?:與|和)?須知)$/iu;
  const englishTitle = /(?:\bprivacy(?:\s+(?:notice|policy|statement|agreement))?|\bterms(?:\s+(?:(?:of|and|&)\s+(?:use|service|conditions)))?|\b(?:user|service|license|licence|subscription|software|content license)\s+agreement|\b(?:cookie|data\s+protection)\s+polic(?:y|ies)|\blegal notice|\beula)$/iu;
  const documentPath = /(?:^|[/.#-])(?:privacy(?:[/_.-]?(?:policy|notice|statement))?|terms(?:[/_.-]?of[/_.-]?(?:use|service))?|(?:user|service|license|licence)[-_/]?agreement|eula)(?=$|[/_.#-])/iu;
  const nonDocumentAction = /^(?:同意|确认|確認|接受|授权登录|授權登入|扫码|掃碼|继续|繼續|我已|已阅读|已閱讀|举报|舉報|投诉|投訴)|(?:举报|舉報|投诉|投訴|设置|設定|选项|選項|选择器|選擇器)$/u;
  const candidates: LinkCandidate[] = [];
  const controls = new Map<string, Array<HTMLElement | null>>();
  const requested = new Set(resolve?.labels);
  const frames = new Map<string, string>();
  const documents: Document[] = [document];
  const scanned = new Set<Document>();
  const controlSelector = 'a, button, [role~="link"], [role~="button"], input[type="button"]';
  const textUrl = /https?:\/\/[^\s<>"“”‘’。，、；！？）】《》]+/giu;

  function tidy(value: string) {
    return value.trim().replace(/\s+/gu, ' ');
  }

  function documentName(label: string, isLink: boolean) {
    const cleaned = label.replace(/[、，。,:：;；]\s*$/u, '')
      .replace(/\s*[（(][^()（）]{1,18}[）)]$/u, '').trim();
    const bracketed = /^(?:(?:我?已阅读|阅读|查看|閱讀|檢視)\s*)?[《〈「『【]([^《〈「『【》〉」』】]+)[》〉」』】]$/u.exec(cleaned);
    const title = isLink && bracketed ? bracketed[1].trim() : cleaned.replace(/^[《〈「『【]\s*|\s*[》〉」』】]$/gu, '');
    if (!title || title.length > 64 || nonDocumentAction.test(title)) return false;
    if (privacyTitle.test(title) || dataTitle.test(title) || agreementTitle.test(title) || englishTitle.test(title)) return true;
    if (isLink && /(?:协议与规则|協議與規則|协议规则中心|協議規則中心|隐私(?:保护|安全)?中心|隱私(?:保護|安全)?中心)$/u.test(title)) return true;
    // Some short link labels consist only of a product name followed by “协议”.
    return isLink && /^《[^《》\s]{2,20}(?:协议|協議)》$/u.test(label);
  }

  function embeddedDocument(frame: HTMLIFrameElement) {
    const url = frame.src;
    if (!url || !/^https?:/iu.test(url)) return;
    const previous = frame.previousElementSibling;
    const heading = previous && visible(previous) ? directText(previous) : '';
    const title = tidy(frame.title || frame.getAttribute('aria-label') || heading);
    if (documentName(title, true)) {
      add(url, frame, title);
      return;
    }
    const filename = new URL(url).pathname.split('/').at(-1) ?? '';
    if (/privacy[-_]?policy(?:\.[a-z]+)?$/iu.test(filename)) {
      add(url, frame, '隐私政策');
    } else if (/(?:user[-_]?agreement|terms[-_]?of[-_]?(?:service|use))(?:\.[a-z]+)?$/iu.test(filename)) {
      add(url, frame, '用户协议');
    }
  }

  function visible(element: Element) {
    if (element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return Array.from(element.getClientRects()).some(({ width, height }) => width > 0 && height > 0);
    }
    // display:contents links can still have visible descendants or text.
    if (element.ownerDocument.defaultView?.getComputedStyle(element).display !== 'contents') return false;
    return Array.from(element.children).some(visible) ||
      Array.from(element.childNodes).some((node) => node.nodeType === 3 && visibleText(node));
  }

  function visibleText(node: Node) {
    const parent = node.parentElement;
    if (!parent || parent.closest('script, style, template, noscript, textarea, select')) return false;
    const view = node.ownerDocument?.defaultView;
    if (!view || view.getComputedStyle(parent).visibility !== 'visible') return false;
    for (let element: Element | null = parent; element;) {
      const style = view.getComputedStyle(element);
      if (style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden') return false;
      const root = element.getRootNode() as Document | ShadowRoot;
      element = element.parentElement ?? ('host' in root ? root.host : null);
    }
    const range = parent.ownerDocument.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).some(({ width, height }) => width > 0 && height > 0);
  }

  function add(address: string, element: Element, label: string, auxiliary = '', source: Element = element) {
    try {
      const url = new URL(address, element.baseURI);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return;
      let path = url.pathname + url.hash;
      try { path = decodeURIComponent(path); } catch { /* A malformed escape can still be part of a valid URL. */ }
      const privacyRights = /^(?:(?:你的|您的)?隐私选择|(?:你的|您的)?隱私選擇|(?:your )?privacy choices)$/iu;
      const score = (documentName(label, true) || privacyRights.test(label) ? 4 : 0) + (documentName(auxiliary, true) ? 3 : 0) +
        (!nonDocumentAction.test(label) && documentPath.test(path) ? 2 : 0);
      if (score) candidates.push({
        url: url.href, domain: url.host, label: label || url.href, score,
        sourceId: resolve ? undefined : markSource(source),
      });
    } catch { /* The rendered value did not contain a supported URL. */ }
  }

  function markSource(element: Element) {
    if (!trackSources) return;
    const attribute = 'data-toscan-source';
    const existing = element.getAttribute(attribute);
    if (existing && /^\d+(?:-\d+){3}$/u.test(existing)) return existing;
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
    element.setAttribute(attribute, id);
    return id;
  }

  function labels(element: Element) {
    const root = element.getRootNode() as Document | ShadowRoot;
    const referenced = element.getAttribute('aria-labelledby')?.trim().split(/\s+/u)
      .map((id) => root.getElementById(id)?.textContent ?? '').join(' ');
    const auxiliary = tidy(referenced || element.getAttribute('aria-label') ||
      element.getAttribute('alt') || element.getAttribute('title') ||
      element.querySelector('img[alt]')?.getAttribute('alt') || '');
    const rendered = 'innerText' in element ? String(element.innerText) : element.textContent ?? '';
    const value = element.matches('input') ? element.getAttribute('value') : rendered;
    return { text: tidy(value ?? ''), auxiliary };
  }

  function directText(element: Element) {
    return tidy(Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? '').join(' '));
  }

  function captureTarget(element: HTMLElement) {
    const view = element.ownerDocument.defaultView;
    if (!view || !visible(element)) return;
    const original = view.open;
    const anchorPrototype = view.HTMLAnchorElement.prototype;
    const originalAnchorClick = Object.getOwnPropertyDescriptor(anchorPrototype, 'click');
    const click = anchorPrototype.click;
    let address: string | undefined;
    const readDestination: typeof view.open = (value) => {
      if (value) {
        try {
          const url = new URL(value, element.baseURI);
          if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
            address ??= url.href;
          }
        } catch { /* The control did not open a valid web address. */ }
      }
      return null;
    };
    const readAnchor = function (this: HTMLAnchorElement) {
      if (this.getAttribute('href') && !this.hasAttribute('download')) readDestination(this.href);
    };

    // Some custom links attach the handler to a nested text element.
    const text = labels(element).text;
    const nested = Array.from(element.querySelectorAll('span, strong, em, b')).filter((child) =>
      'click' in child && child.children.length === 0 && visible(child) && labels(child).text === text);
    const target = nested.length === 1 ? nested[0] as HTMLElement : element;

    // Capture both common ways a document link opens another tab.
    view.open = readDestination;
    if (view.open !== readDestination) return;
    const preventDefault = (event: Event) => event.preventDefault();
    element.addEventListener('click', preventDefault);
    try {
      Object.defineProperty(anchorPrototype, 'click', { configurable: true, value: readAnchor, writable: true });
      // The selected element may itself be an anchor without a destination.
      if (target.localName === 'a') click.call(target);
      else target.click();
    } finally {
      element.removeEventListener('click', preventDefault);
      if (view.open === readDestination) view.open = original;
      if (originalAnchorClick) Object.defineProperty(anchorPrototype, 'click', originalAnchorClick);
      else Reflect.deleteProperty(anchorPrototype, 'click');
    }
    return address;
  }

  for (const doc of documents) {
    if (scanned.has(doc)) continue;
    scanned.add(doc);
    const roots: Array<Document | ShadowRoot> = [doc];
    for (const root of roots) {
      const entries = root.querySelectorAll('*');
      for (const element of entries) {
        const shadow = element.shadowRoot ?? (element.namespaceURI === 'http://www.w3.org/1999/xhtml'
          ? globalThis.chrome?.dom?.openOrClosedShadowRoot(element as HTMLElement) : null);
        if (shadow) roots.push(shadow);

        if (element.matches('iframe, frame')) {
          if (!visible(element)) continue;
          const frame = element as HTMLIFrameElement;
          embeddedDocument(frame);
          if (frame.contentDocument) documents.push(frame.contentDocument);
          else if (frame.src && /^https?:/iu.test(frame.src)) {
            const path = framePath(frame.contentWindow);
            if (path) frames.set(path, frame.src);
          }
          continue;
        }

        const semantic = element.matches(controlSelector + ', area[href]');
        const direct = semantic ? '' : directText(element);
        if (!semantic && (!documentName(direct, false) || element.closest(controlSelector) ||
          element.ownerDocument.defaultView?.getComputedStyle(element).cursor !== 'pointer')) continue;
        let source = element;
        if (element.matches('area')) {
          const map = element.closest('map[name]');
          const image = map && Array.from(root.querySelectorAll('img[usemap]')).find((item) =>
            item.getAttribute('usemap') === '#' + map.getAttribute('name') && visible(item));
          if (!image) continue;
          source = image;
        } else if (!visible(element)) continue;

        const { text, auxiliary } = labels(element);
        const anchor = element.localName === 'a' || element.localName === 'area';
        const link = anchor || element.matches('[role~="link"]') || !semantic;
        const href = (element.getAttribute('href') ?? element.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
          (link ? element.getAttribute('data-href') ?? element.getAttribute('data-url') ?? element.getAttribute('data-link') : null))?.trim();
        if (link && href && href !== '#' && !/^javascript:/iu.test(href)) {
          add(href, element, direct || text || auxiliary, auxiliary, source);
        } else if (documentName(direct || text, link) || documentName(auxiliary, link)) {
          const containsLink = element.querySelector('a[href], [role~="link"]');
          if (!containsLink && !element.matches(':disabled, [aria-disabled="true"]')) {
            const label = documentName(direct || text, link) ? direct || text : auxiliary;
            const explicitLink = anchor || element.matches('[role~="link"]');
            const bracketed = /^《[^《》]+》$/u.test(label);
            const compoundTitle = /(?:协议|條款|条款)(?:与|和|及|與)(?:隐私|隱私)/u.test(label);
            const inlineLink = element.ownerDocument.defaultView?.getComputedStyle(element).display.startsWith('inline');
            const canResolve = link && !compoundTitle && 'click' in element && !element.closest('button, [role~="button"], [inert]') &&
              (explicitLink || inlineLink && (bracketed || !element.closest('label, form')));
            const elementToResolve = canResolve ? element as HTMLElement : null;
            const entries = controls.get(label) ?? [];
            entries.push(elementToResolve);
            controls.set(label, entries);
          }
        }
      }

      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.nodeValue ?? '';
        const parent = node.parentElement;
        if (!parent || !/https?:\/\//iu.test(value) || parent.closest('a[href]') || !visibleText(node)) continue;
        for (const match of value.matchAll(textUrl)) {
          const address = match[0].replace(/[.,;!?]+$/u, '');
          add(address, parent, address);
        }
      }
    }
  }

  const unresolved: ScriptLink[] = [];
  for (const [label, elements] of controls) {
    const target = elements.length === 1 ? elements[0] : null;
    let url: string | undefined;
    if (target && requested.has(label)) url = captureTarget(target);
    if (url && target) candidates.push({ url, label, domain: new URL(url).host, score: 10, sourceId: markSource(target) });
    else unresolved.push(target ? { label, canResolve: true } : { label });
  }
  return { framePath: scope, candidates, controls: unresolved, frames: [...frames].map(([path, url]) => ({ path, url })) };
}
