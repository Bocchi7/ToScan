// No dev server or live web access. Use the production Playwright sandbox and
// exercise real JavaScript. Intercept *only* the resource reader, never the DOM.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createPageReader } from '../src/server/page-reader.ts';
import { renderPage } from '../src/server/render-page.ts';
import { hasBody } from '../src/server/document-body.ts';
import { extractPage } from '../src/server/extract.ts';

const origin = 'https://policy.example.test';
const clause = '本隐私政策说明如何管理您的账户。您可以在设置中的权限管理页面关闭位置访问权限。撤销授权后，我们停止收集新的位置信息。您也可以申请查阅、更正或删除已保存的个人资料。我们将在验证您的身份后向您告知处理结果及无法执行请求时的具体原因。';
const shell = '<title>服务协议</title><main></main><span style="display:none">网易云音乐</span>';
const html = content => ['text/html; charset=utf-8', content];
const script = code => ['application/javascript', code];
const fixtures = [
  {
    name: 'static-control', dynamic: false, final: '/terms',
    files: { '/terms': html('<title>服务协议</title><main><p>' + clause + '</p></main>') },
  },
  {
    name: 'hidden-label-redirect', dynamic: true, final: '/policy',
    files: {
      '/terms': html(shell + '<script src="/move.js"></script>'),
      '/move.js': script('setTimeout(() => location.replace("/policy"), 60);'),
      '/policy': html('<title>服务协议</title><main></main><script>document.querySelector("main").textContent=' + JSON.stringify(clause) + '</script>'),
    },
  },
  {
    name: 'delayed-fetch', dynamic: true, final: '/terms',
    files: {
      '/terms': html(shell + '<script src="/app.js"></script>'),
      '/app.js': script('setTimeout(async () => {const r = await fetch("/data"); document.querySelector("main").textContent = await r.text()}, 700)'),
      '/data': ['text/plain; charset=utf-8', clause],
    },
  },
  {
    name: 'computed-hidden-edition', dynamic: true, final: '/terms',
    files: {
      '/terms': html(shell + '<style>.retired{display:none}</style><script src="/edition.js"></script>'),
      '/edition.js': script('document.querySelector("main").innerHTML=' +
        JSON.stringify('<p class="retired">旧版协议已废止。</p><p>' + clause + '</p>')),
    },
  },
];

async function check({ name, dynamic, files, final }) {
  const initial = origin + '/terms';
  const seen = [];
  let attempts = 0, completed = 0, launchFailure;
  const read = createPageReader(async (url, signal, limit) => {
    signal.throwIfAborted();
    const path = url.slice(origin.length);
    seen.push(path);
    assert.equal(url, origin + path);
    assert(Object.hasOwn(files, path));
    const [contentType, source] = files[path];
    const body = Buffer.from(source);
    assert(body.length <= limit);
    return { url, contentType, body };
  }, async (...args) => {
    attempts++;
    try {
      const doc = await renderPage(...args);
      completed++;
      return doc;
    } catch (err) {
      // createPageReader normally normalizes render errors to TEXT_UNAVAILABLE.
      launchFailure = err.message.match(/spawn (?:EPERM|EACCES)/i)?.[0];
      if (/Executable doesn.t exist/i.test(err.message)) launchFailure = 'missing Chromium';
      throw err;
    }
  });
  const start = performance.now();
  const result = () => ({ name, dynamic, attempts, completed, seen, ms: Math.round(performance.now() - start) });
  try {
    const source = files['/terms'][1];
    assert.equal(hasBody(extractPage(source, initial)), !dynamic);
    if (dynamic) assert(!source.includes(clause));
    const document = await read(initial, AbortSignal.timeout(35_000));
    assert.equal(document.url, origin + final);
    assert.deepEqual(document.paragraphs.map(p => p.text), [clause]);
    assert.deepEqual(seen, Object.keys(files));
    assert.equal(attempts, Number(dynamic));
    assert.equal(completed, Number(dynamic));
    return { ...result(), status: 'passed' };
  } catch (err) {
    return { ...result(), status: launchFailure ? 'blocked' : 'failed',
      reason: launchFailure ?? (err.code || err.name) };
  }
}
const results = [];
for (const fixture of fixtures) {
  const result = await check(fixture);
  results.push(result);
  console.log(result.name, result.status, result.reason ?? '', result.seen);
}
if (process.argv.includes('--save')) {
  await writeFile(new URL('../tests/backend-performance/rendering.json', import.meta.url),
    JSON.stringify({ node: process.version, platform: process.platform, fixtures: 'synthetic, offline', results }, null, 2) + '\n');
}
if (results.some(r => r.status === 'failed')) process.exitCode = 1;
else if (results.some(r => r.status === 'blocked')) process.exitCode = 2;
