import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageReader } from './page-reader.ts';
import { extractPage } from './extract.ts';
import { needsPolicyDns, ReadError } from './public-web.ts';
import { assessBody, hasBody } from './render-page.ts';

test('a brand-only script shell cannot fall back to its placeholder when rendering is unavailable', async () => {
  const url = 'https://example.org/terms';
  const html = '<title>示例音乐</title><style>.placeholder{display:none}</style>' +
    '<div id="content-host"></div><p class="placeholder">示例音乐</p><script src="/app.js"></script>';
  const page = extractPage(html, url);
  assert.equal(page.contentSignals?.titleOnly, true);
  assert.equal(page.contentSignals?.visibilityUncertain, true);
  assert.deepEqual(assessBody(page), { state: 'needs-render', reason: 'TITLE_PLACEHOLDER', hasProse: false });
  const read = createPageReader(async () => ({ url, contentType: 'text/html', body: Buffer.from(html) }));
  for (const browserAvailable of [false, true]) {
    await assert.rejects(read(url, new AbortController().signal, () => false, browserAvailable),
      { code: 'TEXT_UNAVAILABLE', ...(browserAvailable ? { browserSource: url } : {}) });
  }
});

test('short published clauses stay readable despite scripts, CSS classes and unrelated empty containers', async () => {
  const url = 'https://example.org/terms';
  const text = '用户可随时撤回授权。';
  const html = '<title>服务协议</title><main class="document"><p>' + text + '</p><div id="ad"></div></main>' +
    '<script src="/analytics.js"></script>';
  assert.equal(assessBody(extractPage(html, url)).state, 'readable');
  const read = createPageReader(async () => ({ url, contentType: 'text/html', body: Buffer.from(html) }));
  const result = await read(url, new AbortController().signal, () => { throw Error('Unexpected render'); });
  assert.deepEqual(result.paragraphs.map(p => p.text), [text]);
});

test('an empty content landmark and executable script ask for rendering without treating JSON data as code', () => {
  const url = 'https://example.org/terms';
  const shell = '<title>服务协议</title><main></main>';
  const page = extractPage(shell + '<script type="module" src="/app.js"></script>', url);
  assert.deepEqual(assessBody(page), { state: 'needs-render', reason: 'EMPTY_CONTENT_ROOT', hasProse: false });
  assert.equal(extractPage(shell + '<script type="application/json">{"version":1}</script>', url)
    .contentSignals?.hasExecutableScripts, false);
});

test('rendering must produce prose and does not impose a minimum clause length', () => {
  const url = 'https://example.org/terms';
  const title = '<title>示例音乐</title>';
  assert.deepEqual(assessBody(extractPage(title + '<p>示例音乐</p>', url, true), true),
    { state: 'unavailable', reason: 'TITLE_PLACEHOLDER', hasProse: false });
  assert.equal(assessBody(extractPage(title + '<main>用户可撤回授权。</main>', url, true), true).state, 'readable');
});

test('a loading screen and a regional policy index do not become policy paragraphs', async () => {
  const url = 'https://example.org/privacy';
  const loading = extractPage('<main><p>放松一下吧~</p><p>正在努力为你加载...</p><p>请稍后...</p></main>', url);
  assert.equal(hasBody(loading), false);
  const editions = ['us-en','ca-fr','cn-zh'].map(locale =>
    '<a href="/' + locale + '/privacy/statement">' + locale + '</a>').join(' ');
  const html = '<title>Privacy Statement</title><main><h2>Choose a language</h2>' +
    '<p>The links below provide translations of our statement.</p>' + editions + '</main>';
  const read = createPageReader(async () => ({url,contentType:'text/html',body:Buffer.from(html)}));
  await assert.rejects(read(url,new AbortController().signal,()=>false,true), {code:'POLICY_INDEX'});
});

test('a presentation query can be removed only for the same published page identifier', async () => {
  const url = 'https://example.org/notice';
  const id = 'ddf2946e-d4fa-4f67-88fb-212a56227b75';
  const clean = 'https://docs.example/Privacy-' + id.replaceAll('-', '');
  const meta = (pageId: string) => '<script>app.push("requiredRedirectMetadata",' +
    JSON.stringify({requiresRedirect: false, pageId}) + ')</script>';
  for (const [query, otherId, target] of [
    ['?pvs=4', id, clean],
    ['?pvs=4', 'fff2946e-d4fa-4f67-88fb-212a56227b75', clean + '?pvs=4'],
    ['?revision=4', id, clean + '?revision=4'],
  ]) {
    const read = createPageReader(async address => ({url: address === url ? clean + query : address,
      contentType: 'text/html', body: Buffer.from(meta(address === url ? id : otherId))}));
    await assert.rejects(read(url, new AbortController().signal, () => false, true),
      {code: 'TEXT_UNAVAILABLE', browserSource: url, browserTarget: target});
  }
});

