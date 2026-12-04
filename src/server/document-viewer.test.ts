import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageReader } from './page-reader.ts';
import { extractPage } from './extract.ts';
import { needsPolicyDns } from './public-web.ts';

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
  for (const html of ['<script>if (mobile) location.replace("/current")</script>',
    '<script type="text/plain">location.replace("/current")</script>', '<iframe src="https://other.example"></iframe>',
    '<iframe src="/a"></iframe><iframe src="/b"></iframe>']) {
    const page = extractPage(html, url);
    assert.equal(page.documentFrame, undefined);
    assert.equal(page.replacement, undefined);
  }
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

test('numbered clauses styled as headings remain individually citable under their chapter', () => {
  const page = extractPage('<h1>9. 其他条款</h1><h2>9.1 第一项。</h2><h2>9.2 第二项。</h2>', url);
  assert.deepEqual(page.paragraphs.map(p => [p.section, p.text]), [
    ['9. 其他条款', '9.1 第一项。'], ['9. 其他条款', '9.2 第二项。'],
  ]);
});
