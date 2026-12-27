import type {
  AnswerResponse, CreateAnalysisRequest, DocumentSnapshot, ErrorResponse, FollowUpRequest,
} from '../contracts.ts';

type ServiceErrorCode = ErrorResponse['error']['code'];

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; code: ServiceErrorCode; urls?: string[]; relatedUrls?: string[]; targets?: Record<string,string>; proposals?: Record<string,string>; resumeToken?: string; transfers?: ErrorResponse['error']['transfers'] };

export interface CreatedAnalysis {
  answer: AnswerResponse;
  sessionId?: string;
}

export interface AnalysisService {
  confirmsAttachment(token: string, parent: string, url: string, sessionId?: string): boolean;
  create(body: CreateAnalysisRequest, sessionId?: string): Promise<ServiceResult<CreatedAnalysis>>;
  followUp(analysisId: string, body: FollowUpRequest, sessionId?: string): Promise<ServiceResult<AnswerResponse>>;
  getDocument(analysisId: string, documentId: string, sessionId?: string): Promise<ServiceResult<DocumentSnapshot>>;
  delete(analysisId: string, sessionId?: string): Promise<ServiceResult<void>>;
}
