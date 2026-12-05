import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageReader } from './page-reader.ts';
import { extractPage } from './extract.ts';
import { needsPolicyDns, ReadError } from './public-web.ts';
import { hasBody } from './render-page.ts';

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
