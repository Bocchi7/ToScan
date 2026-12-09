import { expect, test } from '@playwright/test';
import { cleanDetectedUrl } from '../../extension/src/clean-url.ts';
import { highlightSources } from '../../extension/src/highlight.ts';
import { orderLinks, scanPageLinks } from '../../extension/src/scan.ts';

test('cleans detected URLs before deduplication and preserves document and signature parameters', () => {
  const clean = 'https://example.net/policy?id=A%20B&lang=zh&version=2&id=3#section?utm_source=inside';
  const tracked = clean.replace('?id=', '?%75tm_source=feed&id=').replace('&id=3', '&spm=1&pvareaid=2&icid=3&_1795668282874&cache_ttl=300&id=3');
  const signed = 'https://example.net/policy?utm_source=feed&X-Amz-Signature=signed#section';
  const opaque = 'https://example.net/readtemplate?name=app_intro.html&to=privacy&_=document#/agreement/appPolicy';

  expect(cleanDetectedUrl(tracked)).toBe(clean);
  expect(cleanDetectedUrl(signed)).toBe(signed);
  expect(cleanDetectedUrl(opaque)).toBe(opaque);
  expect(cleanDetectedUrl('https://example.net/policy?utm_source=home#intro')).toBe('https://example.net/policy#intro');
  const candidates = [clean, tracked].map((url) => ({ url: cleanDetectedUrl(url), label: '隐私政策', domain: 'example.net', score: 1 }));
  expect(orderLinks(candidates)).toHaveLength(1);
});

test('highlights all sources of a cleaned URL and restores their original appearance on deselection', async ({ page }) => {
  await page.goto('/');
  const sources = await page.evaluate((scanSource) => {
    document.body.innerHTML = `
      <a id="first" href="/privacy?utm_source=first" style="outline: 1px dotted blue">隐私政策</a>
      <a id="duplicate" href="/privacy?utm_source=footer" style="display:contents">隐私政策</a>
      <span id="script" style="cursor:pointer">《用户协议》</span>`;
    document.getElementById('script')?.addEventListener('click', () => window.open('/terms'));
    const scan: typeof scanPageLinks = (0, eval)('(' + scanSource + ')');
    return [
      ...scan(null, null, true)!.candidates,
      ...scan(null, { labels: ['《用户协议》'], frameUrl: location.href }, true)!.candidates,
    ];
  }, scanPageLinks.toString());
  const privacy = sources.filter(({ url, sourceId }) => sourceId && new URL(cleanDetectedUrl(url)).pathname === '/privacy');
  const script = sources.find(({ url }) => new URL(url).pathname === '/terms');
  expect(privacy).toHaveLength(2);
  expect(script?.sourceId).toBeTruthy();

  const apply = (ids: string[], revision: number) => page.evaluate(({ source, ids, revision }) => {
    const highlight: typeof highlightSources = (0, eval)('(' + source + ')');
    highlight(ids, revision, null);
  }, { source: highlightSources.toString(), ids, revision });
  const hasTextHighlight = () => page.evaluate(() => [...CSS.highlights.keys()].some((name) => name.startsWith('toscan-selection-')));

  await apply([...privacy.map(({ sourceId }) => sourceId!), script!.sourceId!], 1);
  await expect(page.locator('#first')).toHaveCSS('outline-style', 'solid');
  await expect(page.locator('#script')).toHaveCSS('outline-style', 'solid');
  expect(await hasTextHighlight()).toBe(true);

  await apply([script!.sourceId!], 3);
  await apply(privacy.map(({ sourceId }) => sourceId!), 2);
  await expect(page.locator('#first')).toHaveCSS('outline-style', 'dotted');
  await expect(page.locator('#script')).toHaveCSS('outline-style', 'solid');
  expect(await hasTextHighlight()).toBe(false);
});

