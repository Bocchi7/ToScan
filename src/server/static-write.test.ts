import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPage } from './extract.ts';
import { hasBody } from './document-body.ts';
import { createPageReader } from './page-reader.ts';

const url = 'https://publisher.example.test/terms';
const mount = '<article id="terms"></article>';
const shell = (code: string, root = mount) => '<title>Terms</title>' + root + '<script>' + code + '</script>';
const target = 'document.querySelector("#terms")';
const text = 'Members can cancel their subscription without additional fees.';
const write = target + '.textContent = "' + text + '"';
const signal = new AbortController().signal;

test('literal write grammar stays anchored for every supported selector, operation and delimiter', () => {
  const markup = '<p>服务终止后可以导出记录。</p>';
  for (const lookup of [target, "document.getElementById('terms')"]) {
    for (const sink of ['innerHTML', 'textContent', 'replaceChildren']) {
      for (const quote of ['"', "'", '\x60']) {
        const literal = quote + markup + quote;
        const operation = lookup + '.' + sink + (sink === 'replaceChildren' ? '(' + literal + ')' : '=' + literal);
        for (const wrapper of ['@', '@;', 'setTimeout(() => @,100);',
          'setTimeout(function () {@;}, 500)', 'setTimeout(() => {@},0)']) {
          const code = wrapper.replace('@', operation);
          assert.deepEqual(extractPage(shell(code), url).paragraphs.map(p => p.text),
            [sink === 'innerHTML' ? '服务终止后可以导出记录。' : markup], code);
        }
        for (const wrapper of ['if(x)@', 'x && @', 'let x = @', '/*@*/', 'setTimeout(() => @;,100)',
          'setInterval(()=>@,0)', 'setTimeout(()\n=>@,100)', 'setTimeout(()=>@,501)', 'setTimeout(()=>@,0xF)',
          'setTimeout(()=>@,-1)', 'setTimeout(()=>@,delay)', 'setTimeout(()=>{@;foo()},0)', '@;window.stop()',
          'new Promise(()=>@)', '@;@']) {
          const code = wrapper.replaceAll('@', operation);
          assert.deepEqual(extractPage(shell(code), url).paragraphs, [], code);
        }
        assert.deepEqual(extractPage(shell(operation.replace('terms', 'other')), url).paragraphs, []);
      }
    }
  }
  for (const val of ['\x60$' + '{user}\x60', '"X\\nY"', '"unbalanced', '""', '"   "', 'other',
    '"' + 'a'.repeat(500_001) + '"']) {
    assert.deepEqual(extractPage(shell(target + '.replaceChildren(' + val + ')'), url).paragraphs, []);
  }
});

test('one literal assignment replaces an empty or loading root without rendering', async () => {
  for (const code of [
    write, write + ';', write.replace('querySelector("#terms")', 'getElementById("terms")'),
    target + ".replaceChildren('" + text + "')",
    target + '.replaceChildren(\x60' + text + '\x60);',
    'setTimeout(() => ' + write + ', 0);',
    'setTimeout(() => {' + write + ';}, 500)',
    'setTimeout(function () { ' + write + ' }, 120);',
  ]) {
    for (const placeholder of ['', 'Loading…', '正在加载中...', '加载中']) {
      const html = shell(code, mount.replace('></', '>' + placeholder + '</'));
      const read = createPageReader(async url => ({ url, body: Buffer.from(html), contentType: 'text/html' }));
      const doc = await read(url, signal, () => assert.fail('unexpected browser render'));
      assert.deepEqual(doc.paragraphs, [{ id: 'p1', section: null, text }], code);
      assert.equal(extractPage(html, url, true).paragraphs.some(p => p.text === text), false);
    }
  }
});

test('only innerHTML parses markup and character references', () => {
  const value = '<p>Members &amp; guests.</p><p>We delete on request.</p>';
  for (const sink of ['.textContent = "' + value + '"', '.replaceChildren("' + value + '")']) {
    const page = extractPage(shell(target + sink), url);
    assert.deepEqual(page.paragraphs.map(p => p.text), [value]);
    assert.deepEqual(page.links, []);
  }
  for (const lookup of [target, "document.getElementById('terms')"]) {
    const page = extractPage(shell(lookup + '.innerHTML = "' + value + '";'), url);
    assert.deepEqual(page.paragraphs.map(p => [p.id, p.text]), [
      ['p1', 'Members & guests.'], ['p2', 'We delete on request.'],
    ]);
  }
});

test('a partial match, expression or invalid callback cannot certify a published clause', () => {
  for (const code of [
    '() => ' + write, write + ' + suffix', write.replace('#terms', '.terms'),
    write.replace('querySelector', 'getElementById'), write.replace('#terms', '#terms:first-child'),
    write.replace('document', 'otherDocument'), write.replace('textContent', 'outerText'),
    target + '.replaceChildren("One", "Two")', target + '.replaceChildren(document.body)',
    'setTimeout(() => ' + write + ', 000)',
    'setTimeout(() => {if (ok) ' + write + '}, 10)', 'setTimeout(() => ' + write + ', 0); cancel()',
    'setTimeout(function(){' + write + ', 10)',
  ]) assert.equal(hasBody(extractPage(shell(code), url)), false, code.slice(0, 100));
});

