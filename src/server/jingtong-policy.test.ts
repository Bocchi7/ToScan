import assert from 'node:assert/strict';
import test from 'node:test';
import config from '../../config/default.json' with { type: 'json' };
import { createPageReader } from './page-reader.ts';
import { readJingtongPolicy } from './jingtong-policy.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const origin = 'https://image.jt.beijing.gov.cn';
const entry = origin + '/jingtong-secondary-page/index.html';
const route = '/v20250708/yinsizhengce';
const url = entry + '#' + route;
const script = './static/js/main.9a8bc7de.chunk.js';
const scriptUrl = new URL(script, entry).href;
const tag = '<script src="' + script + '"></script>';
const html = '<title>京通</title><body><div id="root"></div>' + tag + '</body>';
const initial = { url, contentType:'text/html', body:Buffer.from(html) };
const article = [
  '# "京通"隐私政策', '更新日期：2025年7月8日', '生效日期：2025年7月9日',
  '## 一、处理方式', '1.1\n' + '这里是**新版本**，需要取得授权后才处理个人信息。'.repeat(6),
  '详见[第三方服务](#/v20250708/sdkqingdan)。',
  '|功能|使用条件|\n|---|---|\n|**相机**|扫描时|不可见列|\n|定位|用户同意|',
  '## 二、联系方式', '可在服务中心提交投诉。',
].join('\n\n');

function component(name: string, text: string) {
  const value = text.replaceAll('\n','\\n').replaceAll('京','\\u4eac');
  return 'var ' + name + '=x=>Object(a.jsx)("div",{className:b.a.wrapper,children:Object(a.jsx)(c.a,{' +
    "className:b.a.markdown,remarkPlugins:[d.a],children:'" + value + "'})});";
}
const current = component('G2',article);
const mapping = 'Object(a.jsx)(r.Route,{path:"' + route + '",exact:!0,component:G2})';
const bundle = component('Old',article.replaceAll('新版本','旧版本')) + current +
  'Object(a.jsx)(r.Route,{path:"/ios/yinsizhengce",exact:!0,component:Old}),' + mapping;
const asset = (js = bundle): WebResource => ({ url:scriptUrl, contentType:'application/javascript; charset=UTF-8', body:Buffer.from(js) });

test('routes to the requested edition, preserving its sections, table cells and appendix URL', async () => {
  const requests: string[] = [];
  const read: typeof readPublicResource = async (u,signal,limit,host,document,secure) => {
    requests.push(u);
    if (u === url) return initial;
    assert.equal(u,scriptUrl);
    assert.equal(host,origin);
    assert.equal(secure,true);
    assert.equal(document,false);
    assert.equal(signal.aborted,false);
    assert.equal(limit,config.limits.maxResponseBytes - initial.body.length);
    return asset();
  };
  const page = await createPageReader(read)(url,AbortSignal.timeout(5000),()=>false);
  assert.deepEqual(requests,[url,scriptUrl]);
  assert.equal(page.url,url);
  assert.equal(page.links[0].url,entry + '#/v20250708/sdkqingdan');
  assert.ok(page.paragraphs.some(p=>p.section === '一、处理方式' && p.text.startsWith('1.1 这里是新版本')));
  assert.match(page.paragraphs.map(p=>p.text).join(''),/功能使用条件相机扫描时定位用户同意/);
  assert.doesNotMatch(JSON.stringify(page),/旧版本|不可见列|\*\*/);
});

test('unknown routes, ambiguous scripts, policy restrictions and nonempty mounts make no bundle requests', async () => {
  const noRequest = async () => assert.fail('unexpected script request');
  const signal = AbortSignal.timeout(5000);
  for (const wrong of [entry,entry + '#/ios/yinsizhengce',url + '?other',url.replace('https:', 'http:'),
    url.replace('gov.cn','gov.cn.example'),url.replace('yinsizhengce','sdkqingdan')])
    assert.equal(await readJingtongPolicy({...initial,url:wrong},html,signal,noRequest),undefined);
  for (const modified of [html + tag,html.replace('id="root"','id="root" hidden'),html.replace('</div>','old</div>'),
    html.replace(script,'//cdn.example/main.9a8bc7de.chunk.js'),html.replace('src=', 'type="text/plain" src='),
    '<base href="https://cdn.example">' + html, '<meta http-equiv="refresh" content="0">' + html])
    assert.equal(await readJingtongPolicy(initial,modified,signal,noRequest),undefined);
  assert.equal(await readJingtongPolicy({...initial,renderHeaders:{'content-security-policy':"script-src 'none'"}},
    html,signal,noRequest),undefined);
});

test('invalid bundle responses do not supply a policy', async () => {
  for (const bad of [{...asset(),url:scriptUrl+'?changed'}, {...asset(),contentType:'text/plain'},
    {...asset(),body:Buffer.from([255])}, {...asset(),body:Buffer.alloc(config.limits.maxResponseBytes)}])
    assert.equal(await readJingtongPolicy(initial,html,AbortSignal.timeout(5000),async()=>bad),undefined);
  await assert.rejects(readJingtongPolicy(initial,html,AbortSignal.abort(),async()=>asset()),{name:'AbortError'});
});

test('conflicting versions and unsupported constructs request rendering and never mix in old clauses', async () => {
  const cases = [bundle + mapping, bundle + current, bundle.replace('exact:!0,component:G2','exact:!1,component:G2'),
    bundle.replace(mapping,''), bundle.replace(current,current.replace("'})});","'+more})});")),
    ...['<script>未发布内容</script>。','[跨版本](#/v20200101/sdk)。','**未闭合。','|标题|列|\n|--|--|\n|缺列|',
      '## 未完成'].map(s => component('G2',article + '\n\n' + s) + mapping)];
  for (const invalid of cases) {
    const read = createPageReader(async u => u === url ? initial : asset(invalid));
    let claims = 0;
    await assert.rejects(read(url, AbortSignal.timeout(5000), () => { claims++; return false; }, true),
      {code:'TEXT_UNAVAILABLE', browserSource:url});
    assert.equal(claims,1);
  }
});

test('a missing current bundle never substitutes another release or loses the original hash route', async () => {
  const read = createPageReader(async u => {
    if (u === url) return initial;
    throw Error('not available');
  }, async resource => {
    assert.equal(resource.url,url);
    return { url, title:'京通', paragraphs:[{ id:'p1',section:null,text:'渲染完成，本政策说明收集、处理及保护用户个人信息的规则。' }], links:[] };
  });
  const page = await read(url, AbortSignal.timeout(5000),()=>true);
  assert.match(page.paragraphs[0].text,/渲染完成/);
});
