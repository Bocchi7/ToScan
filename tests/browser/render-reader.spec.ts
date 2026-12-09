import { expect, test } from '@playwright/test';
import { hasBody } from '../../src/server/render-page.ts';
import { createPageReader } from '../../src/server/page-reader.ts';
import type { WebResource } from '../../src/server/public-web.ts';

const url = 'https://policy.example/terms';
const html = '<title>Terms</title><main>Loading…</main><script src="/app.js"></script>';

const brandShell = '<title>示例音乐</title><style>.placeholder{display:none}</style>' +
  '<div id="content-host"></div><p class="placeholder">示例音乐</p><script src="/app.js"></script>';

test('renders a brand-only shell and accepts a short clause while excluding CSS-hidden text', async () => {
  const sentence = '用户可随时撤回授权。';
  const requests: string[] = [];
  const read = createPageReader(async address => {
    requests.push(address);
    return { url: address, contentType: address === url ? 'text/html' : 'application/javascript',
      body: Buffer.from(address === url ? brandShell :
        'setTimeout(() => document.querySelector("#content-host").textContent = ' + JSON.stringify(sentence) + ', 300)') };
  });
  const result = await read(url, new AbortController().signal);
  expect(result.paragraphs.map(p => p.text)).toEqual([sentence]);
  expect(requests).toEqual([url, 'https://policy.example/app.js']);
});

test('a brand-only shell uses the existing authorized redirect handoff', async () => {
  const destination = 'https://8.8.8.8/policy';
  const requests: string[] = [];
  const read = createPageReader(async address => {
    requests.push(address);
    return { url: address, contentType: address === url ? 'text/html' : 'application/javascript',
      body: Buffer.from(address === url ? brandShell : 'location.assign(' + JSON.stringify(destination) + ')') };
  });
  await expect(read(url, new AbortController().signal, undefined, true)).rejects.toMatchObject({
    code: 'TEXT_UNAVAILABLE', browserSource: url, browserTarget: destination,
  });
  expect(requests).toEqual([url, 'https://policy.example/app.js']);
});

test('does not return the static title after rendering finishes without any agreement prose', async () => {
  const shell = '<title>示例音乐</title><p>示例音乐</p><script src="/app.js"></script>';
  const read = createPageReader(async address => ({ url: address,
    contentType: address === url ? 'text/html' : 'application/javascript',
    body: Buffer.from(address === url ? shell : '/* The application failed to load its document. */'),
  }));
  await expect(read(url, new AbortController().signal, undefined, true)).rejects.toMatchObject({
    code: 'TEXT_UNAVAILABLE', browserSource: url,
  });
});

test('only reads the edition selected by the page script', async () => {
  const current = 'We delete your account information within thirty days of your request.';
  const body = '<main><div id="old"><h1>Privacy Policy</h1><p>Retired rule.</p></div>' +
    '<div id="current"><h1>Privacy Policy</h1><p>' + current + '</p></div></main>' +
    "<script>document.querySelector('#old').style.display='none';document.querySelector('#current').style.display='block';</script>";
  const read = createPageReader(async address => ({url: address, contentType: 'text/html', body: Buffer.from(body)}));
  const doc = await read(url, new AbortController().signal);
  expect(doc.paragraphs.map(p => p.text)).toEqual([current]);
});

test('waits for a disclosed third-party list before accepting the surrounding policy', async () => {
  const content = '<main><h1>隐私政策</h1><p>这份隐私政策说明个人信息将如何使用和保存。</p>' +
    '<p>以下是我们接入的主要第三方服务商的信息：</p><div id="services"></div></main>' +
    '<script>document.getElementById("services").innerHTML="<p>Example SDK collects device details to deliver the requested service.</p>";</script>';
  const read = createPageReader(async address => ({url: address, contentType: 'text/html', body: Buffer.from(content)}));
  const page = await read(url, new AbortController().signal);
  expect(page.paragraphs.at(-1)?.text).toContain('Example SDK collects device details');
});

test('observes a document navigation without fetching it and offers the validated destination to the extension', async () => {
  const destination = 'https://8.8.8.8/policy';
  const requests: string[] = [];
  const read = createPageReader(async address => {
    requests.push(address);
    return address === url ? { url, contentType: 'text/html', body: Buffer.from(html) } :
      { url: address, contentType: 'application/javascript', body: Buffer.from('location.assign(' + JSON.stringify(destination) + ')') };
  });
  await expect(read(url, new AbortController().signal, undefined, true)).rejects.toMatchObject({
    code: 'TEXT_UNAVAILABLE', browserSource: url, browserTarget: destination
  });
  expect(requests).toEqual([url, 'https://policy.example/app.js']);
});

