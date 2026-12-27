import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPage } from './extract.ts';
import { hasBody } from './document-body.ts';
import { createPageReader } from './page-reader.ts';
import { createService } from './session-service.ts';

const base = 'https://publisher.example';
const url = base + '/terms';
const signal = new AbortController().signal;
const resource = (url: string, html: string) => ({url, contentType:'text/html', body:Buffer.from(html)});
const mount = '<main id="terms"></main>';
const write = 'document.getElementById("terms").innerHTML = terms;';
const value = '$' + '{publisher}';
const script = 'const publisher = "示例公司";\nlet terms = \x60<p>由' + value +
  '提供服务。</p>\x60 +\n\x60<p>可以随时撤回授权。</p>\x60\n' + write;
const page = (s: string) => '<title>服务条款</title>' + mount + '<script>' + s + '</script>';

test('a single published literal has stable citations without launching a browser', async () => {
  for (const html of [page(script), page(script.replace('\n' + write, ';' + write)),
    '<script>document.createElement("div").innerHTML = "Layout";</script>' + page(script)]) {
    const read = createPageReader(async u => resource(u, html));
    const doc = await read(url, signal, () => assert.fail('unexpected render'));
    assert.deepEqual(doc.paragraphs, [
      {id:'p1', section:null, text:'由示例公司提供服务。'},
      {id:'p2', section:null, text:'可以随时撤回授权。'},
    ]);
    assert.equal(extractPage(html, url, true).paragraphs.length, 0);
  }
});

const uncertain = {
  branch: page(script.replace(write, 'if (active) ' + write)),
  extraStatement: page(script + ' location.reload();'),
  missingBinding: page(script.replace('const publisher', 'const name')),
  calculated: page(script.replace(value, '$' + '{chooseEdition()}')),
  duplicate: page('var publisher="other";' + script),
  shadow: page('var document="other";' + script),
  wrongVariable: page(script.replace('= terms;', '= publisher;')),
  wrongTarget: page(script.replace('"terms"', '"other"')),
  missingSeparator: page(script.replace('\n' + write, ' ' + write)),
  duplicateId: page(script).replace('<title>', '<title id="terms">'),
  competingWrite: '<script>document.getElementById("terms").innerHTML = other</script>' + page(script),
  competingScript: '<script>document.write("Other edition")</script>' + page(script),
  unmatched: page(script.replace(value, ('$' + '{').repeat(10000))),
  competingMount: page(script).replace(mount, mount + mount),
  external: page(script).replace('<script>', '<script src="/other.js">'),
  inactive: page(script).replace('<script>', '<script type="text/plain">'),
  hidden: page(script).replace('<p>', '<p hidden>'),
  nestedLink: page(script.replace('由', '<a href="/terms">条款</a>由')),
  event: page(script.replace('由', '<span onclick="act()">由</span>')),
  expansion: page(script.replace('示例公司', 'A'.repeat(512)).replace(value, value.repeat(3000))),
};
for (const [name, html] of Object.entries(uncertain)) {
  test('ambiguous publication falls back to the rendered edition: ' + name, async () => {
    assert.equal(extractPage(html, url).paragraphs.length, 0);
    const read = createPageReader(async u => resource(u, html), async () =>
      extractPage('<p>当前生效的条款。</p>', url, true));
    await assert.rejects(read(url, signal, () => false), {code:'TEXT_UNAVAILABLE'});
    const doc = await read(url, signal, () => true);
    assert.deepEqual(doc.paragraphs.map(p => p.text), ['当前生效的条款。']);
  });
}

function move(meta: string, script: string) {
  return '<meta http-equiv="refresh" content="0; url=' + meta + '"><p>上一版条款。</p>' +
    '<script>location.href="' + script + '";</script>';
}

test('identical meta and JS destinations require only one read and drop superseded clauses', async () => {
  const seen: string[] = [];
  const read = createPageReader(async u => {
    seen.push(u);
    return resource(u, u === url ? move('/current', base + '/current') : '<p>新条款自今日起生效。</p>');
  });
  const doc = await read(url, signal, () => false);
  assert.deepEqual(doc.paragraphs.map(p => p.text), ['新条款自今日起生效。']);
  assert.deepEqual(seen,[url,base + '/current']);
  const target = 'https://other.example/privacy';
  const remote = extractPage(move(target,target), url);
  assert.equal(remote.publishedDestination,target);
  assert.equal(remote.movedOffOrigin,true);
  assert.deepEqual(remote.paragraphs,[]);
});

test('conflicting navigation cannot select a revision or fall back to the old one', async () => {
  for (const [a,b] of [['/policy?v=1','/policy?v=2'], ['/a','https://other.example/b'],
    ['https://other.example/b','https://other.example/c']]) {
    const seen: string[] = [];
    const read = createPageReader(async u => {
      seen.push(u);
      return resource(u,move(a,b));
    });
    await assert.rejects(read(url,signal,() => false),{code:'TEXT_UNAVAILABLE'});
    assert.deepEqual(seen,[url]);
  }
});

function field(text: string, key: number) {
  return Buffer.from([key, ...Array.from(Buffer.from(text), b => b ^ key)]).toString('hex');
}
const email = 'privacy@example.org';
const contact = (code: string) => '<p>Contact <a href="/cdn-cgi/l/email-protection#' + field(email, 12) +
  '"><span data-cfemail="' + code + '">[email protected]</span></a>.</p>';