test('scans relevant links and controls in the rendered page', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    document.body.innerHTML = `
      <a href="/news">News</a>
      <a href="/news">Duplicate news</a>
      <a href="/privacy?lang=zh#/personal" style="margin-top: 1300px; display: block">隐私政策</a>
      <a href="/nested"><img width="30" height="20" alt="Privacy policy"></a>
      <svg width="100" height="30"><a href="/svg"><text x="0" y="15">Privacy policy</text></a></svg>
      <a href="/display-contents" style="display: contents">Service terms</a>
      <a href="/hidden" hidden>Privacy policy</a>
      <div style="opacity:0"><a href="/transparent">Privacy policy</a> https://example.net/privacy-hidden</div>
      <details><summary>Menu</summary><a href="/collapsed">Cookie policy</a></details>
      <button onclick="window.open('/terms')">服务条款</button>
      <div role="link" aria-label="Privacy Choices"></div>
      <a href="/choices">你的隐私选择</a>
      <div role="link" style="padding:4px" aria-label="用户协议"></div>
      <div role="link" data-href="/custom?lang=zh#/terms">Custom link</div>
      <div role="button">Menu toggle</div>
      <p>See https://example.net/terms-of-use.</p>
      <p hidden>https://example.net/privacy-hidden</p>
      <div id="shadow"></div>
      <iframe srcdoc='<a href="/embedded">Privacy policy</a>'></iframe>
      <iframe src="https://example.net/other" hidden></iframe>
    `;
    document.querySelector('#shadow')?.attachShadow({ mode: 'open' });
    const shadow = document.querySelector('#shadow')?.shadowRoot;
    shadow?.append(Object.assign(document.createElement('a'), { href: '/shadow', textContent: 'User agreement' }));
  });
  await expect(page.frameLocator('iframe[srcdoc]').getByText('Privacy policy')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
      dom: { openOrClosedShadowRoot(element: Element) {
        if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml') throw new TypeError('Expected an HTML element');
      } },
    } });
  });

  const initial = await page.evaluate(scanPageLinks);
  const candidates = orderLinks(initial!.candidates);
  expect(candidates.map(({ label }) => label)).toContain('隐私政策');
  expect(candidates.map(({ url }) => new URL(url).pathname).sort()).toEqual([
    '/choices', '/custom', '/display-contents', '/embedded', '/nested', '/privacy', '/shadow', '/svg', '/terms-of-use',
  ]);
  expect(candidates.find(({ label }) => label === '隐私政策')?.url).toMatch(/\?lang=zh#\/personal$/);
  expect(initial!.controls).toEqual([{ label: '服务条款' }, { label: '用户协议', canResolve: true }]);
  expect(initial!.frames).toEqual([]);

  await page.evaluate(() => {
    document.body.append(Object.assign(document.createElement('a'), { href: '/dynamic', textContent: '用户协议' }));
    document.querySelector('details')?.setAttribute('open', '');
  });
  const updated = await page.evaluate(scanPageLinks);
  expect(updated!.candidates.map(({ label }) => label)).toEqual(expect.arrayContaining(['用户协议', 'Cookie policy']));
});

test('resolves visible dialog links together without opening a tab or clicking unrelated controls', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const holder = document.createElement('div');
    document.body.append(holder);
    holder.innerHTML = '<dialog id="scan-test-dialog"><p>继续即同意 <span style="cursor:pointer">用户协议 <i style="cursor:auto">和</i></span> <span style="cursor:pointer">隐私政策</span></p><button>Cookie policy</button><button>播放视频</button><a href="/home">首页</a></dialog>';
    for (const [index, element] of [...holder.querySelectorAll('span')].entries()) {
      element.addEventListener('click', () => {
        document.body.setAttribute('data-clicked', String(index));
        window.open('/legal/' + index + '?lang=zh#document', '_blank');
      });
    }
    holder.querySelector('button')?.addEventListener('click', () => document.body.setAttribute('data-button-clicked', 'yes'));
  });
  expect((await page.evaluate(scanPageLinks))?.controls).toEqual([]);
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('#scan-test-dialog')?.showModal());
  expect((await page.evaluate(scanPageLinks))?.controls).toEqual([
    { label: '用户协议', canResolve: true }, { label: '隐私政策', canResolve: true }, { label: 'Cookie policy' },
  ]);
  await expect(page.locator('body')).not.toHaveAttribute('data-clicked', /./);
  const pages = page.context().pages().length;
  const result = await page.evaluate((source) => {
    const scan = (0, eval)('(' + source + ')');
    const open = window.open;
    const result = scan(null, { labels: ['用户协议', '隐私政策', 'Cookie policy'], frameUrl: location.href });
    return { ...result, restored: window.open === open };
  }, scanPageLinks.toString());
  expect(result.candidates.map(({ label, url }: { label: string; url: string }) => [label, url])).toEqual([
    ['用户协议', new URL('/legal/0?lang=zh#document', page.url()).href],
    ['隐私政策', new URL('/legal/1?lang=zh#document', page.url()).href],
  ]);
  expect(result.controls).toEqual([{ label: 'Cookie policy' }]);
  expect(result.restored).toBe(true);
  expect(page.context().pages()).toHaveLength(pages);
  await expect(page.locator('body')).toHaveAttribute('data-clicked', '1');
  await expect(page.locator('body')).not.toHaveAttribute('data-button-clicked', 'yes');
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('#scan-test-dialog')?.close());
  expect((await page.evaluate(scanPageLinks))?.controls).toEqual([]);
});

