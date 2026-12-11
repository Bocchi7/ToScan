import type { AnswerResponse, BrowserDocument, BrowserReadResult, CreateAnalysisRequest, DocumentSnapshot, FollowUpRequest, ModelSettings, UpdateModelSettings } from '../../src/contracts.ts';
import { maxBrowserTextBytes } from '../../src/contracts.ts';
import { needsReadPermission } from '../../src/browser-permission.ts';
import { cancelReadPermission, requestReadPermission, readPermissionDeclined, resetReadPermissionDecisions } from './read-permission.ts';
import { secureCaptureUrl } from '../../src/link-import.ts';

export interface AnalysisApi {
  create(input: CreateAnalysisRequest): Promise<AnswerResponse>;
  followUp(id: string, input: FollowUpRequest): Promise<AnswerResponse>;
  document(id: string, documentId: string, signal: AbortSignal): Promise<DocumentSnapshot>;
  clear(id: string): Promise<void>;
  getSettings?(): Promise<ModelSettings>;
  updateSettings?(input: UpdateModelSettings): Promise<ModelSettings>;
}

export class RequestError extends Error {
  readonly code: string;
  readonly urls: string[];
  readonly targets: Record<string,string>;
  readonly proposals: Record<string,string>;
  readonly resumeToken?: string;
  readonly relatedUrls: string[];
  constructor(code: string, urls: string[] = [], targets: Record<string,string> = {}, proposals: Record<string,string> = {}, resumeToken?: string, relatedUrls: string[] = []) {
    super(code);
    this.code = code;
    this.urls = urls;
    this.targets = targets;
    this.proposals = proposals;
    this.resumeToken = resumeToken;
    this.relatedUrls = relatedUrls;
  }
}

function endpoint(id: string) {
  return '/api/analyses/' + encodeURIComponent(id);
}

function browserDocument(url: string, target?: string, related = false, proof?: {parent: string; token: string}): Promise<BrowserReadResult | null> {
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    let permissionId: string | undefined;
    let grantReply: ((granted: boolean) => void) | undefined;
    let settled = false;
    const permissionTargets = new Set<string>();
    function finish(doc: BrowserReadResult | null) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      window.removeEventListener('pagehide', cancel);
      if (permissionId) {
        cancelReadPermission(permissionId);
        window.postMessage({ type: 'toscan-permission-cancel', token: permissionId }, location.origin);
      }
      grantReply?.(false);
      resolve(doc);
    }
    function cancel() { finish(null); }
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window) return;
      if (event.data?.type === 'toscan-permission-result' && permissionId && event.data.id === permissionId) {
        if (event.data.granted !== true && !grantReply) { finish(null); return; }
        grantReply?.(event.data.granted === true);
        return;
      }
      if (event.data?.type !== 'toscan-read-result' || event.data.id !== id) return;
      const request = event.data.document;
      if (needsReadPermission(request)) {
        if (permissionId || request.url !== url || ![target, secureCaptureUrl(url)?.href].includes(request.target) ||
            permissionTargets.has(request.target) || permissionTargets.size >= 2) { finish(null); return; }
        permissionTargets.add(request.target);
        permissionId = request.id;
        void requestReadPermission(request, () => new Promise<boolean>(done => { grantReply = done; })).then(granted => {
          if (settled) return;
          if (!granted) { finish(null); return; }
          permissionId = undefined;
          grantReply = undefined;
          window.postMessage({ type: 'toscan-permission-resume', id, token: request.id }, location.origin);
        });
        return;
      }
      finish(event.data.document?.url === url ? event.data.document : null);
    }
    // The reader can wait for a redirect grant, then for hydration and
    // virtualized sections. Keep the bridge alive for those same bounded steps.
    const timer = setTimeout(() => finish(null), target ? 230_000 : 150_000);
    window.addEventListener('message', receive);
    window.addEventListener('pagehide', cancel);
    window.postMessage({ type: 'toscan-read', id, url, target, related, proof }, location.origin);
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
  read(url: string, target?: string, related?: boolean): Promise<BrowserReadResult | null>;
};

