import assert from 'node:assert/strict';
import test from 'node:test';
import config from '../../config/default.json' with { type: 'json' };
import { createPageReader } from './page-reader.ts';
import { readMujiPolicy } from './muji-policy.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const site = 'https://web-app.muji.com.cn';
const url = site + '/agreement?type=PRIVACY_POLICY';
const path = '/assets/index-sample_v2.js';
const route = site + '/user-service/api/v1/agreements/PRIVACY_POLICY/detail';
const moduleTag = '<script type="module" crossorigin src="' + path + '"></script>';
const html = '<head>' + moduleTag + '</head><body><div id="app"></div></body>';
const script = [
  'const config={base_url:""},client={baseURL:base_url,timeout:1},USER_SERVICE_API="/user-service/api/v1";',
  'function getAgreementDetails(k){return request.get({url:"".concat(USER_SERVICE_API,"/agreements/").concat(k,"/detail")})}',
  'async function display(){const a=await getAgreementDetails(x.query.type||"PRIVACY_POLICY");page.value=a,',
  'render({innerHTML:page.value.content,class:"richText"})}',
  'const route={path:"/agreement",name:"agreement",component:Agreement}',
].join('');
const paragraphs = [
  'MUJI无印良品应用程序', '隐私与个人信息保护政策（应用程序）', '生效日期：2025年1月1日',
  '一、信息管理', '我们只在征得授权后处理个人信息。您可以随时撤回授权，停止后续处理。'.repeat(4),
  '二、我们的联系方式', '联系方式：test@muji.com.cn',
];
const content = paragraphs.map(text => '<p><strong>' + text + '</strong></p>').join('');
const data = { type: 'PRIVACY_POLICY', agreementId: '00000000-0000-4000-8000-000000000001', contentType: 'HTML', content };
const result = { success: true, code: 'SUCCESS', data };
const resource = (url: string, contentType: string, body: string): WebResource => ({ url, contentType, body: Buffer.from(body) });
const bundle = resource(site + path, 'application/javascript', script);
const api = resource(route, 'application/json; charset=UTF-8', JSON.stringify(result));

async function run(options: { page?: string; entry?: Partial<WebResource>; client?: WebResource; reply?: WebResource } = {}) {
  const page = options.page ?? html;
  const entry = { ...resource(url, 'text/html', page), ...options.entry };
  const client = options.client ?? bundle;
  const requests: string[] = [];
  let deadline: AbortSignal | undefined;
  const read: typeof readPublicResource = async (target, signal, limit, origin, document, https) => {
    assert.equal(origin, site);
    assert.equal(https, true);
    assert.equal(document, false);
    assert.equal(signal, deadline ??= signal);
    const remaining = config.limits.maxResponseBytes - entry.body.length;
    const first = requests.length === 0;
    assert.equal(limit, first ? remaining : Math.min(256 * 1024, remaining - client.body.length));
    assert.equal(target, first ? site + path : route);
    requests.push(target);
    return first ? client : options.reply ?? api;
  };
  const doc = await readMujiPolicy(entry, page, new AbortController().signal, read);
  return { doc, calls: requests.length };
}

test('MUJI 只读取客户端确认的公开隐私正文，保留入口及完整段落', async () => {
  const { doc, calls } = await run();
  assert.equal(calls, 2);
  assert.equal(doc?.url, url);
  assert.deepEqual(doc?.paragraphs.map(p => p.text), paragraphs);
});

