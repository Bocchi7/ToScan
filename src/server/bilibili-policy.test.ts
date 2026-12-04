import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageReader } from './page-reader.ts';
import { needsPolicyDns } from './public-web.ts';

const base = 'https://www.bilibili.com';
const catalog = 'https://activity.hdslb.com/blackboard/static/jsonlist/258/catalog.js';
const shell = '<title>协议</title><div id="app"></div><script src="' + catalog + '"></script>';
const wrap = (key: string, data: unknown) => '(function () { window.' + key + ' = ' + JSON.stringify(data) + '; })();';

test('read both published policy versions without consuming the shared browser-render allowance', async () => {
  const versions = [{ urlKey: 'privacy-pc', idList: [{ id: '100' }, { id: '101' }] },
    { urlKey: 'licence', idList: [{ id: '102' }] }];
  for (const [path, id] of [['/blackboard/privacy-pc.html', '101'], ['/protocal/licence.html', '102']]) {
    const url = base + path;
    const sources = new Map([[url, shell], [catalog, wrap('_activity_json_258', versions)],
      ['https://i0.hdslb.com/bfs/activity-plat/manifest/production/' + id + '.js',
        wrap('__BILIACT_MANIFEST_PLACEHOLDER__' + id, { pageid: Number(id), structure: { root: { children: ['text'] } },
          modules: { text: { tag: 'pc-rich-text2', config: { htmlObj: { dangerHtml: '<p>第一段</p><p>第二段</p>' } } } } })]]);
    const read = createPageReader(async address => {
      const body = sources.get(address);
      assert.ok(body, 'unexpected URL: ' + address);
      return { url: address, contentType: 'text/html; charset=utf-8', body: Buffer.from(body) };
    });
    const result = await read(url, new AbortController().signal, () => assert.fail('unnecessary browser render'));
    assert.equal(result.url, url);
    assert.deepEqual(result.paragraphs.map(p => [p.id, p.text]), [['p1', '第一段'], ['p2', '第二段']]);
  }
});

test('fake-IP recovery is restricted to the known public hosts and exclusively synthetic answers', () => {
  const fake = [{ address: '198.18.0.71' }];
  assert.ok(needsPolicyDns('www.bilibili.com', fake));
  assert.equal(needsPolicyDns('8.8.8.8', fake), false);
  assert.equal(needsPolicyDns('other.example', fake), false);
  assert.equal(needsPolicyDns('www.bilibili.com', [...fake, { address: '127.0.0.1' }]), false);
  assert.equal(needsPolicyDns('www.bilibili.com', []), false);
});