test('same-origin document routes keep the hash that selects the policy', async () => {
  const url = 'https://example.org/legacy';
  const target = 'https://example.org/doc/#/privacy';
  const read = createPageReader(async () => ({url, contentType:'text/html',
    body:Buffer.from('<script>location.replace("/doc/#/privacy")</script>')}));
  await assert.rejects(read(url,new AbortController().signal,()=>false,true),
    {code:'TEXT_UNAVAILABLE', browserSource:url, browserTarget:target});
});

test('templates with unresolved company placeholders wait for their published text', () => {
  const html = '<title>隐私协议</title><p>本协议由<span class="publisher">xx</span>提供。</p>' +
    '<script>$(".publisher").text(name)</script>';
  assert.equal(hasBody(extractPage(html,'https://example.org/policy')),false);
  assert.equal(hasBody(extractPage(html.replace('>xx<','>Example Ltd<'),'https://example.org/policy',true)),true);
});

test('initially hidden clauses selected by a viewer require rendered visibility', () => {
  const url = 'https://example.org/privacy';
  const html = '<title>Privacy Policy</title><p>Our privacy policy.</p><div class="details" style="display:none"><p>' +
    'We disclose payment data to a payment processor. '.repeat(4) + '</p></div>' +
    '<script>for(const el of document.getElementsByClassName("details")) el.style.display="block";</script>';
  assert.equal(hasBody(extractPage(html,url)),false);
  assert.match(extractPage(html.replace('display:none','display:block'),url,true).paragraphs.map(p=>p.text).join(' '),/payment processor/);
});

test('a dated legacy document can unconditionally forward to its current version inside a try block', () => {
  const url = 'https://example.org/legacy';
  const assignment = 'location.href="/current";';
  const extract = (script: string) => extractPage('<p>Old policy text.</p><script>' + script + '</script>', url);
  assert.equal(extract('try{' + assignment + '}catch(err){console.log(err)}').replacement, 'https://example.org/current');
  assert.equal(extract('try{if(showArchive){' + assignment + '}}catch(err){console.log(err)}').replacement, undefined);
});

test('a policy index reads both named documents and rejects an unrelated frame', async () => {
  const url = 'https://example.org/privacy';
  const documents = ['Privacy Policy', 'Children’s Privacy Policy'];
  const frames = documents.map((_, i) => 'https://policies.example/' + i);
  const index = '<main>' + documents.map((title, i) => '<a href="#p' + i + '">' + title + '</a>').join('') +
    frames.map(src => '<iframe src="' + src + '"></iframe>').join('') + '</main>';
  const read = (titles: string[]) => createPageReader(async address => ({
    url: address, contentType: 'text/html',
    body: Buffer.from(address === url ? index : '<title>' + titles[frames.indexOf(address)] +
      '</title><p>Clause for document ' + frames.indexOf(address) + '.</p>')
  }))(url, new AbortController().signal);
  const result = await read(documents);
  assert.deepEqual(result.paragraphs.map(p => [p.section, p.text]), documents.map((t, i) => [t, 'Clause for document ' + i + '.']));
  await assert.rejects(read([documents[0], 'Unrelated']), {code: 'TEXT_UNAVAILABLE'});
});

test('a homepage notice uses its linked dialog and published inline contact text', () => {
  const html = '<title>Directory</title><p>Homepage news.</p><a href="#">Privacy Notice</a>' +
    '<div class="modal"><div><h1>Privacy Notice</h1></div><div class="modal-body">' +
    '<p>Contact <span id="address"></span>.</p><script>document.getElementById("address").innerText = "privacy@example.org"</script>' +
    '</div></div><div class="modal"><div><h1>Other terms</h1></div><div class="modal-body"><p>Unrelated.</p></div></div>';
  const doc = extractPage(html, 'https://example.org/');
  assert.equal(doc.title, 'Privacy Notice');
  assert.deepEqual(doc.paragraphs.map(p => p.text), ['Contact privacy@example.org.']);
  const conditional = html.replace('document.getElementById', 'if(false)document.getElementById');
  assert.deepEqual(extractPage(conditional, 'https://example.org/').paragraphs.map(p => p.text), ['Contact .']);
});

