export const maxBrowserTextBytes = 512_000;

export interface BrowserDocument {
  url: string;
  finalUrl: string;
  authorizedRedirect?: true;
  title: string;
  text: string;
  links?: { url: string; label: string }[];
}

// An embedded original is a proposed public source. Its contents are fetched
// by the server only after the reader confirms that source in the workbench.
export type BrowserReadResult = BrowserDocument | { url: string; title: string; pdfUrl: string };

export interface BrowserReadOptions {
  resumeToken?: string;
  relatedRead?: 'available' | 'complete';
  // Explicit URLs in this submission that can use the connected extension.
  browserReadUrls?: string[];
  browserDocuments?: BrowserDocument[];
}

export interface CreateAnalysisRequest extends BrowserReadOptions {
  urls: string[];
  question: string;
  consentToModel: true;
}

export interface FollowUpRequest extends BrowserReadOptions {
  question: string;
  additionalUrls?: string[];
  consentToModel: true;
}

export const reasoningEfforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export function supportsDeepSeekThinking(model: string) {
  return model.startsWith('deepseek-');
}

export interface ModelSettings {
  apiFormat: 'openai-chat';
  baseUrl: string;
  model: string;
  apiKeyConfigured: boolean;
  thinking: 'enabled' | 'disabled';
  reasoningEffort: typeof reasoningEfforts[number];
  modelTimeoutMs: number;
  analysisTimeoutMs: number;
  maxLookupRounds: number;
}

export interface UpdateModelSettings extends Partial<Omit<ModelSettings, 'apiKeyConfigured'>> {
  apiKey?: string;
}

export interface ErrorResponse {
  error: {
    code:
      | 'BROWSER_READ_NEEDED' | 'INVALID_INPUT' | 'NOT_FOUND'
      | 'ANALYSIS_BUSY' | 'ANALYSIS_FAILED' | 'ANALYSIS_TIMEOUT' | 'MODEL_NOT_CONFIGURED';
  };
}

export type Section = 'conditions' | 'platformRights' | 'impact' | 'choices';

export interface Source {
  id: string;
  title: string;
  url: string;
}

export interface Paragraph {
  id: string;
  section: string | null;
  text: string;
}

export interface DocumentSnapshot extends Source {
  readBy?: 'browser';
  paragraphs: Paragraph[];
}

export interface CitationRef {
  documentId: string;
  paragraphId: string;
  quote: string;
}

export interface Citation extends CitationRef {
  id: string;
}

export interface Finding {
  section: Section;
  text: string;
  citationIds: string[];
}

export type ReadFailureCode =
  | 'BLOCKED_URL' | 'LOGIN_REQUIRED' | 'ACCESS_DENIED' | 'DOCUMENT_NOT_FOUND' | 'POLICY_REDIRECTED' | 'POLICY_INDEX' | 'FETCH_FAILED' | 'TEXT_UNAVAILABLE';

export type Gap =
  | { code: ReadFailureCode; url: string }
  | { code: 'MISSING_CLAUSE' | 'AMBIGUOUS_CLAUSE' | 'CONFLICTING_SOURCES'; detail: string }
  | { code: 'BUDGET_EXHAUSTED' | 'CITATION_INVALID' };

export interface AnswerResponse {
  documentReads?: { url: string; status: 'backend' | 'browser' | 'failed' | 'notAuthorized' | 'captureFailed' }[];
  analysisId: string;
  findings: Finding[];
  citations: Citation[];
  sources: Source[];
  gaps: Gap[];
}
