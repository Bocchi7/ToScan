import type { AnswerResponse, BrowserDocument, CreateAnalysisRequest, DocumentSnapshot, FollowUpRequest } from '../../src/contracts.ts';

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
  constructor(code: string, urls: string[] = [], targets: Record<string,string> = {}) {
    super(code);
    this.code = code;
    this.urls = urls;
    this.targets = targets;
  }
}

function endpoint(id: string) {
  return '/api/analyses/' + encodeURIComponent(id);
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new RequestError(typeof body?.error?.code === 'string' ? body.error.code : String(response.status), Array.isArray(body?.error?.urls) ? body.error.urls : [], body?.error?.targets ?? {});
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

function post<T>(url: string, value: unknown) {
  return request<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
}

function browserDocument(url: string, target?: string): Promise<BrowserDocument | null> {
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    function finish(doc: BrowserDocument | null) {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      resolve(doc);
    }
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window || event.data?.type !== 'toscan-read-result' ||
          event.data.id !== id) return;
      finish(event.data.document?.url === url ? event.data.document : null);
    }
    const timer = setTimeout(() => finish(null), target ? 100_000 : 20_000);
    window.addEventListener('message', receive);
    window.postMessage({ type: 'toscan-read', id, url, target }, location.origin);
  });
}

async function submit(url: string, input: CreateAnalysisRequest | FollowUpRequest, selected: string[]) {
  let allowed: string[] = [];
  try { allowed = JSON.parse(document.documentElement.dataset.toscanBrowserRead ?? '[]'); } catch { /* No extension. */ }
  const browserReadUrls = selected.map(u => new URL(u).href).filter(u => allowed.includes(u));
  try {
    return await post<AnswerResponse>(url, browserReadUrls.length ? { ...input, browserReadUrls } : input);
  } catch (error) {
    if (!(error instanceof RequestError) || error.code !== 'BROWSER_READ_NEEDED') throw error;
    const docs = await Promise.all(browserReadUrls.filter(u => error.urls.includes(u)).map(u => browserDocument(u, error.targets[u])));
    let bytes = 0;
    const browserDocuments = docs.filter((d): d is BrowserDocument => !!d &&
      (bytes += new TextEncoder().encode(d.text).length) <= 512_000);
    return post<AnswerResponse>(url, { ...input, browserDocuments });
  }
}

export const httpApi: AnalysisApi = {
  create: (input) => submit('/api/analyses', input, input.urls),
  followUp: (id, input) => submit(endpoint(id) + '/messages', input, input.additionalUrls ?? []),
  document: (id, doc, signal) => request(endpoint(id) + '/documents/' + encodeURIComponent(doc), { signal }),
  clear: (id) => request(endpoint(id), { method: 'DELETE' }),
};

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