test('a legacy notice redirecting to a promotional homepage cannot supply legal clauses', async () => {
  const source = 'https://example.org/enterprise/legal/privacy.html';
  const landing = 'https://example.org/?campaign=legacy';
  const html = '<title>Security and Privacy Protection</title><main><h1>Shop now</h1>' +
    '<p>Get protection for all your devices.</p><a href="/store">Products</a>' +
    '<a href="/consumer/notice">Privacy Notice</a></main>';
  const read = createPageReader(async () => ({url: landing, contentType: 'text/html', body: Buffer.from(html)}));
  await assert.rejects(read(source, new AbortController().signal), {code: 'POLICY_REDIRECTED'});
});

test('a dated policy cover remains available alongside the selected article', () => {
  const cover = '<section><h1>Privacy Policy</h1><p>Last Updated: December 4, 2026</p></section>';
  const html = '<title>Privacy Policy</title>' + cover +
    '<article><h2>Collection</h2><p>We collect usage data.</p></article>';
  assert.deepEqual(extractPage(html, 'https://example.org/privacy').paragraphs.map(p => p.text),
    ['Last Updated: December 4, 2026', 'We collect usage data.']);
  const hidden = html.replace('<section>', '<section hidden>');
  assert.deepEqual(extractPage(hidden, 'https://example.org/privacy').paragraphs.map(p => p.text),
    ['We collect usage data.']);
});

test('a privacy center suggests only an enabled policy in its declared locale', async () => {
  const url = 'https://example.org/privacy';
  const origin = 'https://privacy.example.org';
  const html = '<title>Privacy Center</title><script>/* __pcInlineHeadMetadataCore "/static/"+location.host privacyCenter.json */</script>';
  for (const enabled of [true, false]) {
    const read = createPageReader(async (address, _signal, _limit, expectedOrigin) => {
      if (address === url) return {url: origin + '/', contentType: 'text/html', body: Buffer.from(html)};
      assert.equal(expectedOrigin, origin);
      assert.equal(address, origin + '/static/privacy.example.org/privacyCenter.json');
      const settings = {url: origin, isDisabled: false, showPolicies: enabled, pages: [{type:'POLICIES'}],
        defaultLocale: 'en', locales: ['en']};
      return {url: address, contentType: 'application/json', body: Buffer.from(JSON.stringify(settings))};
    });
    await assert.rejects(read(url, new AbortController().signal, () => false, true),
      {code: 'TEXT_UNAVAILABLE', browserSource: url, browserTarget: origin + (enabled ? '/policies/en/' : '/')});
  }
});

test('streamed navigation requires a complete explicit HTTPS document move', () => {
  const source = 'https://help.example/legacy';
  const target = 'https://legal.example/privacy';
  const extract = (required: boolean, address: string, prefix = '') =>
    extractPage('<script>' + prefix + 'stream.push("requiredRedirectMetadata",' +
      JSON.stringify({requiresRedirect: required, redirectUrl: address}) + ')</script>', source);
  assert.equal(extract(true, target).publishedDestination, target);
  assert.equal(extract(false, target).publishedDestination, undefined);
  assert.equal(extract(true, target.replace('https:', 'http:')).publishedDestination, undefined);
  assert.equal(extract(true, target, 'if(false)').publishedDestination, undefined);
});

test('a homepage served at a privacy path can identify its same-origin HTML notice', async () => {
  const url = 'https://example.org/privacy';
  const notice = 'We explain how we collect and use personal information. '.repeat(8);
  const read = createPageReader(async address => ({
    url: address, contentType: 'text/html',
    body: Buffer.from(address === url
      ? '<title>Recorder</title><main><p>Record your day.</p></main><a href="/privacy.html">Privacy</a>'
      : '<title>Privacy Policy — Recorder</title><article><p>' + notice + '</p></article>'),
  }));
  const doc = await read(url, new AbortController().signal);
  assert.equal(doc.url, url + '.html');
  assert.equal(doc.paragraphs[0].text, notice.trim());
});

test('a disclosure keeps its visible label when the panel points back to its control', () => {
  const page = extractPage('<article><button id="toggle" aria-expanded="false" aria-controls="legal">Legal basis</button>' +
    '<div role="region" id="legal" aria-labelledby="toggle"><p>Consent is optional.</p></div>' +
    '<button id="unrelated" aria-expanded="false" aria-controls="legal">Other control</button></article>', 'https://example.org/privacy');
  assert.deepEqual(page.paragraphs.map(p => p.text), ['Legal basis', 'Consent is optional.']);
});

test('a published client-side rewrite of text nodes requests a rendered snapshot', () => {
  const html = '<title>Privacy policy</title><article><p>Original name</p></article><script>' +
    'const it=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let n;' +
    'while(n=it.nextNode()) n.nodeValue=n.nodeValue.replace("Original","Current");</script>';
  assert.equal(extractPage(html, 'https://example.org/privacy').rewritesVisibleText, true);
  assert.equal(extractPage(html, 'https://example.org/privacy', true).hasDeferredText, undefined);
});

