export interface SourceTarget {
  sourceId: string;
  documentId: string;
}

interface PageSelection {
  urls: string[];
  documentIds: string[];
}

interface HighlightState {
  revision: number;
  clear: () => void;
  selection?: PageSelection;
}

type HighlightWorld = typeof globalThis & { toscanHighlight?: HighlightState };

export async function readPageSelection(tabId: number, documentId: string): Promise<PageSelection> {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    func: () => (globalThis as HighlightWorld).toscanHighlight?.selection,
  });
  return frame?.result ?? { urls: [], documentIds: [] };
}

export async function highlightSelection(
  tabId: number,
  mainDocument: string,
  urls: string[],
  targets: Map<string, SourceTarget[]>,
  previousDocuments: string[],
) {
  const byDocument = new Map<string, string[]>();
  for (const url of urls) {
    for (const { documentId, sourceId } of targets.get(url) ?? []) {
      const ids = byDocument.get(documentId) ?? [];
      ids.push(sourceId);
      byDocument.set(documentId, ids);
    }
  }
  const selection = { urls, documentIds: [...byDocument.keys()] };
  const documents = new Set([mainDocument, ...previousDocuments, ...selection.documentIds]);
  const revision = performance.timeOrigin + performance.now();
  return Promise.allSettled([...documents].map((documentId) => chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    func: highlightSources,
    args: [byDocument.get(documentId) ?? [], revision, documentId === mainDocument ? selection : null],
  })));
}

// Chromium serializes this function before running it in the document's isolated world.
export function highlightSources(sourceIds: string[], revision: number, selection: PageSelection | null) {
  const world = globalThis as HighlightWorld;
  if (world.toscanHighlight && revision < world.toscanHighlight.revision) return;
  world.toscanHighlight?.clear();
  const cleanups: Array<() => void> = [];
  world.toscanHighlight = {
    revision,
    clear: () => cleanups.forEach((clear) => clear()),
    selection: selection ?? undefined,
  };
  if (!sourceIds.length) return;

  const ids = new Set(sourceIds);
  const roots: Array<Document | ShadowRoot> = [document];
  const painted = new Set<Element>();

  for (const root of roots) {
    const ranges: Range[] = [];
    for (const element of root.querySelectorAll('*')) {
      const shadow = element.shadowRoot ?? (element.namespaceURI === 'http://www.w3.org/1999/xhtml'
        ? globalThis.chrome?.dom?.openOrClosedShadowRoot(element as HTMLElement) : null);
      if (shadow) roots.push(shadow);
      if (element.matches('iframe, frame')) {
        const child = (element as HTMLIFrameElement).contentDocument;
        if (child) roots.push(child);
      }
      if (ids.has(element.getAttribute('data-toscan-source') ?? '')) paint(element);
    }

    if (ranges.length) {
      const doc = 'host' in root ? root.ownerDocument : root;
      const view = doc.defaultView;
      if (view) {
        const name = 'toscan-selection-' + crypto.getRandomValues(new Uint32Array(1))[0];
        const sheet = new view.CSSStyleSheet();
        sheet.replaceSync(`::highlight(${name}) { background-color: #ffce54; color: #23200e; }`);
        root.adoptedStyleSheets.push(sheet);
        view.CSS.highlights.set(name, new view.Highlight(...ranges));
        cleanups.push(() => {
          view.CSS.highlights.delete(name);
          root.adoptedStyleSheets = root.adoptedStyleSheets.filter((current) => current !== sheet);
        });
      }
    }

    function paint(element: Element) {
      if (painted.has(element)) return;
      painted.add(element);
      if (Array.from(element.getClientRects()).some(({ width, height }) => width > 0 && height > 0)) {
        const animation = element.animate({ outline: '3px solid #ffb72b', outlineOffset: '2px' }, {
          duration: 0, fill: 'both',
        });
        cleanups.push(() => animation.cancel());
        return;
      }

      const view = element.ownerDocument.defaultView;
      if (view?.getComputedStyle(element).display !== 'contents') return;
      for (const child of element.children) paint(child);
      for (const child of element.childNodes) {
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
        const range = element.ownerDocument.createRange();
        range.selectNodeContents(child);
        ranges.push(range);
      }
    }
  }
}
