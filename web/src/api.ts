import type { AnswerResponse, CreateAnalysisRequest, DocumentSnapshot, FollowUpRequest } from '../../src/contracts.ts';

export interface AnalysisApi {
  create(input: CreateAnalysisRequest): Promise<AnswerResponse>;
  followUp(id: string, input: FollowUpRequest): Promise<AnswerResponse>;
  document(id: string, documentId: string, signal: AbortSignal): Promise<DocumentSnapshot>;
  clear(id: string): Promise<void>;
}

export class RequestError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function endpoint(id: string) {
  return '/api/analyses/' + encodeURIComponent(id);
}

export function createHttpApi(origin = ''): AnalysisApi {
  async function request<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(origin + url, { credentials: origin ? 'include' : 'same-origin', ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new RequestError(typeof body?.error?.code === 'string' ? body.error.code : String(response.status));
    }
    if (response.status === 204) return undefined as T;
    return response.json();
  }

  function post<T>(url: string, value: unknown) {
    return request<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  }

  return {
    create: (input) => post('/api/analyses', input),
    followUp: (id, input) => post(endpoint(id) + '/messages', input),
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