test('a short authored privacy notice excludes surrounding blog navigation', () => {
  const doc = extractPage('<title>Example App 隐私说明</title><main><p>Latest posts</p><div class="post-body">' +
    '<h2>本 App 完全离线运行，不会收集任何用户数据。</h2><p>发布人</p></div><p>Comments</p></main>', 'https://example.org/post');
  assert.deepEqual(doc.paragraphs.map(p => [p.section, p.text]), [['本 App 完全离线运行，不会收集任何用户数据。', '发布人']]);
});

test('a hidden locale handoff only proposes the unchanged path for browser verification', () => {
  const url = 'https://www.example.org/help/article?a=1';
  const form = '<body onload="document.forms[0].submit()"><form method="post" action="https://zh.example.org/handoff">' +
    '<input type="hidden" name="payload" value="private"></form></body>';
  const result = extractPage(form, url);
  assert.equal(result.publishedDestination, 'https://zh.example.org/help/article?a=1');
  assert.deepEqual(result.paragraphs, []);
  assert.equal(extractPage(form.replace('type="hidden"', 'type="text"'), url).publishedDestination, undefined);
});

test('peer article sections belong to the same policy up to the next document', () => {
  const html = '<title>Privacy policy</title><section><article><h1>Privacy policy</h1><p>Introduction.</p></article></section>' +
    '<section><article><h2>Sharing</h2><p>Sharing is optional.</p></article></section>' +
    '<section><article><h1>News</h1><p>Other document.</p></article></section>';
  assert.deepEqual(extractPage(html, 'https://example.org/privacy').paragraphs.map(p => p.text),
    ['Introduction.', 'Sharing is optional.']);
});

test('extracts text from validated PDF bytes and preserves the page number', async () => {
  const url = 'https://example.org/agreement.pdf';
  const stream = 'BT /F1 12 Tf 72 720 Td (Terms of service) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  objects.forEach((obj, i) => {
    offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n ');
    pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n';
  });
  pdf += 'xref\n0 6\n' + offsets.join('\n') + '\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF';
  const read = createPageReader(async () => ({ url, body: Buffer.from(pdf), contentType: 'application/pdf' }));
  const doc = await read(url, AbortSignal.timeout(15000));
  assert.deepEqual(doc.paragraphs, [{ id: 'p1', section: '第 1 页', text: 'Terms of service' }]);
});

test('an empty policy mount cannot borrow prose from navigation or a footer', () => {
  const url = 'https://example.org/term.html';
  const shell = '<title>会员协议</title><div>热门节目</div><div id="app"><div id="clauses"></div>' +
    '<div>Copyright © 2026 | 联系客服</div></div><script>document.getElementById("clauses").innerHTML = agreement;</script>';
  assert.equal(hasBody(extractPage(shell, url)), false);
  const published = shell.replace('id="clauses"></div>', 'id="clauses"><p>服务到期后停止续费。</p></div>');
  assert.deepEqual(extractPage(published, url, true).paragraphs.map(p => p.text), ['服务到期后停止续费。']);
});

test('a hidden navigation label does not defer already published policy clauses', () => {
  const url = 'https://example.org/privacy';
  const html = '<nav><p class="visually-hidden">Select language</p></nav>' +
    '<h1>Privacy statement</h1><ul><li>Account data stays on your device.</li></ul>';
  const doc = extractPage(html, url);
  assert.ok(hasBody(doc));
  assert.ok(!doc.paragraphs.some(p => p.text.includes('Select language')));
  assert.equal(extractPage('<p class="visually-hidden">A different policy clause.</p>', url).awaitingPublishedProse, true);
});

test('a policy index with a copyright footer needs prose before it is readable', () => {
  const url = 'https://example.org/legal';
  const menu = '<p>Sign In</p><ul><li><a href="/privacy">Privacy policy</a></li>' +
    '<li><a href="/terms">Terms of service</a></li></ul><footer><p>© Example</p></footer>';
  assert.equal(hasBody(extractPage(menu, url)), false);
  assert.equal(hasBody(extractPage('<p>We store your account data locally.</p>' + menu, url)), true);
});

test('a policy heading fragment on a product page ends at its next peer heading', () => {
  const doc = extractPage('<title>Product</title><main><p>Offers</p><h2 id="privacy">Privacy Policy</h2>' +
    '<p>Account data stays on your device.</p><h2>Downloads</h2><p>Buy now</p></main>',
    'https://example.org/product#privacy');
  assert.deepEqual(doc.paragraphs.map(p => p.text), ['Account data stays on your device.']);
});

