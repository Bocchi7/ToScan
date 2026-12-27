import assert from 'node:assert/strict';
import test from 'node:test';
import config from '../../config/default.json' with {type: 'json'};
import { hasBody } from './document-body.ts';
import { extractPage } from './extract.ts';
import { createPageReader } from './page-reader.ts';
import { createService } from './session-service.ts';
import { needsPolicyDns, type WebResource } from './public-web.ts';

const url = 'https://publisher.example/agreement';
const signal = new AbortController().signal;
const resource = (url: string, html: string, contentType = 'text/html'): WebResource =>
  ({ url, body: Buffer.from(html), contentType });
const noRender = () => false;
const texts = (html: string) => extractPage(html, url).paragraphs.map(p => p.text);

const shells = [
  '<p>星河</p>', '<p>星河&#8203;</p><p>加载中…</p>', '<div>Loading . . .</div>',
  '<p>请稍候</p><footer>© 2026 Example</footer>', '<p>Just a moment...</p><p>Verify you are human</p>',
  '<p>You need to enable JavaScript to run this app.</p>', '<p>请启用 JavaScript 以便继续</p>',
  '<p>安全验证</p><p>请完成安全验证。</p>', '<p>获取数据失败</p><p>版权所有 2026</p>',
  '<p>页面加载失败</p>', '<span>&#xfeff;&#8203;</span>', '<p>请先登录</p>',
  '<ul><li><a href="/privacy">隐私政策</a></li><li><a href="/terms">服务协议</a></li></ul>',
  '<template><p>未发布正文。</p></template><noscript>旧版本</noscript><p>访问受限</p>',
];

for (const placeholder of shells) {
  test('UI text never supplies evidence: ' + placeholder.slice(0, 40), async () => {
    const html = '<title>星河</title>' + placeholder;
    for (const rendered of [false, true]) assert.equal(hasBody(extractPage(html, url, rendered)), false);
    let attempts = 0;
    const read = createPageReader(async address => resource(address, html));
    await assert.rejects(read(url, signal, () => { attempts++; return false; }, true),
      {code: 'TEXT_UNAVAILABLE', browserSource: url});
    assert.equal(attempts, 1);
  });
}

// Vary viewer IDs, application code and sibling chrome independently of the site.
for (const id of ['root','app','j-root','site_app','app-mount','__next']) {
  test('empty mount does not publish static chrome: ' + id, () => {
    for (const script of ['<script src="/main.js"></script>','<script type="module">boot()</script>']) {
      for (const chrome of ['<p>品牌中文名</p>', '<span>Site name</span><p>Loading…</p>', '<p>© Site</p>']) {
        const html = '<title>用户协议</title><div id="' + id + '"></div>' + chrome + script;
        assert.equal(hasBody(extractPage(html, url)), false, html);
      }
    }
  });
}

const clauses = ['可随时撤回同意。', 'We do not sell your data.', '您可以注销账号。', 'Data is kept for 30 days.'];
for (const [tag, attributes] of [['main',''],['article',''],['div','role="main"'],['div','class="agreementpreview agr-content"']]) {
  test('published document survives empty sibling and unrelated UI: ' + tag + attributes, async () => {
    for (const clause of clauses) for (const noise of [
      '<nav>Menu</nav>', '<div id="App"></div><script src="/reminder.js"></script>',
      '<footer>© Publisher</footer>', '<form><label>登录<input></label></form>',
    ]) {
      const html = '<title>Privacy Policy</title>' + noise + '<' + tag + ' ' + attributes + '><h1>Privacy Policy</h1>' +
        '<p hidden>撤销的旧版。</p><p style="visibility: hidden !important">广告</p><p>' + clause + '</p></' + tag + '>';
      const reader = createPageReader(async u => resource(u, html));
      const doc = await reader(url, signal, noRender);
      assert.deepEqual(doc.paragraphs, [{id: 'p1', section: 'Privacy Policy', text: clause}], html);
    }
  });
}

test('dedicated document viewer keeps short table cells in order even beside an app', () => {
  const rows = Array.from({length: 12}, (_,i) => '<tr><td>公司' + i + '</td><td>提供身份校验与支付处理服务</td></tr>');
  const html = '<title>数据共享情况说明</title><div class="agreementpreview"><p>' +
    '我们仅会在已经取得您的同意或其他依法可向第三方共享数据的情况下，向其提供您的个人信息：</p>' +
    '<table>' + rows.join('') + '</table></div><div id="App"></div>';
  const doc = extractPage(html, url);
  assert.ok(hasBody(doc));
  assert.equal(doc.paragraphs.length, 25);
  assert.equal(doc.paragraphs[23].text, '公司11');
});

