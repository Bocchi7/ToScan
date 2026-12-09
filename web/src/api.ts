import type { AnswerResponse, BrowserDocument, BrowserReadResult, CreateAnalysisRequest, DocumentSnapshot, FollowUpRequest } from '../../src/contracts.ts';
import { maxBrowserTextBytes } from '../../src/contracts.ts';

export interface AnalysisApi {
  create(input: CreateAnalysisRequest): Promise<AnswerResponse>;
  followUp(id: string, input: FollowUpRequest): Promise<AnswerResponse>;
  document(id: string, documentId: string, signal: AbortSignal): Promise<DocumentSnapshot>;
  clear(id: string): Promise<void>;
}

export class RequestError extends Error {
  readonly code: string;
  readonly urls: string[];
  readonly targets: Record<string,string>;
  readonly proposals: Record<string,string>;
  readonly resumeToken?: string;
  constructor(code: string, urls: string[] = [], targets: Record<string,string> = {}, proposals: Record<string,string> = {}, resumeToken?: string) {
    super(code);
    this.code = code;
    this.urls = urls;
    this.targets = targets;
    this.proposals = proposals;
    this.resumeToken = resumeToken;
  }
}

function endpoint(id: string) {
  return '/api/analyses/' + encodeURIComponent(id);
}

function browserDocument(url: string, target?: string, proof?: {parent: string; token: string}): Promise<BrowserReadResult | null> {
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    function finish(doc: BrowserReadResult | null) {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      resolve(doc);
    }
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window || event.data?.type !== 'toscan-read-result' ||
          event.data.id !== id) return;
      finish(event.data.document?.url === url ? event.data.document : null);
    }
    // The reader can wait for a redirect grant, then for hydration and
    // virtualized sections. Keep the bridge alive for those same bounded steps.
    const timer = setTimeout(() => finish(null), target ? 200_000 : 90_000);
    window.addEventListener('message', receive);
    window.postMessage({ type: 'toscan-read', id, url, target, proof }, location.origin);
  });
}

export function workspaceReadUrls(): string[] {
  try {
    const urls = JSON.parse(document.documentElement.dataset.toscanBrowserRead ?? '[]');
    return Array.isArray(urls) ? urls : [];
  } catch {
    return [];
  }
}

type DocumentReader = {
  confirmDestination?(source: string, target: URL): Promise<boolean>;
  authorize(urls: string[]): Promise<string[]>;
  read(url: string, target?: string): Promise<BrowserReadResult | null>;
};