test('agreeing contact fields restore inline text and never create a lookup', () => {
  const page = extractPage(contact(field(email, 170)), url);
  assert.equal(page.paragraphs[0].text, 'Contact ' + email + '.');
  assert.deepEqual(page.links, []);
  assert.equal(page.hasDeferredText, undefined);
});

test('malformed and contradictory contact fields require confirmation', async () => {
  for (const code of [field('support@example.org', 45), '123g', '11'.repeat(260)]) {
    const html = contact(code);
    const page = extractPage(html, url);
    assert.equal(page.hasDeferredText, true);
    assert.ok(!page.paragraphs[0].text.includes('@'));
    const read = createPageReader(async u => resource(u, html));
    await assert.rejects(read(url, signal, () => false, true), {code:'TEXT_UNAVAILABLE'});
  }
});

const menu = Array.from({length:165}, (_,i) => '<a href="/shop/' + i + '">Item ' + i + '</a>').join('');
const directory = '<header><a href="/sdk">Header</a>' + menu + '</header>';
const article = '<main><p>请查阅<a href="/sdk">第三方SDK清单</a>。</p><p>另见' +
  '<a href="#overview">本节</a><a href="/terms#note">注释</a><a href="#/privacy">隐私</a>' +
  '<a href="#!/license">许可</a></p></main>';

test('body links outrank site navigation, skip local footnotes and keep hash routes', () => {
  for (const tag of ['header','aside','footer','nav']) {
    const page = extractPage(directory.replaceAll('header', tag) + article, url);
    assert.deepEqual(page.links.slice(0,3).map(l => l.url), [base + '/sdk', url + '#/privacy', url + '#!/license']);
    assert.match(page.links[0].label, /第三方SDK清单/);
    assert.ok(page.links.length <= 150);
    assert.equal(page.links.filter(l => l.url === base + '/sdk').length, 1);
    assert.ok(!page.links.some(l => /#(?:overview|note)$/.test(l.url)));
  }
});

test('a disclosure remains reachable through the analysis service after a long site menu', async t => {
  const seen: string[] = [];
  const service = createService(async input => {
    assert.deepEqual(input.knownMaterials.map(m => m.document.url), [base + '/sdk']);
    return {findings:[], gaps:[]};
  }, createPageReader(async u => {
    seen.push(u);
    return resource(u, u === url ? directory + article : '<p>此软件开发包用于统计访问次数。</p>');
  }));
  t.after(() => service.close());
  const result = await service.create({urls:[url],question:'第三方软件接收数据',consentToModel:true});
  assert.ok(result.ok);
  assert.deepEqual(seen,[url,base + '/sdk']);
});

test('storefronts and login screens with legal links are not evidence', () => {
  for (const [path,title] of [['/','Shop'], ['/zh-cn/','促销'], ['/login','Account'], ['/user','Sign in — Portal']]) {
    const html = '<title>' + title + '</title>' + directory + '<main><p>登录后同步您的购物车，享受会员优惠。</p></main>' +
      '<footer><a href="/privacy">隐私政策</a></footer>';
    for (const rendered of [false,true]) assert.equal(hasBody(extractPage(html, base + path, rendered)), false);
  }
});

test('a policy can live at the root or share a hostname with a sign-in screen', () => {
  for (const [path,html] of [['/','<title>隐私声明</title><p>我们不收集手机号。</p>'],
    ['/login/terms','<h1>服务协议</h1><p>您可终止服务。</p>'],
    ['/','<main><p>本隐私政策详细列明了我们收集哪些信息、使用目的以及您申请删除数据的方式。</p></main>']]) {
    assert.equal(hasBody(extractPage(directory + html, base + path)), true);
  }
});

const policy = '<main><p>以下清单说明数据用途。</p>' +
  '<p><a href="/permissions">应用权限申请与使用情况说明</a></p>' +
  '<p><a href="/collection">个人信息收集与使用清单</a></p>' +
  '<p><a href="/partners">查看第三方合作清单</a></p>' +
  '<p><a href="/child">未成年人个人信息保护政策</a></p></main>';
const topics = [
  ['第三方软件列表','/partners'],
  ['相机权限用途','/permissions'],
  ['个人信息收集范围','/collection'],
  ['未成年人保护','/child'],
  ['服务期限',''],
];
for (const [question,path] of topics) {
  test('only read matching appendices on a follow-up: ' + question, async t => {
    const seen: string[] = [];
    const service = createService(async () => ({findings:[],gaps:[]}), createPageReader(async u => {
      seen.push(u);
      return resource(u, u === url ? policy : '<p>清单内公开的具体信息。</p>');
    }));
    t.after(() => service.close());
    const result = await service.create({urls:[url],question:'生效时间？',consentToModel:true});
    assert.ok(result.ok && result.value.sessionId);
    assert.deepEqual(seen,[url]);
    const {answer,sessionId} = result.value;
    for (let i=0; i<2; i++) {
      const reply = await service.followUp(answer.analysisId,{question,consentToModel:true},sessionId);
      assert.ok(reply.ok);
      assert.deepEqual(seen,path ? [url,base + path] : [url]);
    }
  });
}
