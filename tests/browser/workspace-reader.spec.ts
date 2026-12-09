import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

test('an imported workspace retries one failed capture without granting additional reads', async ({ page }) => {
  const selected = 'https://policy.example/terms';
  const source = readFileSync('extension/src/reader-bridge.ts', 'utf8').replace('export {};', '');
  const bridge = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  await page.route('**/reader-test', route => route.fulfill({ contentType: 'text/html',
    body: '<form onsubmit="event.preventDefault()"><input value="' + selected + '"><button>Submit</button></form>' }));
  await page.goto('/reader-test');
  const captures: string[] = [];
  await page.exposeFunction('sendToWorker', (message: { type: string; url: string }) => {
    if (message.type === 'available' || message.type === 'begin-read-turn') return true;
    captures.push(message.url);
    return [2, 5].includes(captures.length) ? { url: selected, finalUrl: selected, text: 'Members may cancel.' } : null;
  });
  await page.evaluate(code => {
    const sendMessage = Reflect.get(window, 'sendToWorker');
    new Function('chrome', '__TOSCAN_WEB_ORIGIN__', code)({runtime: {sendMessage}}, location.origin);
  }, bridge);
  await expect(page.locator('html')).toHaveAttribute('data-toscan-browser-reader', 'available');
  const capture = (url: string) => page.evaluate(url => new Promise(resolve => {
    const id = crypto.randomUUID();
    function accept(event: MessageEvent) {
      if (event.data?.type !== 'toscan-read-result' || event.data.id !== id) return;
      window.removeEventListener('message', accept);
      resolve(event.data.document);
    }
    window.addEventListener('message', accept);
    window.postMessage({type: 'toscan-read', id, url}, location.origin);
  }), url);
  expect(await capture(selected)).toBeNull();
  await page.getByRole('button').click();
  expect(await capture(selected + '/unselected')).toBeNull();
  expect(await capture(selected)).toBeNull();
  expect(await capture(selected)).toMatchObject({ text: 'Members may cancel.' });
  expect(await capture(selected)).toBeNull();
  await page.getByRole('button').click();
  for (let i = 0; i < 3; i++) expect(await capture(selected)).toBeNull();
  expect(captures).toEqual(Array(4).fill(selected));
  await page.getByRole('button').click();
  expect(await capture(selected)).toMatchObject({ text: 'Members may cancel.' });
  expect(await capture(selected)).toBeNull();
  expect(captures).toEqual(Array(5).fill(selected));
});


async function setupBridge(page: import('@playwright/test').Page, reply: (message: any) => unknown) {
  const source = readFileSync('extension/src/reader-bridge.ts', 'utf8').replace('export {};', '');
  const bridge = ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  await page.route('**/reader-test', route => route.fulfill({contentType: 'text/html', body:
    '<form onsubmit="event.preventDefault()"><input value="https://policy.example/terms"><button>Submit</button></form>'}));
  await page.goto('/reader-test');
  await page.exposeFunction('sendToWorker', (message: any) =>
    ['available', 'begin-read-turn'].includes(message.type) ? true : reply(message));
  await page.evaluate(code => {
    new Function('chrome', '__TOSCAN_WEB_ORIGIN__', code)(
      {runtime: {sendMessage: Reflect.get(window, 'sendToWorker')}}, location.origin);
  }, bridge);
  await expect(page.locator('html')).toHaveAttribute('data-toscan-browser-reader', 'available');
  await page.getByRole('button').click();
}
async function requestRead(page: import('@playwright/test').Page, request: object) {
  return page.evaluate(request => new Promise(resolve => {
    const id = crypto.randomUUID();
    function accept(event: MessageEvent) {
      if (event.data?.type !== 'toscan-read-result' || event.data.id !== id) return;
      window.removeEventListener('message', accept);
      resolve(event.data.document);
    }
    window.addEventListener('message', accept);
    window.postMessage({type: 'toscan-read', id, ...request}, location.origin);
  }), request);
}
const parent = 'https://policy.example/terms';
const appendix = 'https://policy.example/appendix';