test('recognizes branded document titles in forms and filters unrelated headlines', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    document.body.innerHTML = '<article><a href="/news">名人回应隐私泄露</a></article><footer><a href="/about">法律声明</a><a href="/list">某平台已收集个人信息清单</a><a href="/rule-center">协议与规则</a><a href="/opaque">隐私协议</a></footer><form><a>《某服务用户协议》</a><a>《儿童个人信息保护声明》</a><a>《某平台用户服务协议和隐私政策》</a><button type="submit">同意协议并继续</button></form>';
    const links = [...document.querySelectorAll('form a')];
    links[0].addEventListener('click', () => window.open('/doc/terms'));
    links[1].addEventListener('click', () => window.open('/doc/children'));
    links[2].addEventListener('click', () => document.body.setAttribute('data-modal-open', 'true'));
  });
  const scan = await page.evaluate(scanPageLinks);
  expect(scan?.candidates.map(({ label }) => label)).toEqual(['法律声明', '某平台已收集个人信息清单', '协议与规则', '隐私协议']);
  const result = await page.evaluate((source) => {
    const run = (0, eval)('(' + source + ')');
    return run(null, { labels: ['《某服务用户协议》', '《儿童个人信息保护声明》', '《某平台用户服务协议和隐私政策》'], frameUrl: location.href });
  }, scanPageLinks.toString());
  expect(result.candidates.map(({ label }: { label: string }) => label)).toEqual([
    '法律声明', '某平台已收集个人信息清单', '协议与规则', '隐私协议', '《某服务用户协议》', '《儿童个人信息保护声明》',
  ]);
  expect(result.controls).toEqual([{ label: '《某平台用户服务协议和隐私政策》' }]);
  await expect(page.locator('body')).not.toHaveAttribute('data-modal-open', 'true');
});

test('imports the address of an embedded document only while the document is rendered', async ({ page }) => {
  await page.goto('/');
  await page.route('https://example.net/**', (route) => route.fulfill({ body: '<p>Document</p>', contentType: 'text/html' }));
  await page.evaluate(() => {
    document.body.innerHTML = '<dialog><h2>《隐私政策》</h2><iframe src="https://example.net/docs/productPrivacyPolicy.html?lang=zh#main"></iframe></dialog><iframe src="https://example.net/unrelated"></iframe><footer><dl><dd style="cursor:pointer">隐私政策</dd></dl></footer>';
    document.querySelector('dd')?.addEventListener('click', () => document.querySelector('dialog')?.showModal());
  });
  const initial = await page.evaluate(scanPageLinks);
  expect(initial?.controls).toEqual([{ label: '隐私政策' }]);
  expect(initial?.candidates).toEqual([]);
  await page.getByText('隐私政策', { exact: true }).click();
  const result = await page.evaluate(scanPageLinks);
  expect(result?.candidates.map(({ label, url }) => [label, url])).toEqual([
    ['《隐私政策》', 'https://example.net/docs/productPrivacyPolicy.html?lang=zh#main'],
  ]);
});

test('handles punctuated links, versioned titles and nested link text', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    document.body.innerHTML = '<a href="/doc/1">用户协议、</a><a href="/doc/2">使用协议（客户端版）</a><a href="/doc/3">自动续费协议</a><a href="/doc/4">已阅读《用户服务协议》</a><a href="/doc/5">协议须知</a><span role="link"><span>隐私保护白皮书</span></span>';
    document.querySelector('[role="link"] > span')?.addEventListener('click', () => {
      const link = document.createElement('a');
      link.href = '/doc/6';
      link.target = '_blank';
      link.click();
    });
  });
  const scan = await page.evaluate(scanPageLinks);
  expect(scan?.candidates.map(({ url }) => new URL(url).pathname)).toEqual(['/doc/1', '/doc/2', '/doc/3', '/doc/4', '/doc/5']);
  const result = await page.evaluate((source) => {
    const run = (0, eval)('(' + source + ')');
    const click = HTMLAnchorElement.prototype.click;
    const result = run(null, { labels: ['隐私保护白皮书'], frameUrl: location.href });
    return { ...result, restored: HTMLAnchorElement.prototype.click === click };
  }, scanPageLinks.toString());
  expect(result.candidates.at(-1)).toMatchObject({ label: '隐私保护白皮书', url: new URL('/doc/6', page.url()).href });
  expect(result.restored).toBe(true);
});
