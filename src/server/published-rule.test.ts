import assert from 'node:assert/strict';
import test from 'node:test';
import { readTencentRule } from './tencent-rule.ts';
import { readNetdiskPolicy } from './netdisk-policy.ts';

test('the public rule GET must return released sections belonging to the same agreement', async () => {
  const id = '399ab3d0-4989-4f34-9d7b-99c579b4cbdf';
  const page = {url:'https://rule.tencent.com/rule/preview/' + id, contentType:'text/html', body:Buffer.from('<main/>')};
  const text = 'The user may request deletion of all data collected while using this service.';
  for (const [state,agrId,accepted] of [['Have_Released',23,true],['Draft',23,false],['Have_Released',24,false]] as const) {
    const doc = await readTencentRule(page, new AbortController().signal, async (url, _signal, limit, origin) => {
      assert.equal(url, 'https://rule.tencent.com/rule_out_api/domestic/web/info?link=' + id);
      assert.equal(origin, 'https://rule.tencent.com');
      assert.ok(limit < 2 * 1024 * 1024);
      const info = {state, agrId:23, validUrl:'1', isShowDate:0, ruleName:'User agreement', releaseTime:'', effectTime:'',
        section:[{agrId,orderId:0,moduleName:'Rights',rawContent:'<p>' + text + '</p>'}]};
      return {url, contentType:'application/json', body:Buffer.from(JSON.stringify({code:0,data:{info}}))};
    });
    assert.equal(!!doc,accepted);
    if (accepted) assert.equal(doc?.paragraphs[0].text,text);
  }
});

test('a different Netdisk route or an unknown white paper section cannot supply a partial policy', async () => {
  for (const hash of ['#/other','#/']) {
    let calls = 0;
    const doc = await readNetdiskPolicy({url:'https://pan.baidu.com/disk/agreement'+hash,body:Buffer.alloc(20),contentType:'text/html'},
      new AbortController().signal, async url => {
        calls++;
        const book = {title:'White paper', content:[{title:'Access',desc:[],contList:[],newSection:'Unrecognized clauses'}]};
        return {url,contentType:'application/json',body:Buffer.from(JSON.stringify({errno:0,privacy_book_config:{
          cfg_list:[{node_key:'privacy_book_config',privacy_book_base_config:JSON.stringify(book)}]}}))};
      });
    assert.equal(doc,undefined);
    assert.equal(calls,hash === '#/' ? 1 : 0);
  }
});
