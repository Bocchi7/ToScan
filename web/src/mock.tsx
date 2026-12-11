import { useState } from 'react';
import type { AnswerResponse, DocumentSnapshot, Gap, ModelSettings } from '../../src/contracts.ts';
import config from '../../config/default.json' with { type: 'json' };
import { App } from './App.tsx';
import { RequestError } from './api.ts';
import type { AnalysisApi } from './api.ts';

const terms: DocumentSnapshot = {
  id: 'terms',
  url: 'https://example.org/terms',
  title: '服务条款',
  paragraphs: [
    { id: 'intro', section: '关于本服务', text: '本服务允许创作者上传并分享原创内容。上传者应拥有作品的相应权利。' },
    { id: 'p1', section: '用户内容', text: '上传作品即授予平台在服务内展示作品的许可。推广用途适用《内容授权规则》。' },
    { id: 'appendix', section: '用户内容', text: '用户可以通过账户设置管理其已上传的内容。' },
  ],
};
const content: DocumentSnapshot = {
  id: 'content',
  url: 'https://example.org/content-policy',
  title: '内容授权规则',
  paragraphs: [
    { id: 'intro', section: '适用范围', text: '本规则适用于平台对用户上传作品的推广使用。' },
    { id: 'p1', section: '推广与广告', text: '平台将作品用于付费广告，须另行取得创作者授权。' },
  ],
};

const scenarioOptions = {
  complete: '完整答案',
  partial: '部分材料缺失',
  empty: '没有可用材料',
  timeout: '分析超时',
  expired: '对话失效',
  invalid: '输入超出限制',
  evidence: '原文读取失败',
  clear: '清除失败',
} as const;
type Scenario = keyof typeof scenarioOptions;

function answer(id: string, scenario: Scenario, missingUrl?: string): AnswerResponse {
  if (scenario === 'empty') {
    return { analysisId: id, findings: [], citations: [], sources: [], gaps: [
      { code: 'TEXT_UNAVAILABLE', url: missingUrl ?? terms.url },
    ] };
  }
  const partial = scenario === 'partial';
  const sources = (partial ? [terms] : [terms, content]).map(({ id, url, title }) => ({ id, url, title }));
  const citations = [
    { id: 'q1', documentId: terms.id, paragraphId: 'p1', quote: '上传作品即授予平台在服务内展示作品的许可。' },
    ...(!partial ? [{ id: 'q2', documentId: content.id, paragraphId: 'p1', quote: content.paragraphs[1].text }] : []),
  ];
  const findings: AnswerResponse['findings'] = [
    { section: 'conditions', text: '条款在你上传作品后适用。', citationIds: ['q1'] },
    { section: 'platformRights', text: '平台可以在其服务内展示你上传的作品。', citationIds: ['q1'] },
  ];
  const gaps: Gap[] = [];
  if (partial) {
    gaps.push({ code: 'FETCH_FAILED', url: missingUrl ?? content.url },
      { code: 'MISSING_CLAUSE', detail: '还需要查阅内容授权规则，才能确认广告使用的条件。' });
  } else {
    findings.push(
      { section: 'impact', text: '平台将作品用于付费广告时，须另行取得你的授权。', citationIds: ['q2'] },
      { section: 'choices', text: '如果收到单独的广告授权请求，你可以先核对授权用途，再决定是否同意。', citationIds: ['q2'] },
    );
  }
  return { analysisId: id, findings, citations, sources, gaps };
}

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function createMockApi(scenario: () => Scenario): AnalysisApi {
  let settings: ModelSettings = {
    apiFormat: 'openai-chat', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash',
    apiKeyConfigured: true, thinking: 'enabled', reasoningEffort: 'high', modelTimeoutMs: config.analysis.modelTimeoutMs,
    analysisTimeoutMs: config.limits.analysisTimeoutMs, maxLookupRounds: config.limits.maxLookupRounds,
  };
  async function respond(id: string, missingUrl?: string) {
    const current = scenario();
    await pause(410);
    if (current === 'timeout') throw new RequestError('ANALYSIS_TIMEOUT');
    if (current === 'invalid') throw new RequestError('INVALID_INPUT');
    return answer(id, current, missingUrl);
  }
  return {
    create: ({ urls }) => respond('demo-' + crypto.randomUUID(), scenario() === 'empty' ? urls[0] : urls[1]),
    followUp: async (id, { additionalUrls }) => {
      if (scenario() === 'expired') throw new RequestError('NOT_FOUND');
      return respond(id, additionalUrls?.[0]);
    },
    document: async (id, documentId, signal) => {
      const current = scenario();
      await pause(documentId === terms.id ? 160 : 80);
      signal.throwIfAborted();
      if (!id.startsWith('demo-')) throw new RequestError('NOT_FOUND');
      if (current === 'evidence') throw new RequestError('ANALYSIS_FAILED');
      if (documentId === terms.id) return terms;
      if (documentId === content.id) return content;
      throw new RequestError('NOT_FOUND');
    },
    clear: async () => {
      await pause(160);
      if (scenario() === 'clear') throw new RequestError('ANALYSIS_FAILED');
      if (scenario() === 'expired') throw new RequestError('NOT_FOUND');
    },
    getSettings: async () => settings,
    updateSettings: async ({ apiKey, ...input }) => {
      settings = { ...settings, ...input, apiKeyConfigured: settings.apiKeyConfigured || Boolean(apiKey?.trim()) };
      return settings;
    },
  };
}

export function MockApp() {
  const [settings] = useState(() => {
    const state = { scenario: 'complete' as Scenario };
    return { state, api: createMockApi(() => state.scenario) };
  });
  return <App api={settings.api} mockControls={<label className="mock-control">
    <span>模拟联调</span>
    <select aria-label="模拟场景" defaultValue={settings.state.scenario}
      onChange={(event) => { settings.state.scenario = event.target.value as Scenario; }}>
      {Object.entries(scenarioOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>} />;
}
