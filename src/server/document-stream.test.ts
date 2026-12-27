import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPage } from './extract.ts';
import { createPageReader } from './page-reader.ts';
import { hasBody } from './document-body.ts';

const url = 'https://policy.example.test/terms';
const clause = '撤销授权后不再收集定位信息。';
const reveal = 'window.onload = function () { document.getElementById("terms").style.display = "block"; };';
const page = (js: string) => '<title>隐私政策</title><script>' + js + '</script>' +
  '<body id="terms" style="display: none;"><h1>隐私政策</h1><p>' + clause + '</p></body>';

test('a load handler can show static body text without executing any script', () => {
  for (const js of [reveal, "window.onload=()=>{document.body.style.display='block'}",
    'if(new URLSearchParams(location.search).get("v")==="fr"){location.href="/fr"}' + reveal]) {
    assert.deepEqual(extractPage(page(js), url).paragraphs.map(p => p.text), [clause]);
    assert.equal(hasBody(extractPage(page(js), url, true)), false);
  }
});

test('version parameters, redirects, competing code and hidden body rules need a browser', () => {
  for (const variant of ['?v=fr', '#/v2', '?edition=old#terms'])
    assert.equal(hasBody(extractPage(page(reveal), url + variant)), false);
  for (const body of [
    page('if (loggedIn) ' + reveal), page('location.href="/v2";' + reveal),
    page('if (choose().v==="A"){ location.href="/new"; }' + reveal),
    page(reveal.replace('"terms"', '"other"')), page(reveal.replace('"block"', '"none"')),
    page(reveal + ' window.onload = null;'), page(reveal).replace('none;', 'none!important;'),
    '<meta http-equiv="refresh" content="0;url=/new">' + page(reveal),
    '<style>body{visibility:hidden}</style>' + page(reveal),
    page(reveal).replace('<p>', '<p id="terms">'),
    page(reveal) + '<script src="/choose.js"></script>', page(reveal) + '<form></form>',
  ]) assert.equal(hasBody(extractPage(body, url)), false, body.slice(0,100));
});

test('link-only menus remain discoverable but are not part of the preceding clause', () => {
  const body = '<main><p>' + clause + '</p><aside><ul><li><a href="/data">数据清单</a></li>' +
    '<li><a href="/sdk">第三方 SDK</a></li></ul></aside></main>';
  const doc = extractPage(body, url);
  assert.deepEqual(doc.paragraphs.map(p => p.text), [clause]);
  assert.equal(doc.links.length, 2);
  const terms = body.replace('<aside>', '<aside><p>但履约期间仍保留订单。</p>');
  assert.ok(extractPage(terms, url).paragraphs.some(p => p.text.includes('履约期间')));
});

test('literal stream insertion preserves boundaries and rejects unbalanced or active markup', () => {
  const wrap = (text: string) => '<p>保存<script>document.write("' + text + '")</script>天。</p>';
  assert.deepEqual(extractPage(wrap('<b>七</b>'), url).paragraphs.map(p=>p.text), ['保存七天。']);
  const whole = '<body><script>document.writeln("<section><h2>隐私</h2><p>单独同意。</p></section>")</script>';
  assert.equal(extractPage(whole, url).paragraphs[0].section, '隐私');
  for (const bad of ['</p><p>十', '<b>十', '<div>十</div>', '<i hidden>十</i>',
    '<a href=/help>十</a>', '<iframe>十</iframe>', '<img onload=go()>十']) {
    assert.equal(extractPage(wrap(bad), url).hasDeferredText, true);
    assert.equal(extractPage(wrap(bad), url).links.length, 0);
  }
});

test('a nested article does not discard adjacent updated terms', () => {
  const doc = extractPage('<section><h2>扣费说明</h2><p id="a">旧版。</p><article id="b">旧版。</article>' +
    '<div id="c"></div></section><script>document.getElementById("b").textContent="按年收费。";' +
    'document.getElementById("a").textContent="试用期免费。";document.getElementById("c").textContent="到期停止。";</script>', url);
  assert.deepEqual(doc.paragraphs.map(p=>p.text), ['试用期免费。','按年收费。','到期停止。']);
});