test('prose inside label survives, field labels and form values do not', () => {
  const html = '<main><h2>隐私</h2><label><p>首条。</p><ul><li>第二条。</li></ul></label>' +
    '<label for="field"><p>字段名</p></label><label><p>私密</p><span><input></span></label>' +
    '<form><label><p>登录提示</p></label><input value="secret"></form>' +
    '<h2>责任</h2><label><p>尾条。</p></label></main>';
  assert.deepEqual(texts(html), ['首条。','第二条。','尾条。']);
});

test('single rich text document excludes sharing modal and loading overlay', () => {
  const body = 'A clause about keeping user data private. '.repeat(8).trim();
  const rich = '<div class="rich-text-container ql-editor"><p>' + body + '</p></div>';
  assert.deepEqual(texts(rich + '<div role="dialog">Copy code</div><p>Loading...</p>'), [body]);
  assert.deepEqual(texts(rich + rich), [body, body]);
});

test('the two-step viewer shares one budget and never cites the old edition', async () => {
  const resources = ['<script>location.replace("/viewer")</script><p>Old agreement.</p>',
    '<iframe src="/current"></iframe>', '<article><p>Current agreement.</p></article>'];
  const calls: number[] = [];
  const reader = createPageReader(async (address, _, remaining, origin) => {
    if (calls.length) assert.equal(origin, new URL(url).origin);
    calls.push(remaining);
    return resource(address, resources[calls.length - 1]);
  });
  const page = await reader(url, signal, noRender);
  assert.equal(page.url, 'https://publisher.example/current');
  assert.deepEqual(page.paragraphs.map(p => p.text), ['Current agreement.']);
  assert.equal(calls[2], config.limits.maxResponseBytes - Buffer.byteLength(resources[0] + resources[1]));
});

test('loops, extra hops and off-origin viewer responses fail closed', async () => {
  for (const mode of ['loop', 'depth', 'off-origin']) {
    let calls = 0;
    const reader = createPageReader(async u => {
      calls++;
      if (mode === 'off-origin' && calls === 2) return resource('https://other.example/', '<p>Unrelated.</p>');
      return resource(u, '<iframe src="/' + (mode === 'loop' && calls === 2 ? 'agreement' : calls) + '"></iframe>');
    });
    await assert.rejects(reader(url, signal, noRender), {code: 'TEXT_UNAVAILABLE'});
    assert.equal(calls, mode === 'depth' ? 3 : 2);
  }
});

const source = 'https://st.music.163.com/official-terms/service';
const script = 'https://s5.music.126.net/static_public/abc123/main.cafe.js';
const target = 'https://y.music.163.com/g/yida/' + 'a'.repeat(32);
const shell = '<title>网易云音乐</title><style>.f-hide,.j-hide{display:none!important}</style>' +
  '<div id="j-root"></div><p class="f-hide">网易云音乐</p><script src="' + script + '"></script>';
const table = 'var routes={"网易云音乐服务条款中文":"' + target + '"};';
const landing = '<title>网易云音乐服务条款</title><h1>网易云音乐服务条款</h1><p>' +
  '我们在获得用户同意后提供服务。'.repeat(10) + '</p><p>最后一条。</p>';

test('music viewer reads only verified public resources and preserves the evidence URL', async () => {
  const seen: string[] = [];
  const read = createPageReader(async (u, _, limit, origin, document, secure) => {
    seen.push(u);
    if (u === source) return resource(u, shell);
    assert.equal(secure, true);
    assert.equal(origin, new URL(u).origin);
    assert.ok(limit < config.limits.maxResponseBytes);
    if (u === script) return resource(u, table, 'application/javascript; charset=utf-8');
    assert.equal(document, true);
    return resource(u, landing);
  });
  const page = await read(source, signal, noRender);
  assert.deepEqual(seen, [source,script,target]);
  assert.equal(page.url, target);
  assert.equal(page.paragraphs.at(-1)?.text, '最后一条。');
  assert.equal(page.paragraphs.length, 2);
});