test('a title-only landmark keeps the surrounding policy sections without the site footer', () => {
  const clause = 'We process your information only to provide this service. '.repeat(10);
  const doc = extractPage('<title>Privacy Policy</title><div><section><div role="main">Privacy</div></section>' +
    '<section><p>' + clause + '</p></section><section>Contact us</section></div><footer>Other products</footer>',
    'https://example.org/privacy');
  assert.ok(doc.paragraphs.some(p => p.text === clause.trim()));
  assert.ok(!doc.paragraphs.some(p => p.text.includes('Other products')));
});

test('inline contact text written during rendering requests a visible snapshot', () => {
  const url = 'https://example.org/privacy';
  assert.ok(extractPage('<p>Privacy contact: <script>document.write(contact)</script></p>', url).hasDeferredText);
  const snapshot = extractPage('<p>Privacy contact: privacy@example.org</p>', url, true);
  assert.equal(snapshot.hasDeferredText, undefined);
  assert.equal(snapshot.paragraphs[0]?.text, 'Privacy contact: privacy@example.org');
});

test('a version picker by itself cannot satisfy a policy read', () => {
  const doc = extractPage('<title>用户协议</title><p>选择版本：</p>', 'https://example.org/policy');
  assert.equal(hasBody(doc), false);
  assert.equal(hasBody({ ...doc, paragraphs: [...doc.paragraphs, { id: 'p2', section: null, text: '本协议适用于会员。' }] }), true);
});

test('only a same-origin empty response hands its original URL to an available browser', async () => {
  const url = 'https://example.org/terms';
  for (const final of [url, 'https://other.example/terms']) {
    const read = createPageReader(async () => ({ url: final, body: Buffer.alloc(0), contentType: 'application/json' }));
    await assert.rejects(read(url, new AbortController().signal, () => false, true),
      { code: 'TEXT_UNAVAILABLE', browserSource: final === url ? url : undefined });
  }
});

test('a legacy HTTP link uses the landing page verified by the HTTPS retry', async () => {
  const original = 'http://example.org/terms';
  const secure = 'https://example.org/terms';
  const verified = 'https://policy.example/terms';
  const attempts: string[] = [];
  const read = createPageReader(async address => {
    attempts.push(address);
    return { url: address === secure ? verified : 'https://stale.example/terms',
      body: Buffer.from('<main></main>'), contentType: 'text/html' };
  });
  await assert.rejects(read(original, new AbortController().signal, () => false, true),
    { code: 'TEXT_UNAVAILABLE', browserSource: original, browserTarget: verified });
  assert.deepEqual(attempts, [original, secure]);
});

test('a blocked HTTPS retry cannot authorize capture of a legacy HTTP link', async () => {
  const original = 'http://example.org/terms';
  const read = createPageReader(async address => {
    if (address !== original) throw new ReadError('BLOCKED_URL');
    return { url: original, body: Buffer.alloc(0), contentType: 'text/html' };
  });
  await assert.rejects(read(original, new AbortController().signal, () => false, true),
    { code: 'BLOCKED_URL', browserSource: undefined, browserTarget: undefined });
});

test('the byte order mark identifies UTF-16 pages without a declared charset', async () => {
  for (const bigEndian of [false, true]) {
    const body = Buffer.from('\ufeff<p>完整条款。</p>', 'utf16le');
    if (bigEndian) body.swap16();
    const reader = createPageReader(async url => ({ url, body, contentType: 'text/html' }));
    const doc = await reader('https://example.org/legal', new AbortController().signal);
    assert.equal(doc.paragraphs[0].text, '完整条款。');
  }
});

test('openable sections retain their clauses and unrelated hidden panels are excluded', () => {
  const html = '<main><button aria-controls="terms" aria-expanded="false">协议</button>' +
    '<div aria-hidden="true" id="terms"><p>允许展开的条款</p></div><div style="display: none;">其他协议</div></main>';
  assert.deepEqual(extractPage(html, 'https://example.org/').paragraphs.map(p => p.text), ['允许展开的条款']);
});

test('document mount wins over chrome before loading and over a nested article after loading', () => {
  const page = (body: string) => extractPage('<div class="agreement-content">' + body +
    '</div><footer>版权信息</footer>', 'https://example.org/');
  assert.equal(hasBody(page('')), false);
  assert.equal(hasBody(page('<p>页面加载中</p>')), false);
  assert.equal(hasBody(page('<p>页面加载中</p><p>我们将在用户同意后收集个人信息。</p>')), true);
  assert.deepEqual(page('<p>正文</p><article>内嵌段落</article><h4>版本生效日期：2026年</h4>').paragraphs.map(p => p.text),
    ['正文', '内嵌段落', '版本生效日期：2026年']);
  assert.equal(hasBody(page('<p>很抱歉！您浏览的页面不存在，可能已被删除或转移。</p><p>返回首页</p>')), false);
});