test('a response CSP makes script-derived text ineligible for static success', async () => {
  const headers = { 'content-security-policy': "script-src 'none'" };
  for (const html of [page(reveal), '<div id="a"></div><script>document.getElementById("a").textContent="已允许。"</script>',
    '<body><script>document.write("已允许。")</script>',
    '<p id="a">旧版。</p><script>document.getElementById("a").textContent="新版。"</script>']) {
    const read = createPageReader(async u => ({body:Buffer.from(html), url:u, contentType:'text/html', renderHeaders:headers}));
    await assert.rejects(read(url, AbortSignal.timeout(3000), () => false), {code:'TEXT_UNAVAILABLE'});
  }
});

test('unrelated page updates cannot certify an unchanged edition while a request is pending', () => {
  const pending = new Map<string,string>();
  const markup = '<main><p id="policy">仅限个人使用。</p><p id="fee">试用期免费。</p></main>';
  const js = '<script>const fee=document.getElementById("fee");fetch("/v").then(x=>{' +
    'fee.textContent=x.rate;document.querySelector("#policy").textContent=x.rule;});</script>';
  assert.equal(hasBody(extractPage(markup + js, url, false, {}, pending)), false);
  assert.equal(pending.size, 2);
  const first = markup.replace('仅限个人使用。','支持商业使用。');
  assert.equal(hasBody(extractPage(first+'<footer>时间已刷新</footer>', url, true, {}, pending)), false);
  assert.equal(hasBody(extractPage(first.replace('试用期免费。',''), url, true, {}, pending)), false);
  assert.equal(hasBody(extractPage(first.replace('试用期免费。','按月付费。'), url, true, {}, pending)), true);
});

test('empty dialog reset does not discard terms, but a later runtime write still blocks them', () => {
  const shell = '<div id="message"></div><main><p>合同到期自动终止。</p></main>';
  const reset = 'const box=document.getElementById("message");box.innerHTML="";';
  const doc = (base:string, js:string) => extractPage(base + '<script>' + js + '</script>', url);
  assert.equal(hasBody(doc(shell, reset)), true);
  assert.equal(hasBody(doc(shell, reset+'box.innerHTML=versionText;')), false);
  assert.equal(hasBody(doc(shell, reset.replace('"";', '"" + clause;'))), false);
  assert.equal(hasBody(doc(shell.replace('></div>', '>收费版。</div>'), reset)), false);
});

test('an unresolved value inside a sentence must not yield a truncated clause', async () => {
  const html = '<p>自生效之日起<script>document.write(term)</script>天内可退款。</p>';
  const read = createPageReader(async u => ({url:u, contentType:'text/html', body:Buffer.from(html)}));
  await assert.rejects(read(url, AbortSignal.timeout(3000), () => false), {code:'TEXT_UNAVAILABLE'});
});

test('a legacy query map may only select the default edition on a bare URL', () => {
  const query = 'function params(){var args={};var items=location.search.substring(1).split("&");' +
    'items.forEach(function(k){args[k.split("=")[0]]=k.split("=")[1];});return args;}' +
    'if(params().edition === "student"){location.href="/school"}';
  assert.ok(hasBody(extractPage(page(query+reveal),url)));
  assert.equal(hasBody(extractPage(page(query+reveal),url+'?edition=student')),false);
  for (const other of [
    query.replace('return args;', 'return {edition:"student"};'),
    query.replace('location.search','location.hash'),
    query.replace('===','!=='),
    query.replace('args={}', 'args={edition:"student"}'),
    query.replace('location.href','record'),
  ]) assert.equal(hasBody(extractPage(page(other + reveal), url)), false);
});