test('renders a JavaScript agreement using the same reader for scripts and data', async () => {
  const requests: string[] = [];
  const resources = new Map([
    [url, ['text/html', html]],
    ['https://policy.example/app.js', ['application/javascript',
      "fetch('/text').then(r => r.text()).then(s => { document.querySelector('main').textContent = s; });"]],
    ['https://policy.example/text', ['text/plain', 'Members may cancel at any time.']],
  ]);
  const read = createPageReader(async (address): Promise<WebResource> => {
    requests.push(address);
    const [contentType, text] = resources.get(address)!;
    return { url: address, contentType, body: Buffer.from(text) };
  });
  const result = await read(url, new AbortController().signal);
  expect(result.url).toBe(url);
  expect(result.paragraphs).toEqual([{ id: 'p1', section: null, text: 'Members may cancel at any time.' }]);
  expect(requests).toEqual([...resources.keys()]);
});

test('uses static text first and respects an exhausted rendering allowance', async () => {
  const signal = new AbortController().signal;
  let body = '<main>Static agreement.</main>';
  const read = createPageReader(async address => ({ url: address, contentType: 'text/html', body: Buffer.from(body) }));
  expect((await read(url, signal, () => { throw Error('Unexpected render'); })).paragraphs[0].text).toBe('Static agreement.');
  body = html;
  await expect(read(url, signal, () => false)).rejects.toMatchObject({ code: 'TEXT_UNAVAILABLE' });
});

test('cancelling a turn closes the browser and cancels a pending document request', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const reason = Error('Turn cancelled');
  let childSignal: AbortSignal | undefined;
  const read = createPageReader(async (address, signal) => {
    if (address === url) return { url, contentType: 'text/html', body: Buffer.from(html) };
    childSignal = signal;
    started.resolve();
    return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const result = read(url, controller.signal);
  const rejected = expect(result).rejects.toBe(reason);
  await started.promise;
  controller.abort(reason);
  await rejected;
  expect(childSignal?.aborted).toBe(true);
});

test('reads the single same-origin frame inserted by a policy shell as static HTML', async () => {
  const frameUrl = 'https://policy.example/policy.html?v=2';
  const shell = "<title>Privacy policy</title><body><script>const f=document.createElement('iframe');f.src='/policy.html?v=2';document.body.append(f)</script>";
  const calls: string[] = [];
  const read = createPageReader(async (address, _signal, _maxBytes, origin) => {
    calls.push(address);
    if (address === frameUrl) expect(origin).toBe('https://policy.example');
    return { url: address, contentType: 'text/html', body: Buffer.from(address === url ? shell : '<main>Users can delete their account.</main>') };
  });
  const result = await read(url, new AbortController().signal);
  expect(result.url).toBe(frameUrl);
  expect(result.paragraphs[0].text).toBe('Users can delete their account.');
  expect(calls).toEqual([url, frameUrl]);
});

test('download controls alone do not count as an agreement body', () => {
  const page = { url, title: 'Privacy', links: [], paragraphs: ['下载', '下载'].map((text, i) =>
    ({ id: 'p' + i, section: null, text })) };
  expect(hasBody(page)).toBe(false);
  page.paragraphs[0].text = 'Users may download a copy of their account data.';
  expect(hasBody(page)).toBe(true);
});

test('a standalone network failure notice is not a policy', () => {
  const page = { url, title: 'Privacy', links: [], paragraphs: [{ id: 'p1', section: null, text: '当前网络出现了一些问题，请稍后再试' }] };
  expect(hasBody(page)).toBe(false);
  page.paragraphs[0].text = '网络异常时，客户端会在用户授权后记录错误日志。';
  expect(hasBody(page)).toBe(true);
});

test('waits for a policy app even when the surrounding page contains navigation', async () => {
  const sentence = 'Account holders can request erasure of their personal information.';
  const html = '<title>Company</title><div>Shopping cart and customer support</div><div id="root"></div>' +
    '<script>setTimeout(() => document.querySelector("#root").textContent = ' + JSON.stringify(sentence) + ', 300)</script>';
  const read = createPageReader(async () => ({ url, contentType: 'text/html', body: Buffer.from(html) }));
  const result = await read(url, new AbortController().signal);
  expect(result.paragraphs.map(p => p.text)).toEqual([sentence]);
});

test('omits the CSS-hidden mobile copy after rendering a policy shell', async () => {
  const text = 'Users may request the deletion of their account and personal data.';
  const html = '<style>.mobile {display:none}</style><main></main><script>document.querySelector("main").innerHTML=' +
    JSON.stringify('<section><p>' + text + '</p></section><section class="mobile"><p>' + text + '</p></section>') + '</script>';
  const read = createPageReader(async () => ({ url, contentType: 'text/html', body: Buffer.from(html) }));
  expect((await read(url, new AbortController().signal)).paragraphs.map(p => p.text)).toEqual([text]);
});

test('does not return the default tab for a URL that switches documents', async () => {
  const address = url + '?view=privacy';
  const html = '<main>Default terms of service.</main><script>if(document.URL.includes("view=privacy")){$(".terms").hide();$(".privacy").show()}</script>';
  const read = createPageReader(async () => ({ url: address, contentType: 'text/html', body: Buffer.from(html) }));
  await expect(read(address, new AbortController().signal, () => false)).rejects.toMatchObject({ code: 'TEXT_UNAVAILABLE' });
});