test('Douyin empty response uses only the verified published copy and rejects changed text', async () => {
  const original = 'https://www.douyin.com/draft/douyin_agreement/douyin_agreement_user.html';
  const copy = 'https://sf3-cdn-tos.douyinstatic.com/obj/ies-hotsoon-draft/douyin_agreement/douyin_agreement_user.html';
  const seen: string[] = [];
  const read = createPageReader(async address => {
    seen.push(address);
    return address === original ? { url: original, contentType: 'application/json', body: Buffer.alloc(0) } :
      { url: copy, contentType: 'text/html', body: Buffer.from('<title>“抖音”用户服务协议</title><p>版本已变化</p>') };
  });
  await assert.rejects(read(original, new AbortController().signal), { code: 'TEXT_UNAVAILABLE' });
  assert.deepEqual(seen, [original, copy]);
});

test('Ctrip published panels retain separate section labels and tab links select one document', () => {
  const link = 'https://pages.ctrip.com/Public/serve%20guideline.htm';
  const names = ['服务协议', '隐私政策', '免责说明'];
  const html = '<main><nav><ul>' + names.map(name => '<li>' + name + '</li>').join('') + '</ul></nav><div>' +
    names.map(name => '<div><p>' + name + '</p><p>' + name + '原句</p></div>').join('') + '</div></main>';
  const all = extractPage(html, link);
  assert.deepEqual(all.paragraphs.map(p => [p.section, p.text]), names.map(name => [name, name + '原句']));
  for (const [i, name] of names.entries()) {
    const tab = extractPage(html, link + '?' + (i + 1));
    assert.deepEqual(tab.paragraphs, [{ id: 'p1', section: name, text: name + '原句' }]);
  }
});

test('unregistered site with two unstyled panels retains all documents and adjacent prose', () => {
  const html = '<main><p>Introduction</p><div><ul><li>Privacy</li><li>Terms</li></ul><div>' +
    '<section><p>Example Privacy</p><p>First document</p></section>' +
    '<section><p>Example Terms</p><p>Second document</p></section></div></div><p>Afterword</p></main>';
  const page = extractPage(html, 'https://publisher.example/legal?2');
  assert.deepEqual(page.paragraphs.map(p => [p.section, p.text]), [
    [null, 'Introduction'], ['Example Privacy', 'First document'], ['Example Terms', 'Second document'], [null, 'Afterword'],
  ]);
  const mismatch = extractPage(html.replace('<li>Privacy', '<li>Contact'), 'https://publisher.example/legal');
  assert.ok(mismatch.paragraphs.some(p => p.text === 'Contact'));
});

test('empty viewer follows one explicit same-origin HTML alternate, never an ambiguous or translated one', async () => {
  const source = 'https://publisher.example/legal';
  const alternate = '<link rel="alternate" type="text/html" href="/readable">';
  const read = createPageReader(async address => ({ url: address, contentType: 'text/html',
    body: Buffer.from(address === source ? alternate : '<p>Actual agreement</p>') }));
  const page = await read(source, new AbortController().signal, () => false);
  assert.equal(page.url, 'https://publisher.example/readable');
  assert.equal(page.paragraphs[0].text, 'Actual agreement');
  for (const html of [alternate + alternate, alternate.replace('href=', 'hreflang="en" href='),
    alternate.replace('/readable', 'https://other.example/readable')]) {
    assert.equal(extractPage(html, source).htmlAlternate, undefined);
  }
});

const url = 'https://policy.example/view';
const target = 'https://policy.example/current';

for (const [name, html] of [
  ['single same-origin frame', '<iframe src="/current"></iframe>'],
  ['published replacement takes precedence over stale prose', '<script>location.replace("/current");</script><p>Old</p>'],
  ['immediate head refresh opens the published same-origin document', '<head><meta http-equiv="Refresh" content="0; URL=/current"></head>'],
]) {
  test(name, async () => {
    const seen: string[] = [];
    const read = createPageReader(async (address, _signal, budget, origin) => {
      seen.push(address);
      if (address === target) {
        assert.ok(budget > 0);
        assert.equal(origin, new URL(url).origin);
      }
      return { url: address, contentType: 'text/html', body: Buffer.from(address === url ? html : '<p>Current</p>') };
    });
    const page = await read(url, new AbortController().signal, () => false);
    assert.deepEqual(seen, [url, target]);
    assert.equal(page.url, target);
    assert.deepEqual(page.paragraphs.map(p => p.text), ['Current']);
  });
}

