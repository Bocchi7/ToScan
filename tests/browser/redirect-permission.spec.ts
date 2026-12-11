import { expect, test, chromium } from '@playwright/test';
import { build } from 'esbuild';
import { build as buildExtension } from 'vite';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const source = 'https://source.example/terms';
const target = 'https://destination.example/privacy';
const clause = 'You can withdraw permission to share your account information at any time.';
let compiled: string;
test.beforeAll(async () => {
  compiled = await mkdtemp(join(tmpdir(), 'toscan-permission-build-'));
  const previous = process.env.VITE_TOSCAN_WEB_URL;
  process.env.VITE_TOSCAN_WEB_URL = 'http://localhost:5174';
  try {
    await buildExtension({ configFile: resolve('vite.extension.config.ts'), logLevel: 'silent', build: { outDir: compiled } });
  } finally {
    if (previous === undefined) delete process.env.VITE_TOSCAN_WEB_URL;
    else process.env.VITE_TOSCAN_WEB_URL = previous;
  }
});
test.afterAll(async () => { if (compiled) await rm(compiled, { recursive: true, force: true }); });

async function setup(native = false) {
  const dir = await mkdtemp(join(tmpdir(), 'toscan-permission-test-'));
  const extension = join(dir, 'extension');
  await cp(compiled, extension, { recursive: true });
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions.push('https://source.example/*');
  if (!native) manifest.host_permissions.push('https://destination.example/*');
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  // Exercise the production sidebar permission client and shared component in
  // an extension page without involving scanning, analysis or a model.
  await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ReadPermissionPrompts} from './web/src/ReadPermissionPrompts.tsx';
    import {resolveReadPermission} from './extension/src/permission-client.ts';
    function App(){return <><button id="start" onClick={async()=>{
      window.result = await resolveReadPermission(await chrome.runtime.sendMessage({type:'panel-capture',url:${JSON.stringify(source)},target:${JSON.stringify(target)}}));
    }}>Read</button><ReadPermissionPrompts/></>};
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, outfile: join(extension, 'permission-test.js'), bundle: true, format: 'esm', jsx: 'automatic' });
  await writeFile(join(extension, 'panel.html'), '<div id="root"></div><script type="module" src="permission-test.js"></script>');
  const context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  await context.route(source, route => route.fulfill({ contentType: 'text/html', body: '<script>location.replace(' + JSON.stringify(target) + ')</script>' }));
  await context.route(target, route => route.fulfill({ contentType: 'text/html', body: '<title>Privacy policy</title><main><h1>Privacy policy</h1>' + Array.from({length: 4}, (_, i) => '<p>Clause ' + i + ': ' + clause + '</p>').join('') + '</main>' }));
  await worker.evaluate(({ target, native }) => {
    // Attach Playwright's local route before the extension starts navigation;
    // Chrome otherwise sends the initial request before CDP sees the new tab.
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = (async (options: chrome.tabs.CreateProperties) => {
      const tab = await create({ ...options, url: 'about:blank' });
      await new Promise(resolve => setTimeout(resolve, 200));
      if (options.url) await chrome.tabs.update(tab.id!, { url: options.url });
      return tab;
    }) as typeof chrome.tabs.create;
    const state = globalThis as typeof globalThis & { testGranted: boolean; sourceGranted: boolean; testDecision: boolean; testCalls: number; testErrors: string[] };
    state.testGranted = false; state.sourceGranted = true; state.testDecision = true; state.testCalls = 0; state.testErrors = [];
    const contains = chrome.permissions.contains.bind(chrome.permissions);
    chrome.permissions.contains = ((permissions: chrome.permissions.Permissions) => permissions.origins?.includes(new URL(target).origin + '/*')
      ? Promise.resolve(state.testGranted) : permissions.origins?.includes('https://source.example/*') ? Promise.resolve(state.sourceGranted) : contains(permissions)) as typeof chrome.permissions.contains;
    const request = chrome.permissions.request.bind(chrome.permissions);
    chrome.permissions.request = ((permissions: chrome.permissions.Permissions) => {
      state.testCalls++;
      if (native) return request(permissions).catch(error => { state.testErrors.push(String(error)); return false; });
      if (permissions.origins?.includes('https://source.example/*')) state.sourceGranted = state.testDecision;
      else state.testGranted = state.testDecision;
      return Promise.resolve(state.testDecision);
    }) as typeof chrome.permissions.request;
  }, { target, native });
  for (const page of context.pages()) await page.close();
  return { context, worker, id, close: async () => { await context.close(); await rm(dir, { recursive: true, force: true }); } };
}