for (const mode of ['foreign bundle','wrong locale','duplicate','foreign target','changed title','redirect','thin','wrong MIME']) {
  test('unverified route falls back without returning the brand: ' + mode, async () => {
    const seen: string[] = [];
    const read = createPageReader(async u => {
      seen.push(u);
      if (seen.length === 1) return resource(u, mode === 'foreign bundle' ? shell.replace('s5.music.126.net','other.example') : shell);
      if (u === script) return resource(u, mode === 'duplicate' ? table + table :
        mode === 'foreign target' ? table.replace('y.music.163.com','other.example') : table, 'text/javascript');
      return resource(mode === 'redirect' ? u + '/else' : u, mode === 'changed title' ? landing.replace('服务条款','隐私政策') :
        mode === 'thin' ? '<title>网易云音乐服务条款</title><p>网易云音乐</p>' : landing,
        mode === 'wrong MIME' ? 'text/plain' : 'text/html');
    });
    const requested = mode === 'wrong locale' ? source + '?lang=en' : source;
    await assert.rejects(read(requested, signal, noRender, true), {code: 'TEXT_UNAVAILABLE', browserSource: requested});
    assert.ok(seen.every(u => [requested, script, target].includes(u)));
    if (mode === 'wrong locale' || mode === 'foreign bundle') assert.equal(seen.length, 1);
  });
}

test('synthetic DNS fallback stays exact and rejects mixed/private answers', () => {
  for (const host of ['st.music.163.com','s5.music.126.net','y.music.163.com','terms.alicdn.com']) {
    const fake = [{address:'198.18.1.5'}];
    assert.equal(needsPolicyDns(host, fake, ''), true);
    assert.equal(needsPolicyDns(host + '.example', fake, ''), false);
    assert.equal(needsPolicyDns(host, [...fake,{address:'127.0.0.1'}], ''), false);
  }
});

test('the same status-only screen is rejected as plain text or a browser capture', async t => {
  const content = 'Loading...\n'.repeat(30);
  const read = createPageReader(async u => resource(u, content, 'text/plain'));
  await assert.rejects(read(url, signal), {code:'TEXT_UNAVAILABLE'});
  const service = createService(async () => assert.fail('empty page reached analysis'),
    createPageReader(async u => resource(u, '')), config.limits);
  t.after(() => service.close());
  const result = await service.create({urls:[url], consentToModel:true, question:'What terms apply?',
    browserDocuments:[{url, finalUrl:url, title:'Policy', text:content}]});
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.documentReads, [{url,status:'failed'}]);
});

const parent = '<main><p>您可<a href="/permission">点击此处</a>查看应用权限说明。</p>' +
  '<p>前一句。您可<a href="/partners"><b>点击此处</b></a>查看数据合作方情况说明。</p>' +
  '<p>您可<a href="/sdk">点击此处</a><strong>查看我们接入的SDK详情。</strong></p></main>';
test('ambiguous anchors and invisible siblings cannot assign another link a disclosure label', () => {
  const page = extractPage('<p><a href="/one">点击此处</a>和<a href="/two">点击此处</a>查看SDK详情。</p>' +
    '<p><a href="/three">此处</a><span hidden>共享清单</span></p>', url);
  assert.deepEqual(page.links.map(l => l.label), ['点击此处','点击此处','此处']);
  assert.equal(extractPage(parent,url).links[1].label, '您可点击此处查看数据合作方情况说明');
});

for (const [question, slots, expected] of [
  ['第三方软件及信息泄露风险', 2, ['/sdk','/partners']],
  ['接入了哪些SDK？', 1, ['/sdk']],
  ['向谁共享数据？', 2, ['/partners']],
  ['怎么注销账户？', 2, []],
] as const) {
  test('evidence selection respects the remaining budget: ' + question, async t => {
    const seen: string[] = [];
    const service = createService(async input => {
      assert.deepEqual(input.knownMaterials.map(m => new URL(m.document.url).pathname), expected);
      return {findings:[], gaps:[]};
    }, createPageReader(async u => {
      seen.push(new URL(u).pathname);
      return resource(u, u === url ? parent : '<p>用户可单独撤回授权。</p>');
    }), {...config.limits, maxNewUrlsPerTurn: slots + 1});
    t.after(() => service.close());
    const result = await service.create({urls:[url], question, consentToModel:true});
    assert.ok(result.ok);
    assert.deepEqual(result.value.answer.gaps, []);
    assert.deepEqual(seen, ['/agreement', ...expected]);
  });
}