test('only unconditional same-origin document links qualify', () => {
  const moved = extractPage('<script type="text/javascript">window.location.href="https://other.example/policy";</script><p>Stale policy</p>', url);
  assert.equal(moved.movedOffOrigin, true);
  assert.deepEqual(moved.paragraphs, []);
  for (const content of ['3; url=/current', '0; url=https://other.example/path', '0; url=#/terms']) {
    assert.equal(extractPage('<head><meta http-equiv="refresh" content="' + content + '"></head>', url).replacement, undefined);
  }
  for (const html of ['<script>if (mobile) location.replace("/current")</script>',
    '<script type="text/plain">location.replace("/current")</script>', '<iframe src="https://other.example"></iframe>',
    '<iframe src="/a"></iframe><iframe src="/b"></iframe>']) {
    const page = extractPage(html, url);
    assert.equal(page.documentFrame, undefined);
    assert.equal(page.replacement, undefined);
  }
});

test('the printed label of an action within a clause remains readable', () => {
  const page = extractPage('<main><p>Manage your choices in the <button type="button">cookie preferences center</button>.</p>' +
    '<button type="button">Subscribe</button></main>', url);
  assert.equal(page.paragraphs[0].text, 'Manage your choices in the cookie preferences center.');
  assert.equal(page.paragraphs.length, 1);
});

test('a shell with serialized policy paragraphs cannot return shop links as clauses', async () => {
  const html = String.raw`<title>Terms of Use</title><div>SHOP NOW</div><script>data="\u003cp class=x>one\u003cp class=x>two"</script>`;
  const read = createPageReader(async () => ({ url, contentType: 'text/html', body: Buffer.from(html) }));
  await assert.rejects(read(url, new AbortController().signal, () => false), /TEXT_UNAVAILABLE/);
});

test('a disclosure consisting of a summary and its sibling region keeps the published clauses', () => {
  const pair = '<div><details><summary>Account deletion</summary></details>' +
    '<div role="region" aria-hidden="true" inert><p>Requests are answered in 30 days.</p></div></div>';
  const other = '<div role="region" aria-hidden="true">Unrelated tooltip</div>';
  const page = extractPage('<main>' + pair + other + '</main>', url);
  assert.ok(page.paragraphs.some(p => p.text === 'Requests are answered in 30 days.'));
  assert.ok(page.paragraphs.every(p => !p.text.includes('Unrelated tooltip')));
});

test('a labelled accordion includes its explicitly controlled CSS-hidden clauses', () => {
  const html = '<main><h2><button aria-expanded="false" aria-controls="rights">Your rights</button></h2>' +
    '<section id="rights" role="region" style="display:none"><p>Request a copy.</p></section>' +
    '<div style="display:none">Unused copy.</div></main>';
  assert.deepEqual(extractPage(html, url).paragraphs.map(p => [p.section, p.text]), [['Your rights', 'Request a copy.']]);
  const wrapped = html.replace('<section id="rights"', '<div style="display:none"><section id="rights"')
    .replace('</section>', '</section></div>');
  assert.deepEqual(extractPage(wrapped, url).paragraphs.map(p => p.text), ['Request a copy.']);
});

test('legacy agreement container excludes site chrome without dropping sibling articles', () => {
  const body = 'A published agreement sentence. '.repeat(10).trim();
  const container = '<div class="bd agreement"><p>' + body + '</p></div>';
  assert.deepEqual(extractPage('<p>Menu</p>' + container + '<p>Copyright</p>', url).paragraphs.map(p => p.text), [body]);
  assert.equal(extractPage(container + container, url).paragraphs.length, 2);
});

test('extra DNS hosts require exact operator opt-in and exclusively synthetic answers', () => {
  const synthetic = [{ address: '198.18.0.2' }];
  assert.equal(needsPolicyDns('policy.example', synthetic, ' policy.example '), true);
  assert.equal(needsPolicyDns('other.policy.example', synthetic, 'policy.example'), false);
  assert.equal(needsPolicyDns('policy.example', [...synthetic, { address: '10.0.0.1' }], 'policy.example'), false);
});

test('landmarks and unique document content exclude surrounding navigation', () => {
  const text = 'This published policy explains how we process account information. '.repeat(10).trim();
  for (const attr of ['role="main"', 'class="entry-content"', 'id="main-content"']) {
    const html = '<div>Account support</div><div ' + attr + '><p>' + text + '</p></div><div>Download app</div>';
    assert.deepEqual(extractPage(html, url).paragraphs.map(p => p.text), [text]);
  }
});