async function startWorkbench(env: Awaited<ReturnType<typeof setup>>, imported = true) {
  const page = await env.context.newPage();
  const address = 'http://localhost:5174/?permission-test';
  await page.goto(address);
  if (imported) await env.worker.evaluate(async ({ address, source }) => {
    const tab = (await chrome.tabs.query({})).find(t => t.url === address)!;
    await chrome.storage.session.set({ ['import-' + tab.id]: [source] });
  }, { address, source });
  await page.reload();
  await page.waitForFunction(() => !!document.documentElement.dataset.toscanBrowserRead);
  const posts: any[] = [];
  await page.route('**/api/analyses', route => {
    posts.push(route.request().postDataJSON());
    return route.fulfill(posts.length === 1 ? { status: 409, json: { error: {
      code: 'BROWSER_READ_NEEDED', urls: [source], targets: { [source]: target }, resumeToken: 'same-turn',
    } } } : { status: 201, json: { analysisId: 'a1' } });
  });
  await page.evaluate(async source => {
    const path = '/src/api.ts';
    const { createHttpApi } = await import(path);
    const form = document.createElement('form');
    form.innerHTML = '<input><button id="read-test">Read test</button>';
    form.querySelector('input')!.value = source;
    form.onsubmit = event => {
      event.preventDefault();
      (window as any).result = createHttpApi().create({ urls: [source], question: 'Who sees my data?', consentToModel: true });
    };
    document.body.append(form);
  }, source);
  await page.locator('#read-test').click();
  return { page, posts };
}

test('sidebar grants or declines in place and resumes only the verified document', async () => {
  const env = await setup();
  try {
    const page = await env.context.newPage();
    await page.goto('chrome-extension://' + env.id + '/panel.html');
    await page.locator('#start').click();
    await expect(page.getByRole('dialog', { name: '需要读取网站协议' })).toBeVisible();
    expect(env.context.pages()).toHaveLength(1);
    // A synthetic click must not trigger a browser permission request.
    await page.getByRole('button', { name: '申请读取权限' }).evaluate(button => (button as HTMLButtonElement).click());
    expect(await env.worker.evaluate(() => (globalThis as any).testCalls)).toBe(0);
    await page.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).result?.text)).toContain(clause);
    expect(await page.evaluate(() => (window as any).result.authorizedRedirect)).toBe(true);
    expect(env.context.pages()).toHaveLength(1);
    expect(await env.worker.evaluate(() => (globalThis as any).testCalls)).toBe(1);
    // Already granted: capture directly, without another prompt.
    await page.evaluate(() => { (window as any).result = undefined; });
    await page.locator('#start').click();
    await expect.poll(() => page.evaluate(() => (window as any).result?.text)).toContain(clause);
    expect(await env.worker.evaluate(() => (globalThis as any).testCalls)).toBe(1);
    await env.worker.evaluate(() => { (globalThis as any).testGranted = false; (globalThis as any).testDecision = false; });
    await page.evaluate(() => { (window as any).result = undefined; });
    await page.locator('#start').click();
    await page.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).result)).toBe(null);
    await expect(page.getByText('未获得浏览器读取权限，本次跳过该材料。此提示不代表整轮分析失败。')).toBeVisible();
    expect(env.context.pages()).toHaveLength(1);
  } finally { await env.close(); }
});

test('workbench uses trusted clicks through the real bridge and preserves the server resume token', async () => {
  const env = await setup();
  try {
    const { page, posts } = await startWorkbench(env);
    await expect(page.getByRole('dialog', { name: '需要读取网站协议' })).toBeVisible();
    expect(env.context.pages()).toHaveLength(1);
    await page.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].resumeToken).toBe('same-turn');
    expect(posts[1].browserDocuments[0]).toMatchObject({ url: source, finalUrl: target, authorizedRedirect: true });
    expect(posts[1].browserDocuments[0].text).toContain(clause);
    expect(await env.worker.evaluate(() => (globalThis as any).testCalls)).toBe(1);
    expect(env.context.pages()).toHaveLength(1);
  } finally { await env.close(); }
});

test('real Chrome accepts the workbench click as a permission gesture', async () => {
  const env = await setup(true);
  try {
    const { page, posts } = await startWorkbench(env);
    await page.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => env.worker.evaluate(() => (globalThis as any).testCalls)).toBe(1);
    // Native permission UI is browser chrome, not page DOM. Verify the actual
    // API accepts the gesture; grant/deny outcomes are covered deterministically above.
    await page.waitForTimeout(300);
    expect(await env.worker.evaluate(() => (globalThis as any).testErrors)).toEqual([]);
    await page.getByRole('button', { name: '跳过' }).click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].browserDocuments).toEqual([]);
    expect(env.context.pages()).toHaveLength(1);
  } finally { await env.close(); }
});

test('directly opened workbench asks for source and redirect permissions without an import grant', async ({}, info) => {
  const env = await setup();
  try {
    await env.worker.evaluate(() => { (globalThis as any).sourceGranted = false; });
    const { page, posts } = await startWorkbench(env, false);
    const dialog = page.getByRole('dialog', { name: '需要读取网站协议' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.read-permission-site')).toHaveText('source.example');
    await page.screenshot({ path: info.outputPath('permission-dialog.png') });
    expect(env.context.pages()).toHaveLength(1);
    await dialog.getByRole('button', { name: '申请读取权限' }).click();
    await expect(dialog.locator('.read-permission-site')).toHaveText('destination.example');
    await dialog.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].browserDocuments[0]).toMatchObject({ url: source, finalUrl: target, authorizedRedirect: true });
    expect(await env.worker.evaluate(() => (globalThis as any).testCalls)).toBe(2);
  } finally { await env.close(); }
});

