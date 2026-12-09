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