test('other code, alternate editions, style or navigation uncertainty leave the shell untouched', () => {
  for (const code of [write, 'setTimeout(() => ' + write + ', 50)']) {
    const html = shell(code);
    for (const other of [
      '<script src="/app.js"></script>' + html, '<script>window.next = 1</script>' + html,
      '<style>article{display:none}</style>' + html, '<link rel="stylesheet" href="/theme.css">' + html,
      '<meta http-equiv="Content-Security-Policy" content="script-src none">' + html,
      '<meta http-equiv="refresh" content="0;url=/other">' + html,
      html.replace('<title>', '<title id="terms">'), html.replace(mount, mount + mount),
      html.replace('<article', '<article hidden'), html.replace('<article', '<article style="opacity:0"'),
      html.replace('<article', '<article onclick="act()"'), html.replace('<script>', '<script nomodule>'),
      html.replace('<script>', '<script type="application/json">'), html.replace('<script>', '<script src="x">'),
      html.replace('<script>', '<script type="module">'), html.replace('<script>', '<script language="vbscript">'),
      html.replace(mount, '<body onload="go()">' + mount), html.replace(mount, '<body hidden>' + mount),
    ]) assert.ok(!extractPage(other, url).paragraphs.some(p => p.text.includes(text)), other);
  }
});

test('immediate updates replace stale clauses, including nested markup, in document order', () => {
  const root = '<section><h2>Payments</h2><p id="first">Expired terms.</p>' +
    '<div id="terms"><p>Retired edition.</p></div><div id="last"></div></section>';
  const html = shell('document.querySelector("#last").innerText="First line.\\r\\nSecond line.\\nThird line.";' +
    write + ';document.getElementById("first").replaceChildren("No fees during the trial.");', root);
  const page = extractPage(html, url);
  assert.equal(hasBody(page), true);
  assert.deepEqual(page.paragraphs.map(p => p.text), [
    'No fees during the trial.', text, 'First line.', 'Second line.', 'Third line.',
  ]);
  for (const root of ['<article id="terms">Existing clause.</article>',
    '<article id="terms"><p>Existing clause.</p></article>']) {
    assert.deepEqual(extractPage(shell(write, root), url).paragraphs.map(p => p.text), [text]);
    assert.equal(hasBody(extractPage(shell('setTimeout(() => ' + write + ', 50)', root), url)), false);
  }
});

test('a runtime change to an existing clause must be rendered or fail without returning old text', async () => {
  const root = '<section id="terms"><p>The first month is free.</p></section>';
  for (const code of [
    'if (sessionStorage.active) ' + write,
    'fetch("/revision").then(r=>r.text()).then(s=>' + target + '.innerHTML=s)',
    'const box=' + target + '; fetch("/new").then(r=>r.text()).then(s=>box.textContent=s)',
    'let current = document.getElementById("terms"); if (member) current.replaceChildren(edition)',
    'setTimeout(function(){' + target + '.textContent=window.version}, 150)',
    target + '.replaceChildren(version)', target + '.innerText="bad\\ttext"',
    target + '.innerText="bad\\\\ntext"', write + ';' + write,
    write + ';document.getElementById("missing").textContent="x"',
  ]) {
    const html = shell(code, root);
    assert.equal(hasBody(extractPage(html, url)), false, code);
    const read = createPageReader(async url => ({url, body:Buffer.from(html), contentType:'text/html'}),
      async () => { throw Error('Browser unavailable'); });
    await assert.rejects(read(url, signal, () => true), {code:'TEXT_UNAVAILABLE'});
  }
});

test('invalid or overlapping replacements never partly update a document', () => {
  const root = '<main id="terms"><p id="inner">Previous edition.</p></main>';
  for (const suffix of ['document.getElementById("inner").textContent="Conflict.";',
    'document.getElementById("inner").innerHTML="<a href=/another>Link</a>";',
    'throw Error()']) {
    const page = extractPage(shell(write + ';' + suffix, root), url);
    assert.equal(hasBody(page), false);
    assert.ok(!page.paragraphs.some(p => p.text === text));
  }
});

test('unrelated scripts, comparisons and quoted examples do not suppress a static policy', () => {
  const root = '<main id="terms">Trading records are retained for one year.</main>';
  for (const code of [
    'console.log(' + target + '.textContent === "sample");', '// ' + write,
    '/* ' + write + ' */', 'const sample=' + JSON.stringify(write),
    'document.querySelector("#count").textContent=items.length',
    'const box=' + target + '; if(box.innerHTML === initial) other.textContent=initial',
    'let box=document.getElementById("counter"); box.innerText = views',
  ]) assert.equal(hasBody(extractPage(shell(code, root), url)), true, code);
  assert.equal(hasBody(extractPage(shell(write, root).replace('<script>', '<script type="text/plain">'), url)), true);
});

test('unsafe markup is not restored and an ambiguous page can still render', async () => {
  for (const fragment of [
    '<p hidden>Old edition.</p>', '<p style="display:none">Old edition.</p>', '<p class="hidden">Old edition.</p>',
    '<p onclick="run()">Condition.</p>', '<a href="/new">Other edition.</a>', '<iframe src="/embed"></iframe>',
  ]) {
    const html = shell(target + ".innerHTML = '" + fragment + "'");
    const page = extractPage(html, url);
    assert.equal(hasBody(page), false);
    assert.deepEqual(page.links, []);
  }
  const html = shell('if (enabled) ' + write);
  let renders = 0;
  const read = createPageReader(async url => ({ url, body: Buffer.from(html), contentType: 'text/html' }), async () => {
    renders++;
    return extractPage('<main>Current edition after rendering.</main>', url, true);
  });
  await assert.rejects(read(url, signal, () => false), { code: 'TEXT_UNAVAILABLE' });
  const current = await read(url, signal, () => true);
  assert.deepEqual(current.paragraphs.map(p => p.text), ['Current edition after rendering.']);
  assert.equal(renders, 1);
});