export function createHttpApi(origin = '', reader?: DocumentReader): AnalysisApi {
  async function request<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(origin + url, { credentials: origin ? 'include' : 'same-origin', ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new RequestError(typeof body?.error?.code === 'string' ? body.error.code : String(response.status), Array.isArray(body?.error?.urls) ? body.error.urls : [], body?.error?.targets ?? {}, body?.error?.proposals ?? {}, body?.error?.resumeToken);
    }
    if (response.status === 204) return undefined as T;
    return response.json();
  }

  function post<T>(url: string, value: unknown) {
    return request<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  }

  async function submit(url: string, input: CreateAnalysisRequest | FollowUpRequest, selected: string[]) {
    const allowed = reader ? await reader.authorize(selected) : workspaceReadUrls();
    const browserReadUrls = selected.map(u => new URL(u).href).filter(u => allowed.includes(u));
    const sources = new Map<string, string>();
    const attempted = new Set<string>();
    async function postAnswer(body: unknown) {
      const answer = await post<AnswerResponse>(url, body);
      const results = answer.documentReads;
      if (!results) return answer;
      const extension = reader || (typeof document !== 'undefined' && document.documentElement.dataset.toscanBrowserRead !== undefined);
      answer.documentReads = selected.flatMap(original => {
        const address = new URL(original).href;
        const result = results.find(item => item.url === (sources.get(address) ?? address));
        if (!result) return [];
        const status = result.status !== 'failed' ? result.status : attempted.has(address) ? 'captureFailed' :
          extension && !browserReadUrls.includes(address) ? 'notAuthorized' : 'failed';
        return [{url: address, status}];
      });
      return answer;
    }
    try {
      return await postAnswer(browserReadUrls.length ? { ...input, browserReadUrls, relatedRead: 'available' } : input);
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== 'BROWSER_READ_NEEDED') throw error;
      const read = reader?.read ?? browserDocument;
      const requested = browserReadUrls.filter(url => error.urls.includes(url));
      // Tabs from the same site share cookies and storage during application startup.
      // Keep their captures independent while allowing other sites to render concurrently.
      const pendingByOrigin = new Map<string, Promise<BrowserReadResult | null>>();
      function capture(original: string, target?: string, proof?: {parent: string; token: string}) {
        const origin = new URL(target ?? original).origin;
        const previous = pendingByOrigin.get(origin) ?? Promise.resolve(null);
        const pending = previous.then(() => read(original, target, proof)).catch(() => null);
        pendingByOrigin.set(origin, pending);
        return pending;
      }
      const docs = await Promise.all(requested.map(async original => {
        const proposal = error.proposals[original];
        if (!proposal) {
          attempted.add(original);
          return capture(original, error.targets[original]);
        }
        const target = URL.parse(proposal);
        if (!target || target.protocol !== 'https:' || target.username || target.password || !target.port ||
            target.origin === new URL(original).origin) return null;
        if (!window.confirm(`此协议跳转到以下地址。是否将它作为新的协议来源？\n\n${target.href}\n\n确认后 ToScan 将读取此地址，并将相关段落和问题发送给模型。`)) return null;
        sources.set(original, target.href);
        if (!reader?.confirmDestination || !await reader.confirmDestination(original, target)) return null;
        attempted.add(original);
        const captured = await capture(target.href);
        return captured && 'text' in captured && captured.url === target.href && captured.finalUrl === target.href ? captured : null;
      }));
      // A background tab can fail to finish rendering while its siblings are loading.
      // Only retry missing same-origin captures; never repeat a destination permission prompt.
      if (docs.length > 1 && docs.some(doc => doc && 'text' in doc)) {
        for (const [i, original] of requested.entries()) {
          const target = error.targets[original];
          if (docs[i] || error.proposals[original] ||
              (target && new URL(target).origin !== new URL(original).origin)) continue;
          docs[i] = await read(original, target).catch(() => null);
        }
      }
      for (const [i, doc] of docs.entries()) {
        if (!doc || !('pdfUrl' in doc) || doc.url !== requested[i]) continue;
        const pdf = URL.parse(doc.pdfUrl);
        if (!pdf || pdf.protocol !== 'https:' || pdf.username || pdf.password || pdf.port || pdf.search || pdf.hash ||
            !/\.pdf$/i.test(pdf.pathname)) continue;
        if (window.confirm(`所选页面用一份 PDF 展示《${doc.title}》。是否使用以下原件回答本次问题？\n\n${pdf.href}\n\nToScan 将读取这份文件，并将相关段落和问题发送给模型。`))
          sources.set(doc.url, pdf.href);
      }
      const browserDocuments = docs.filter((d): d is BrowserDocument => !!d && 'text' in d &&
        new TextEncoder().encode(d.text).length <= maxBrowserTextBytes);
      const urls = selected.map(original => sources.get(new URL(original).href) ?? original);
      const confirmed = 'urls' in input ? { ...input, urls } : { ...input, additionalUrls: urls };
      const payload = { ...confirmed, browserDocuments, ...(error.resumeToken && {resumeToken: error.resumeToken}) };
      const linked = new Set(browserDocuments.filter(d => new URL(d.url).origin === new URL(d.finalUrl).origin)
        .flatMap(d => (d.links ?? []).filter(l => new URL(l.url).origin === new URL(d.url).origin).map(l => l.url)));
      try {
        if (!requested.length) throw error;
        return await postAnswer({ ...payload, relatedRead: 'available' });
      } catch (related) {
        if (!(related instanceof RequestError) || related.code !== 'BROWSER_READ_NEEDED' || !related.resumeToken) throw related;
        const extra: BrowserDocument[] = [];
        for (const address of new Set(related.urls)) {
          if (urls.includes(address) || extra.length >= 2 || URL.parse(address)?.protocol !== 'https:') continue;
          let proof;
          if (!linked.has(address)) {
            for (const parent of browserReadUrls) {
              if (new URL(parent).origin !== new URL(address).origin) continue;
              const candidate = {parent, token: related.resumeToken};
              const response = await fetch(origin + '/api/attachment-check', {method: 'POST',
                credentials: origin ? 'include' : 'same-origin', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({...candidate, url: address})});
              if (response.status === 204) { proof = candidate; break; }
            }
            if (!proof) continue;
          }
          const doc = await capture(address, address, proof);
          if (doc && 'text' in doc && doc.url === address && doc.finalUrl === address &&
              new TextEncoder().encode(doc.text).length <= maxBrowserTextBytes) extra.push(doc);
        }
        return postAnswer({ ...payload, relatedRead: 'complete', resumeToken: related.resumeToken,
          browserDocuments: [...browserDocuments, ...extra] });
      }
    }
  }

  return {
    create: (input) => submit('/api/analyses', input, input.urls),
    followUp: (id, input) => submit(endpoint(id) + '/messages', input, input.additionalUrls ?? []),
    document: (id, doc, signal) => request(endpoint(id) + '/documents/' + encodeURIComponent(doc), { signal }),
    clear: (id) => request(endpoint(id), { method: 'DELETE' }),
  };
}

export const httpApi = createHttpApi();

const messages: Record<string, string> = {
  INVALID_INPUT: '提交内容有误或超出服务限制，请调整链接或问题后重试。',
  NOT_FOUND: '此对话已无法访问，可用当前草稿重新分析。',
  ANALYSIS_BUSY: '此对话仍在处理，请稍后重试。',
  ANALYSIS_FAILED: '服务暂时无法完成分析，请重试。',
  ANALYSIS_TIMEOUT: '分析超时，已保留草稿。',
  NOT_IMPLEMENTED: '分析服务尚未接入。',
};

export const errorCode = (error: unknown) => error instanceof RequestError ? error.code : '';
export function requestMessage(error: unknown) {
  const code = errorCode(error);
  return Object.hasOwn(messages, code) ? messages[code] : '请求失败，请检查网络后重试。';
}
