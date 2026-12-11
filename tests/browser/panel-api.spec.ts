import { expect, test } from '@playwright/test';
import { createHttpApi } from '../../web/src/api.ts';

test('inline permissions merge a site request and expire without requesting browser access', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '分析用户协议' })).toBeVisible();
  await page.evaluate(async () => {
    const modulePath = '/src/read-permission.ts';
    const { requestReadPermission } = await import(modulePath);
    const request = { kind: 'permission-required', id: 'first', url: 'https://source.example/a',
      target: 'https://destination.example/policy', expires: Date.now() + 1000 };
    const grant = () => { throw Error('Unexpected permission request'); };
    (window as any).permissionResult = Promise.all([
      requestReadPermission(request, grant),
      requestReadPermission({ ...request, id: 'second', target: 'https://destination.example/terms' }, grant),
    ]);
  });
  await expect(page.getByRole('button', { name: '申请读取权限' })).toHaveCount(1);
  await page.clock.fastForward(1100);
  expect(await page.evaluate(() => (window as any).permissionResult)).toEqual([false, false]);
  await expect(page.getByText('浏览器补读等待已结束，本次跳过该材料。此提示不代表整轮分析失败。')).toBeVisible();
});

test('a separately confirmed source retains its own URL and permission', async ({page}) => {
  await page.goto('/');
  const original = 'https://example.org/privacy';
  const proposed = 'https://documents.example.org:7071/view?id=14';
  for (const accept of [false, true]) {
    const posts: {urls: string[]; browserDocuments?: {url: string}[]}[] = [];
    await page.route('**/api/analyses', async route => {
      posts.push(route.request().postDataJSON());
      await route.fulfill(posts.length === 1 ? {status: 409, json: {error: {code: 'BROWSER_READ_NEEDED',
        urls: [original], proposals: {[original]: proposed}}}} : {status: 201, json: {analysisId: 'a1'}});
    });
    page.once('dialog', async d => { expect(d.message()).toContain(proposed); await (accept ? d.accept() : d.dismiss()); });
    const reads = await page.evaluate(async ({original,proposed}) => {
      const modulePath = '/src/api.ts';
      const {createHttpApi} = await import(modulePath);
      const reads: string[] = [];
      const api = createHttpApi('', {authorize: async () => [original],
        confirmDestination: async (source: string, target: URL) => source === original && target.href === proposed,
        read: async (url: string) => { reads.push(url); return {url, finalUrl: url, text: 'Policy text', title: 'Privacy'}; }});
      await api.create({urls: [original], question: 'Who sees my data?', consentToModel: true});
      return reads;
    }, {original,proposed});
    expect(reads).toEqual(accept ? [proposed] : []);
    expect(posts[1].urls).toEqual([accept ? proposed : original]);
    expect(posts[1].browserDocuments?.map(d => d.url)).toEqual(reads);
    await page.unroute('**/api/analyses');
  }
});

test('confirming the embedded PDF changes the submitted public source; declining retains the original', async ({ page }) => {
  const original = 'https://example.org/policy';
  const pdfUrl = 'https://documents.example.org/policy.pdf';
  await page.goto('/');
  for (const accept of [false, true]) {
    const posts: {urls: string[]}[] = [];
    await page.route('**/api/analyses', async route => {
      posts.push(route.request().postDataJSON());
      await route.fulfill(posts.length === 1 ?
        {status: 409, json: {error: {code: 'BROWSER_READ_NEEDED', urls: [original]}}} :
        {status: 201, json: {analysisId: 'a1'}});
    });
    page.once('dialog', async dialog => {
      expect(dialog.message()).toContain(pdfUrl);
      await (accept ? dialog.accept() : dialog.dismiss());
    });
    await page.evaluate(async ({original,pdfUrl}) => {
      const modulePath = '/src/api.ts';
      const {createHttpApi} = await import(modulePath);
      const api = createHttpApi('', {authorize: async () => [original],
        read: async () => ({url: original, title: '隐私政策', pdfUrl})});
      await api.create({urls: [original], question: '谁能看到我的信息？', consentToModel: true});
    }, {original,pdfUrl});
    expect(posts.map(post => post.urls)).toEqual([[original], [accept ? pdfUrl : original]]);
    await page.unroute('**/api/analyses');
  }
});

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
      ? Response.json({ error: { code: 'BROWSER_READ_NEEDED', urls: [url, other], resumeToken: 'turn-token' } }, { status: 409 })
      : Response.json({ analysisId: 'a1' }, { status: 201 });
  };
  try {
    const api = createHttpApi(origin, {
      authorize: async urls => { expect(urls).toEqual([url]); return [url]; },
      read: async url => { reads.push(url); throw Error('Reader unavailable'); },
    });
    const input = { urls: [url], question: 'Who can see my profile?', consentToModel: true as const };
    expect((await api.create(input)).analysisId).toBe('a1');
    expect(posts).toEqual([{ ...input, browserReadUrls: [url], relatedRead: 'available' },
      { ...input, browserDocuments: [], resumeToken: 'turn-token', relatedRead: 'available' }]);
    expect(reads).toEqual([url]);
  } finally {
    globalThis.fetch = fetch;
  }
});

test('ungranted and attempted reads have distinct statuses even when neither source is cited', async () => {
  const selected = ['https://example.org/terms','https://example.net/privacy'];
  const original = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async () => ++posts === 1 ?
    Response.json({error:{code:'BROWSER_READ_NEEDED',urls:[selected[0]]}}, {status:409}) :
    Response.json({analysisId:'a1',sources:[],documentReads:selected.map(url => ({url,status:'failed'}))});
  try {
    const api = createHttpApi('',{authorize:async () => [selected[0]], read:async () => null});
    const answer = await api.create({urls:selected, question:'Who sees my data?',consentToModel:true});
    expect(answer.documentReads?.map(read => read.status)).toEqual(['captureFailed','notAuthorized']);
  } finally { globalThis.fetch = original; }
});
