import { expect, test } from '@playwright/test';
import { readScrollablePolicy, visiblePolicy } from '../../extension/src/browser-read.ts';

test('assembles overlapping windows of a virtualized policy through its final clause', async ({page}) => {
  const clauses = Array.from({length: 14}, (_, i) => 'Policy clause ' + i + ' describes how the service handles account information.');
  await page.setContent('<main><h1>Privacy Policy</h1><div id="viewer" style="overflow:auto;height:240px">' +
    '<div style="height:1400px"><div data-block-id="contents"></div></div></div></main>');
  await page.evaluate(clauses => {
    const viewer = document.getElementById('viewer')!;
    const render = () => {
      const start = Math.min(clauses.length - 4, Math.floor(viewer.scrollTop / 100));
      viewer.querySelector('div[data-block-id]')!.replaceChildren(...clauses.slice(start, start + 4).map(line => {
        const p = document.createElement('p'); p.textContent = line; return p;
      }));
    };
    viewer.addEventListener('scroll', render);
    render();
  }, clauses);
  const value = await page.evaluate(readScrollablePolicy, {expected: page.url(), opening: await page.locator('main').innerText()});
  expect(value.kind).toBe('full');
  expect(value.text?.split('\n\n')).toEqual(['Privacy Policy', ...clauses]);
});

test('a dated privacy statement can use a lower heading and styled prose blocks', async ({ page }) => {
  await page.setContent('<title>Example service</title><aside>Privacy index</aside>' +
    '<div><h2>Example Privacy Statement</h2><div>Last updated May 21, 2024</div>' +
    ['Collection', 'Consent', 'Retention'].map(title => '<div>' + title +
      '. We use these details only for the services described in this statement.</div>').join('') + '</div>');
  const result = await page.evaluate(visiblePolicy, 'null');
  expect(result?.text).toContain('Retention');
  expect(result?.text).not.toContain('Privacy index');
});

test('reads the selected policy panel at an existing document anchor', async ({ page }) => {
  const url = 'https://example.test/legal?tab=privacy';
  const body = '<div id="top"><div><span>服务条款</span><span class="current">隐私政策</span></div>' +
    '<div><section hidden>Unselected terms</section><section>' + 'We protect the personal data you share. '.repeat(18) +
    '</section></div></div>';
  await page.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
  await page.goto(url + '#top');
  await page.addScriptTag({ content: 'window.readPolicy = ' + visiblePolicy.toString() });
  const read = () => page.evaluate(expected =>
    (window as Window & { readPolicy: typeof visiblePolicy }).readPolicy(location.origin, expected), url);
  const document = await read();
  expect(document?.title).toBe('隐私政策');
  expect(document?.finalUrl).toBe(url);
  expect(document?.text).not.toContain('Unselected terms');
  await page.evaluate(() => { location.hash = '/other-document'; });
  expect(await read()).toBeUndefined();
});

