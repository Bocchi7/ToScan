import { expect, test } from '@playwright/test';
import { createHttpApi } from '../../web/src/api.ts';

test('panel retries only selected, authorized URLs and preserves the analysis when capture fails', async () => {
  const url = 'https://example.org/terms';
  const other = 'https://example.net/privacy';
  const origin = 'http://localhost:5173';
  const posts: Record<string, unknown>[] = [];
  const reads: string[] = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = async (endpoint, options) => {
    expect(endpoint).toBe(origin + '/api/analyses');
    expect(options?.credentials).toBe('include');
    posts.push(JSON.parse(String(options?.body)));
    return posts.length === 1
      ? Response.json({ error: { code: 'BROWSER_READ_NEEDED', urls: [url, other] } }, { status: 409 })
      : Response.json({ analysisId: 'a1' }, { status: 201 });
  };
  try {
    const api = createHttpApi(origin, {
      authorize: async urls => { expect(urls).toEqual([url]); return [url]; },
      read: async url => { reads.push(url); throw Error('Reader unavailable'); },
    });
    const input = { urls: [url], question: 'Who can see my profile?', consentToModel: true as const };
    expect((await api.create(input)).analysisId).toBe('a1');
    expect(posts).toEqual([{ ...input, browserReadUrls: [url] }, { ...input, browserDocuments: [] }]);
    expect(reads).toEqual([url]);
  } finally {
    globalThis.fetch = fetch;
  }
});