test('an imported workbench can authorize a new cross-site supplementary URL on the next submit', async () => {
  const env = await setup();
  try {
    const { page, posts } = await startWorkbench(env);
    await page.getByRole('button', { name: '跳过' }).click();
    await expect.poll(() => posts.length).toBe(2);
    const followUps: any[] = [];
    await page.route('**/api/analyses/a1/messages', route => {
      followUps.push(route.request().postDataJSON());
      return route.fulfill(followUps.length === 1 ? { status: 409, json: { error: {
        code: 'BROWSER_READ_NEEDED', urls: [target], targets: { [target]: target }, resumeToken: 'supplement-turn',
      } } } : { status: 201, json: { analysisId: 'a1' } });
    });
    await page.evaluate(async target => {
      const path = '/src/api.ts';
      const { createHttpApi } = await import(path);
      const form = document.querySelector<HTMLFormElement>('#read-test')!.closest('form')!;
      form.querySelector('input')!.value = target;
      form.onsubmit = event => {
        event.preventDefault();
        (window as any).result = createHttpApi().followUp('a1', { additionalUrls: [target], question: 'Also read this policy.', consentToModel: true });
      };
    }, target);
    await page.locator('#read-test').click();
    const dialog = page.getByRole('dialog', { name: '需要读取网站协议' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.read-permission-site')).toHaveText('destination.example');
    await dialog.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => followUps.length).toBe(2);
    expect(followUps[0].browserReadUrls).toEqual([target]);
    expect(followUps[1].resumeToken).toBe('supplement-turn');
    expect(followUps[1].browserDocuments[0]).toMatchObject({ url: target, finalUrl: target });
    expect(env.context.pages()).toHaveLength(1);
  } finally { await env.close(); }
});

test('a verified same-origin attachment is confirmed before browser reading', async () => {
  const target = 'https://source.example/appendix';
  const env = await setup();
  try {
    await env.context.route(target, route => route.fulfill({contentType: 'text/html', body:
      '<title>Privacy policy</title><main><h1>Privacy policy</h1>' + Array.from({length: 4}, () => '<p>' + clause + '</p>').join('') + '</main>'}));
    const page = await env.context.newPage();
    await page.goto('http://localhost:5174/');
    await page.waitForFunction(() => document.documentElement.dataset.toscanBrowserReader === 'available');
    await page.route('**/api/attachment-check', route => {
      expect(route.request().postDataJSON()).toEqual({token: 'related-turn', parent: source, url: target});
      return route.fulfill({status: 204});
    });
    const posts: any[] = [];
    await page.route('**/api/analyses', route => {
      posts.push(route.request().postDataJSON());
      return route.fulfill(posts.length === 1 ? { status: 409, json: { error: {
        code: 'BROWSER_READ_NEEDED', urls: [target], relatedUrls: [target], targets: { [target]: target }, resumeToken: 'related-turn',
      } } } : { status: 201, json: { analysisId: 'a1' } });
    });
    await page.evaluate(async source => {
      const path = '/src/api.ts';
      const { createHttpApi } = await import(path);
      const form = document.createElement('form');
      form.innerHTML = '<input><button id="related-test">Read test</button>';
      form.querySelector('input')!.value = source;
      form.onsubmit = event => {
        event.preventDefault();
        (window as any).result = createHttpApi().create({ urls: [source], question: 'Read linked policy', consentToModel: true });
      };
      document.body.append(form);
    }, source);
    await page.locator('#related-test').click();
    const dialog = page.getByRole('dialog', { name: '需要读取网站协议' });
    await expect(dialog).toContainText('关联协议');
    expect(env.context.pages()).toHaveLength(1);
    await dialog.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].relatedRead).toBe('complete');
    expect(posts[1].resumeToken).toBe('related-turn');
    expect(posts[1].browserDocuments[0]).toMatchObject({ url: target, finalUrl: target });
  } finally { await env.close(); }
});

test('a granted redirect reads the inline document and returns its related links to the workbench', async () => {
  const env = await setup();
  try {
    const content = '<main><h1>Privacy policy</h1>' + Array.from({length: 4}, (_, i) =>
      '<p>Clause ' + i + ': ' + clause + '</p>').join('') + '<a href="https://related.example/privacy">Related privacy policy</a></main>';
    await env.context.route(target, route => route.fulfill({ contentType: 'text/html', body:
      '<title>Privacy policy</title><p>Open the app</p><iframe style="width:500px;height:720px" srcdoc="' +
      content.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>' }));
    const { page, posts } = await startWorkbench(env);
    await page.getByRole('button', { name: '申请读取权限' }).click();
    await expect.poll(() => posts.length).toBe(2);
    const document = posts[1].browserDocuments[0];
    expect(document.text).toContain(clause);
    expect(document.text).not.toContain('Open the app');
    expect(document.finalUrl).toBe(target);
    expect(document.authorizedRedirect).toBe(true);
    expect(document.links).toContainEqual({url: 'https://related.example/privacy', label: 'Related privacy policy'});
  } finally { await env.close(); }
});