test('only marked visible placeholders request rendering, and a skipped render preserves the clauses', async () => {
  const html = '<main><p>Contact <span data-cfemail="00">[email protected]</span>.</p></main>';
  assert.equal(extractPage(html, url).hasDeferredText, true);
  assert.equal(extractPage('<main><p>Contact our support team.</p></main>', url).hasDeferredText, undefined);
  const read = createPageReader(async () => ({ url, contentType: 'text/html', body: Buffer.from(html) }));
  const result = await read(url, new AbortController().signal, () => false);
  assert.equal(result.paragraphs[0].text, 'Contact [email protected].');
});

test('successive policy headings survive when only their child has a paragraph', () => {
  const page = extractPage('<main><h2>Rights</h2><h3>Deletion</h3><p>Request deletion.</p></main>', url);
  assert.deepEqual(page.paragraphs.map(p => [p.section, p.text]), [[null, 'Rights'], ['Deletion', 'Request deletion.']]);
  assert.equal(extractPage('<h1>Loading</h1><h2>Please wait</h2>', url).paragraphs.length, 0);
});

test('a rich-text viewer waits for visible prose and preserves siblings in a semantic article', () => {
  const shell = '<div data-module="wysiwyg"><script type="application/json">{"title":"Draft"}</script></div>';
  const rendered = '<div data-module="wysiwyg"><p>Published clause</p></div>';
  assert.equal(extractPage('<header>Menu</header>' + shell, url).paragraphs.length, 0);
  assert.deepEqual(extractPage(rendered + '<footer>Menu</footer>', url).paragraphs.map(p => p.text), ['Published clause']);
  const article = '<article>' + rendered + '<p>Another clause</p></article>';
  assert.equal(extractPage(article, url).paragraphs.length, 2);
});

test('numbered clauses styled as headings remain individually citable under their chapter', () => {
  const page = extractPage('<h1>9. 其他条款</h1><h2>9.1 第一项。</h2><h2>9.2 第二项。</h2>', url);
  assert.deepEqual(page.paragraphs.map(p => [p.section, p.text]), [
    ['9. 其他条款', '9.1 第一项。'], ['9. 其他条款', '9.2 第二项。'],
  ]);
});

function flightScript(data: string) {
  return '<script>self.__next_f.push(' + JSON.stringify([1, data]).replaceAll('<', '\\u003c') + ')</script>';
}

test('an empty widget beside a published dated policy does not hide the clauses', async () => {
  const clauses = Array.from({length: 5}, (_,i) => '<p>' + i + ' 本政策规定的个人信息处理方式。'.repeat(8) + '</p>');
  const html = '<title>隐私政策</title><div id="App"></div><main><h1>隐私政策</h1><p>生效日期：2026年10月19日</p>' + clauses.join('') + '</main>';
  const read = createPageReader(async () => ({url, contentType: 'text/html', body: Buffer.from(html)}));
  const doc = await read(url, new AbortController().signal, () => false);
  assert.equal(doc.paragraphs.length, 6);
});

test('only ordered data matching the visible disclosure headings fills empty panels', () => {
  const labels = ['Access', 'Deletion'];
  const html = '<title>Privacy</title><main>' + labels.map(label =>
    '<div><h2><button id="' + label + '" aria-expanded="false">' + label +
    '</button></h2><div role="region" hidden></div></div>').join('') + '</main>';
  const sections = labels.map(label => ({ title: label, sectionAnchorId: label,
    body: { root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: label + ' clause.' }] }] } } }));
  const script = (value: unknown) => flightScript('a:' + JSON.stringify(['$', '$L1', null, { sections: value }]) + '\n');
  assert.deepEqual(extractPage(html + script(sections), url).paragraphs.map(p => p.text), ['Access clause.', 'Deletion clause.']);
  assert.ok(!extractPage(html + script(sections.reverse()), url).paragraphs.some(p => p.text.includes('clause.')));
});

test('canonical ordered CMS text resolves length-prefixed Unicode without executing hydration', () => {
  const first = '<p>第一条款</p><p>第二条款</p>';
  const model = { canonicalUrl: url, title: 'Terms', ':items': { content: {
    ':itemsOrder': ['first', 'last'], ':items': { last: { text: '<p>Last clause.</p>' }, first: { text: '$a' } } } } };
  const data = 'a:T' + Buffer.byteLength(first).toString(16) + ',' + first + 'b:' + JSON.stringify(model) + '\n';
  const html = '<title>Terms</title><main>Menu</main>' + flightScript(data);
  assert.deepEqual(extractPage(html, url).paragraphs.map(p => p.text), ['第一条款', '第二条款', 'Last clause.']);
  assert.ok(!extractPage(html, url + '?other').paragraphs.some(p => p.text.includes('Last clause')));
});