test('server proofs require the current parent and reject duplicate or cross-site attachments', async ({ page }) => {
  const captures: string[] = [];
  const checks: any[] = [];
  await page.route('**/api/attachment-check', route => {
    const body = route.request().postDataJSON();
    checks.push(body);
    if (body.token === 'network-failure') return route.abort();
    return route.fulfill({status: body.token === 'valid' && body.parent === parent && body.url === appendix ? 204 : 404});
  });
  await setupBridge(page, message => { captures.push(message.url); return {url: message.url, text: 'Attachment.'}; });
  const valid = {url: appendix, target: appendix, related: true, proof: {parent, token: 'valid'}};
  for (const request of [
    {...valid, proof: undefined},
    {...valid, proof: {parent, token: 'invalid'}},
    {...valid, proof: {parent, token: 'network-failure'}},
    {...valid, url: appendix + '/invented', target: appendix + '/invented'},
    {...valid, target: appendix + '/invented'},
    {...valid, url: 'https://other.example/appendix', target: 'https://other.example/appendix'},
  ]) {
    await page.getByRole('button').click();
    expect(await requestRead(page, request)).toBeNull();
  }
  expect(captures).toEqual([]);
  await page.getByRole('button').click();
  expect(await requestRead(page, valid)).toMatchObject({url: appendix});
  expect(await requestRead(page, valid)).toBeNull();
  expect(captures).toEqual([appendix]);
  expect(checks).toHaveLength(4);
  // A still-valid token for A must not work after a submission selecting C.
  await page.locator('input').fill('https://policy.example/other-policy');
  await page.getByRole('button').click();
  expect(await requestRead(page, valid)).toBeNull();
  expect(checks).toHaveLength(4);
});

test('browser-origin attachment evidence stays inside the extension and resets on submit', async ({ page }) => {
  const captures: string[] = [];
  let checks = 0;
  await page.route('**/api/attachment-check', route => { checks++; return route.fulfill({status:404}); });
  await setupBridge(page, message => {
    captures.push(message.url);
    return message.url === parent ? {url: parent, finalUrl: parent, text: 'Policy Appendix', links: [{url: appendix, label: 'Appendix'}]}
      : {url: message.url, finalUrl: message.url, text: 'Attachment.'};
  });
  expect(await requestRead(page, {url: parent})).toMatchObject({url: parent});
  const request = {url: appendix, target: appendix, related: true, proof: {parent, token:'web-upload-is-not-proof'}};
  expect(await requestRead(page, {...request, url: appendix + '/forged', target: appendix + '/forged'})).toBeNull();
  expect(await requestRead(page, request)).toMatchObject({url: appendix});
  expect(await requestRead(page, request)).toBeNull();
  expect(captures).toEqual([parent, appendix]);
  expect(checks).toBe(1);
  await page.getByRole('button').click();
  expect(await requestRead(page, request)).toBeNull();
  expect(checks).toBe(2);
  expect(captures).toEqual([parent, appendix]);
});

test('a selected URL cannot be read concurrently and becomes retryable only after failure', async ({ page }) => {
  let calls = 0;
  let finish: (value: unknown) => void = () => {};
  await setupBridge(page, () => { calls++; return new Promise(resolve => { finish = resolve; }); });
  const first = requestRead(page, {url: parent});
  await expect.poll(() => calls).toBe(1);
  expect(await requestRead(page, {url: parent})).toBeNull();
  expect(await requestRead(page, {url: parent})).toBeNull();
  expect(calls).toBe(1);
  finish(null);
  expect(await first).toBeNull();
  const retry = requestRead(page, {url: parent});
  await expect.poll(() => calls).toBe(2);
  finish({url: parent, finalUrl: parent, text:'Policy'});
  expect(await retry).toMatchObject({url: parent});
  expect(await requestRead(page, {url: parent})).toBeNull();
  expect(calls).toBe(2);
});

test('a pending attachment check cannot cross a new submit', async ({ page }) => {
  let complete: () => Promise<void> = async () => {};
  let checks = 0;
  let captures = 0;
  await page.route('**/api/attachment-check', route => {
    checks++;
    complete = () => route.fulfill({status:204});
  });
  await setupBridge(page, () => { captures++; return null; });
  const first = requestRead(page, {url: appendix, target: appendix, related:true, proof:{parent, token:'valid'}});
  await expect.poll(() => checks).toBe(1);
  await page.getByRole('button').click();
  await complete();
  expect(await first).toBeNull();
  expect(captures).toBe(0);
});