test('MUJI 非唯一参数、其他来源、已存在正文或未知入口不发起补查', async () => {
  const noRead = { doc: undefined, calls: 0 };
  for (const other of [url + '&type=OTHER', url + '&id=x', url + '#/terms', url.replace('https', 'http'),
    url.replace('muji.com.cn', 'muji.com.cn.example'), url.replace('PRIVACY_POLICY', 'TERMS'), site + '/agreement'])
    assert.deepEqual(await run({ entry: { url: other } }), noRead);
  for (const page of [html.replace('</div>', '已经发布的条款。</div>'), html + '<p>请登录</p>',
    html.replace(moduleTag, '<!--' + moduleTag + '-->'), html.replace(moduleTag, moduleTag.repeat(2)),
    html.replace(path, '//other.example' + path), html.replace(path, path + '?version=2'),
    html.replace('crossorigin', 'nomodule'), '<base href="https://other.example/">' + html])
    assert.deepEqual(await run({ page }), noRead);
  assert.deepEqual(await run({ entry: { renderHeaders: { 'content-security-policy': "script-src 'none'" } } }), noRead);
});

test('MUJI 客户端方法、参数、路径或显示方式改变时不猜测接口', async () => {
  for (const source of [script + script, script.replace('base_url:""', 'base_url:"https://other.example"'),
    script.replace('/v1', '/v2'), script.replace('request.get', 'request.post'), script.replace('query.type', 'query.id'),
    script.replace('concat(k,', 'concat("OTHER",'), script.replace('page.value.content', 'other.value.content'),
    script.replace('component:Agreement', 'component:Other')])
    assert.deepEqual(await run({ client: resource(bundle.url, bundle.contentType, source) }), { doc: undefined, calls: 1 });
});

test('MUJI 超预算、重定向、错误类型及损坏响应不能作为协议', async () => {
  for (const client of [{ ...bundle, url: site + '/other' }, { ...bundle, contentType: 'text/html' },
    { ...bundle, body: Buffer.concat([bundle.body, Buffer.alloc(config.limits.maxResponseBytes)]) }])
    assert.deepEqual(await run({ client }), { doc: undefined, calls: 1 });
  for (const reply of [{ ...api, url: site + '/other' }, { ...api, contentType: 'text/plain' }, { ...api, body: Buffer.of(255) },
    { ...api, body: Buffer.from('{') }, { ...api, body: Buffer.concat([api.body, Buffer.alloc(256 * 1024, 32)]) }])
    assert.deepEqual(await run({ reply }), { doc: undefined, calls: 2 });
});

test('MUJI 拒绝非成功、其他协议、PDF、目录或残缺正文', async () => {
  for (const value of [{ ...result, success: false }, { ...result, code: 'ERROR' },
    ...[{ type: 'TERMS' }, { contentType: 'PDF' }, { agreementId: '' },
      { content: content.replace('隐私与个人信息保护政策', '使用协议') },
      { content: content.replace(paragraphs[4], '目录') }, { content: content.split('联系方式：')[0] },
      { content: '<p>请登录</p>' }, { content: content + '<script>alert(1)</script><p>附录</p>' },
    ].map(change => ({ ...result, data: { ...data, ...change } }))])
    assert.deepEqual(await run({ reply: resource(route, api.contentType, JSON.stringify(value)) }), { doc: undefined, calls: 2 });
});

test('MUJI 客户端读取时取消，请求不会继续发送至协议接口', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(readMujiPolicy(resource(url, 'text/html', html), html, controller.signal, async () => {
    calls++;
    controller.abort();
    return bundle;
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('MUJI 使用入口作为引文来源，接口异常时保留原查询参数供扩展补读', async () => {
  const read = (payload: WebResource) => createPageReader(async target => {
    if (target === url) return resource(target, 'text/html', html);
    if (target === bundle.url) return bundle;
    assert.equal(target, route);
    return payload;
  });
  const doc = await read(api)(url, AbortSignal.timeout(5000), () => false);
  assert.equal(doc.url, url);
  assert.deepEqual(doc.paragraphs.map(p => p.text), paragraphs);
  const invalid = resource(route, 'application/json', JSON.stringify({ ...result, success: false }));
  await assert.rejects(read(invalid)(url, AbortSignal.timeout(5000), () => false, true),
    { code: 'TEXT_UNAVAILABLE', browserSource: url });
});