test('unknown application shells use the rendered document, never hidden stale text', async () => {
  for (const html of [
    '<title>Terms</title><style>.misc,.archived { display:none !important }</style><p class="archived">Old policy.</p>',
    '<title>Terms</title><div id="app">Example Brand</div><script src="/app.js"></script>',
    '<title>Terms</title><div id="j-root"></div><p>Loading . . .</p><script type="module">boot()</script>',
  ]) {
    let renders = 0;
    const reader = createPageReader(async u => resource(u, html), async initial => {
      renders++;
      assert.equal(initial.url, url);
      return extractPage('<title>Terms</title><main><p>Current clause.</p></main>', initial.url, true);
    });
    const result = await reader(url, signal);
    assert.equal(renders, 1);
    assert.deepEqual(result.paragraphs.map(p => p.text), ['Current clause.']);
  }
});

test('a failed render or unchanged shell cannot silently succeed', async () => {
  for (const outcome of ['unavailable','unchanged','moved']) {
    const html = '<title>Example</title><p>Example</p>';
    const reader = createPageReader(async u => resource(u, html), async initial => {
      if (outcome === 'unavailable') throw new Error('no browser');
      return extractPage(outcome === 'unchanged' ? html :
        '<p>Stale clause.</p><script>location.replace("/new")</script>', initial.url, true);
    });
    await assert.rejects(reader(url, signal, () => true, true), {code:'TEXT_UNAVAILABLE', browserSource:url});
  }
});

test('client-side cancellation during routing stops the read before another attempt', async () => {
  const controller = new AbortController();
  const error = new Error('cancelled by client');
  const read = createPageReader(async u => {
    if (u === source) return resource(u, shell);
    controller.abort(error);
    throw error;
  }, async () => assert.fail('rendered after cancellation'));
  await assert.rejects(read(source, controller.signal), error);
});


test('ten selected documents leave space for the two matching disclosures without an unbounded crawl', async t => {
  const urls = Array.from({length:10}, (_,i) => url + '/' + i);
  let active = 0;
  let peak = 0;
  const service = createService(async input => {
    assert.deepEqual(input.seedResults.map(r => r.ok && r.material.document.url), urls);
    assert.deepEqual(input.knownMaterials.map(m => new URL(m.document.url).pathname), ['/sdk','/partners']);
    return {findings:[], gaps:[]};
  }, createPageReader(async u => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return resource(u, u === urls[9] ? parent : '<main>用户可以撤回授权。</main>');
  }));
  t.after(() => service.close());
  const result = await service.create({urls,question:'第三方软件共享清单',consentToModel:true});
  assert.ok(result.ok);
  assert.deepEqual(result.value.answer.gaps, []);
  assert.equal(peak, 3);
  assert.equal(result.value.answer.documentReads?.length, 10);
  assert.deepEqual(await service.create({urls:[...urls,url],question:'测试',consentToModel:true}),
    {ok:false,code:'INVALID_INPUT'});
});

test('turning off lookups suppresses automatic disclosure reads too', async t => {
  const seen: string[] = [];
  const service = createService(async () => ({findings:[],gaps:[]}), createPageReader(async u => {
    seen.push(u);
    return resource(u, parent);
  }), {...config.limits, maxLookupRounds:0});
  t.after(() => service.close());
  await service.create({urls:[url],question:'第三方软件共享范围',consentToModel:true});
  assert.deepEqual(seen,[url]);
});


test('a published default directory is not a document and never triggers link reads', async () => {
  const links = '<p><a href="/a">用户协议</a></p><p><a href="/b">隐私协议</a></p>';
  for (const [content, code] of [[links, 'POLICY_INDEX'], [links + '<p>Additional prose.</p>', 'TEXT_UNAVAILABLE']]) {
    const config = JSON.stringify([{default:true,title:'协议目录',content}]);
    const seen: string[] = [];
    const read = createPageReader(async u => {
      seen.push(u);
      return resource(u, '<title>协议目录</title><script>window.fdConfig = ' + config + ';</script>');
    });
    await assert.rejects(read(url, signal, noRender), {code});
    assert.deepEqual(seen,[url]);
  }
});