export function createHttpApi(origin = '', reader?: DocumentReader): AnalysisApi {
  async function request<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(origin + url, { credentials: origin ? 'include' : 'same-origin', ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new RequestError(typeof body?.error?.code === 'string' ? body.error.code : String(response.status), Array.isArray(body?.error?.urls) ? body.error.urls : [], body?.error?.targets ?? {}, body?.error?.proposals ?? {}, body?.error?.resumeToken,
        Array.isArray(body?.error?.relatedUrls) ? body.error.relatedUrls : []);
    }
    if (response.status === 204) return undefined as T;
    return response.json();
  }

  function post<T>(url: string, value: unknown) {
    return request<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  }

  async function submit(url: string, input: CreateAnalysisRequest | FollowUpRequest, selected: string[]) {
    resetReadPermissionDecisions();
    const allowed = reader ? await reader.authorize(selected) : workspaceReadUrls();
    const browserReadUrls = selected.map(u => new URL(u).href).filter(u => allowed.includes(u));
    const browserAvailable = !!reader || document.documentElement.dataset.toscanBrowserReader === 'available';
    const sources = new Map<string, string>();
    const attempted = new Set<string>();
    async function postAnswer(body: unknown) {
      const answer = await post<AnswerResponse>(url, body);
      const results = answer.documentReads;
      if (!results) return answer;
      answer.documentReads = selected.flatMap(original => {
        const address = new URL(original).href;
        const result = results.find(item => item.url === (sources.get(address) ?? address));
        if (!result) return [];
        const status = result.status !== 'failed' ? result.status : attempted.has(address) ? 'captureFailed' :
          browserAvailable && !browserReadUrls.includes(address) ? 'notAuthorized' : 'failed';
        return [{ url: address, status }];
      });
      return answer;
    }
    let confirmed = input;
    let payload: object = { ...input, ...(browserReadUrls.length && { browserReadUrls }),
      ...(browserAvailable && { relatedRead: 'available' }) };
    const browserDocuments: BrowserDocument[] = [];
    const capturedLinks = new Set<string>();
    const pendingByOrigin = new Map<string, Promise<BrowserReadResult | null>>();
    function capture(original: string, target?: string, related = false, token?: string) {
      if (readPermissionDeclined(original, target)) return Promise.resolve(null);
      attempted.add(original);
      const site = new URL(target ?? original).origin;
      const previous = pendingByOrigin.get(site) ?? Promise.resolve(null);
      // Reserve before awaiting either verification or capture, so duplicate
      // requests cannot consume both attachment slots or open parallel tabs.
      if (related) {
        if (!token || capturedLinks.has(original) || capturedLinks.size >= 2 || (target && target !== original))
          return Promise.resolve(null);
        capturedLinks.add(original);
      }
      const pending = previous.then(async () => {
        let proof: {parent: string; token: string} | undefined;
        if (related) {
          const destination = secureCaptureUrl(original);
          if (!destination || destination.port || destination.href !== original) return null;
          for (const parent of browserReadUrls) {
            if (new URL(parent).protocol !== 'https:' || new URL(parent).origin !== destination.origin) continue;
            const observed = browserDocuments.some(doc => doc.url === parent && new URL(doc.finalUrl).origin === destination.origin &&
              doc.links?.some(link => link.url === original));
            if (!observed) {
              try {
                await request('/api/attachment-check', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
                  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, parent, url: original }) });
              } catch { continue; }
            }
            proof = {parent, token: token!};
            break;
          }
          if (!proof) return null;
        }
        return reader ? reader.read(original, related ? original : target, related)
          : browserDocument(original, related ? original : target, related, proof);
      }).catch(() => null);
      pendingByOrigin.set(site, pending);
      return pending;
    }
    // At most one selected-material pass and one bounded related-material pass.
    // Preserve the server continuation instead of starting a new user turn.
    for (let pass = 0; ; pass++) {
      try { return await postAnswer(payload); }
      catch (error) {
        if (!(error instanceof RequestError) || error.code !== 'BROWSER_READ_NEEDED' || !browserAvailable || pass >= 2) throw error;
        const roots = new Set(selected.map(value => new URL(value).href));
        const requested = [...new Set(error.urls)].filter(address => browserReadUrls.includes(address) ||
          (!!error.resumeToken && error.relatedUrls.includes(address) && !roots.has(address) && URL.parse(address)?.protocol === 'https:')).slice(0, 5);
        const hasRelated = requested.some(address => !roots.has(address));
        const docs = await Promise.all(requested.map(async original => {
          const proposal = error.proposals[original];
          if (!proposal) return capture(original, error.targets[original], !roots.has(original), error.resumeToken);
          const target = URL.parse(proposal);
          if (!roots.has(original) || !target || target.protocol !== 'https:' || target.username || target.password || !target.port ||
              target.origin === new URL(original).origin) return null;
          if (!window.confirm(`此协议跳转到以下地址。是否将它作为新的协议来源？\n\n${target.href}\n\n确认后 ToScan 将读取此地址，并将相关段落和问题发送给模型。`)) return null;
          sources.set(original, target.href);
          if (!reader?.confirmDestination || !await reader.confirmDestination(original, target)) return null;
          attempted.add(original);
          const captured = await capture(target.href);
          return captured && 'text' in captured && captured.url === target.href && captured.finalUrl === target.href ? captured : null;
        }));
        // Retry a failed batch capture, but never repeat a declined permission.
        if (docs.length > 1 && docs.some(doc => doc && 'text' in doc)) {
          for (const [i, original] of requested.entries()) {
            const target = error.targets[original];
            if (docs[i] || !roots.has(original) || error.proposals[original] || readPermissionDeclined(original, target) ||
                (target && new URL(target).origin !== new URL(original).origin)) continue;
            docs[i] = await capture(original, target);
          }
        }
        for (const [i, doc] of docs.entries()) {
          if (!doc || !('pdfUrl' in doc) || doc.url !== requested[i] || !roots.has(doc.url)) continue;
          const pdf = URL.parse(doc.pdfUrl);
          if (!pdf || pdf.protocol !== 'https:' || pdf.username || pdf.password || pdf.port || pdf.search || pdf.hash || !/\.pdf$/i.test(pdf.pathname)) continue;
          if (window.confirm(`所选页面用一份 PDF 展示《${doc.title}》。是否使用以下原件回答本次问题？\n\n${pdf.href}\n\nToScan 将读取这份文件，并将相关段落和问题发送给模型。`)) sources.set(doc.url, pdf.href);
        }
        for (const doc of docs) {
          if (doc && 'text' in doc && new TextEncoder().encode(doc.text).length <= maxBrowserTextBytes &&
              !browserDocuments.some(existing => existing.url === doc.url)) browserDocuments.push(doc);
        }
        const urls = selected.map(original => sources.get(new URL(original).href) ?? original);
        confirmed = 'urls' in confirmed ? { ...confirmed, urls } : { ...confirmed, additionalUrls: urls };
        payload = { ...confirmed, browserDocuments, ...(error.resumeToken && { resumeToken: error.resumeToken }),
          relatedRead: hasRelated || pass === 1 || !requested.length ? 'complete' : 'available' };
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

export function createModelSettingsApi(origin = '') {
  return { async getSettings(): Promise<ModelSettings> {
    const response = await fetch(origin + '/api/settings', { headers: { 'X-ToScan-Settings': '1' }, cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw new Error('无法读取设置，请通过本机工作台访问。');
    return response.json();
  },
  async updateSettings(input: UpdateModelSettings): Promise<ModelSettings> {
    const response = await fetch(origin + '/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-ToScan-Settings': '1' },
      body: JSON.stringify(input), redirect: 'error',
    });
    if (response.ok) return response.json();
    const result = await response.json().catch(() => null);
    if (response.status === 400 && result?.error?.code === 'INVALID_SETTINGS') throw new Error(result.error.message);
    throw new Error('无法保存设置，请检查本地服务。');
  },
  } };

export const modelSettingsApi = createModelSettingsApi();

const messages: Record<string, string> = {
  INVALID_INPUT: '提交内容有误或超出服务限制，请检查协议数量、链接或问题后重试。',
  NOT_FOUND: '此对话已无法访问，可用当前草稿重新分析。',
  ANALYSIS_BUSY: '此对话仍在处理，请稍后重试。',
  ANALYSIS_FAILED: '服务暂时无法完成分析，请重试。',
  ANALYSIS_TIMEOUT: '分析超时，已保留草稿。',
  MODEL_REQUEST_FAILED: '模型服务请求失败，请检查 API 地址、模型状态和网络连接。',
  MODEL_RESPONSE_INVALID: '模型返回内容无效，请重试或检查模型兼容性。',
  SETTINGS_FORBIDDEN: '设置请求被拒绝，请确认当前页面通过本机工作台打开。',
  MODEL_NOT_CONFIGURED: '模型尚未配置，请在工作台的「设置」中填写 API 连接信息。',
  NOT_IMPLEMENTED: '分析服务尚未接入。',
};

export const errorCode = (error: unknown) => error instanceof RequestError ? error.code : '';
export function requestMessage(error: unknown) {
  const code = errorCode(error);
  return Object.hasOwn(messages, code) ? messages[code] : '请求失败，请检查网络后重试。';
}