test('reads the dated policy beside its contents and excludes navigation and forms', async ({ page }) => {
  await page.setContent('<nav><div>示例平台个人信息清单</div><a>目录链接</a></nav><section><div>更新日期：2026-01-01</div>' +
    ['Account data', 'Device data', 'Location data'].map(subject =>
      '<p>' + subject + ' is used only when you enable the corresponding service.</p>').join('') + '</section>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.title).toBe('示例平台个人信息清单');
  expect(doc?.text).toContain('Location data');
  expect(doc?.text).not.toContain('目录链接');
  await page.locator('section').evaluate(el => el.append(document.createElement('input')));
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('reads a short community charter while excluding unrelated page sections', async ({ page }) => {
  const passage = 'Our community encourages everyone to share original work.';
  await page.setContent('<title>Community Guidelines</title><main><div>Community Guidelines</div>' +
    [1, 2, 3, 4].map(i => '<div>' + i + '. ' + passage + '</div>').join('') +
    '</main><footer>Contact support</footer>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.text).toContain(passage);
  expect(doc?.text).not.toContain('Contact support');
  await page.evaluate(() => { document.title = 'Help center'; });
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('a dated title paragraph scopes the capture to its agreement container', async ({ page }) => {
  await page.setContent('<nav>Site navigation</nav><div><p>示例个人信息保护政策</p><p>更新日期：2026-01-01</p>' +
    ['Identifiers', 'Account preferences', 'Data retention'].map(subject =>
      '<p>' + subject + ': ' + 'Personal data is retained only as long as needed to provide the requested service. '.repeat(3) + '</p>').join('') +
    '</div><footer>Site footer</footer>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.text).toContain('Data retention');
  expect(doc?.text).not.toContain('Site navigation');
  expect(doc?.text).not.toContain('Site footer');
});

test('a prose-only agreement can use its browser title without capturing forms', async ({ page }) => {
  await page.setContent('<title>服务协议</title><div>' +
    ['账户', '使用', '期限', '联络'].map(section => '<p>' + section + '。' +
      '本协议说明服务提供者为完成用户请求可以处理哪些数据。'.repeat(7) + '</p>').join('') + '</div>');
  expect((await page.evaluate(visiblePolicy, 'null'))?.title).toBe('服务协议');
  await page.locator('body').evaluate(el => el.append(document.createElement('input')));
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('an edition label keeps the complete title and only the dated policy body', async ({ page }) => {
  const label = '示例隐私保护指引（车载端）';
  await page.setContent('<aside><span>' + label + '</span><p>目录链接</p></aside>' +
    '<section>生效日期：2026-01-01' + ['Account access', 'Device access', 'Storage access'].map(subject =>
      '<p>' + subject + ' is limited to the features that you choose to enable.</p>').join('') + '</section>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.title).toBe(label);
  expect(doc?.text).not.toContain('目录链接');
  await page.locator('aside span').evaluate(el => { el.textContent = '使用帮助（车载端）'; });
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('reads a branded block-layout privacy document but excludes form pages', async ({ page }) => {
  await page.setContent('<main><div>Example 隐私保护指引</div>' +
    ['Account identifiers', 'Contact details', 'Usage preferences'].map(subject =>
      '<div>' + subject + ' are only used with your permission to provide the requested service.</div>').join('') + '</main><footer>Support</footer>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.title).toBe('Example 隐私保护指引');
  expect(doc?.text).toContain('Usage preferences');
  expect(doc?.text).not.toContain('Support');
  await page.locator('main').evaluate(el => el.append(document.createElement('input')));
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('reads a standalone privacy white paper with a branded title', async ({ page }) => {
  await page.setContent('<title>隐私保护白皮书</title><main><div>示例平台隐私保护白皮书</div>' +
    ['Stored files', 'Shared folders', 'Backup copies'].map(subject =>
      '<div>' + subject + ' are protected by access controls that you can review in your account.</div>').join('') +
    '</main><footer>Other products</footer>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.title).toBe('示例平台隐私保护白皮书');
  expect(doc?.text).toContain('Backup copies');
  expect(doc?.text).not.toContain('Other products');
});

for (const title of ['示例服务条款', '示例儿童个人信息保护规则及监护人须知']) test('reads an inline document: ' + title, async ({ page }) => {
  const clause = '本协议仅授权平台在服务内展示作品，广告使用须另行取得作者同意。';
  await page.setContent('<title>示例服务条款</title><p>扫码打开 APP 体验更佳</p><iframe style="width:500px;height:720px"></iframe>');
  await page.locator('iframe').evaluate((frame, {clause, title}) => {
    (frame as HTMLIFrameElement).srcdoc = '<main><h2>' + title + '</h2><p>更新日期：2026年1月1日</p>' +
      Array.from({length: 4}, () => '<p>' + clause.repeat(3) + '</p>').join('') + '</main>';
  }, {clause, title});
  await expect(page.frameLocator('iframe').locator('main')).toBeVisible();
  const result = await page.evaluate(visiblePolicy, 'null');
  expect(result?.embedded).toBe(true);
  expect(result?.text).toContain(clause);
  expect(result?.text).not.toContain('扫码');
  expect(result?.finalUrl).toBe(page.url());
  // Neither hidden nor ambiguous embedded documents should be captured.
  await page.locator('iframe').evaluate(frame => { (frame as HTMLElement).hidden = true; });
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
  await page.locator('iframe').evaluate(frame => { (frame as HTMLElement).hidden = false; frame.after(frame.cloneNode()); });
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('does not treat a remote or sandbox-isolated iframe as an inline policy', async ({ page }) => {
  await page.setContent('<title>服务条款</title><iframe sandbox="" style="width:500px;height:720px" srcdoc="<main>Private frame</main>"></iframe>');
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
  await page.locator('iframe').evaluate(frame => { frame.removeAttribute('srcdoc'); frame.setAttribute('src', 'about:blank'); });
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});
