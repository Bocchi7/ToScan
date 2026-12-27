import assert from 'node:assert/strict';
import test from 'node:test';
import { modelUrl, redactContent, redactMetadata, redactQuestion } from './privacy.ts';

// Synthetic input only. Recognition is evaluated separately from judging
// the disclosure, for which the model needs a category but no raw value.
const examples = {
  phone: ['13800000000', '+86 139 0000 0000', '0086-186-0000-0000', '１８９００００００００'],
  idCard: ['11010119900101000X', '31010120001231000x', '110101199001010007', '１１０１０１１９９００１０１０００Ｘ'],
  email: ['student+tag@example.org', 'A.B@dept.example.edu.cn', 'user＠example．org'],
  credential: [
    'sk-proj-' + 'Z'.repeat(20), 'ghp_' + 'Z'.repeat(36), 'Bearer sample.test.token',
    'Authorization: Basic dGVzdDp0ZXN0', 'api_key=placeholder123', 'access_token:abcdef012',
    'eyJaaaaaaa.aaaaaa.aaaaaa', '验证码：000000', '密钥=abcdef01234', 'password=T!st#0',
  ],
  url: ['https://example.org/policy?ticket=demo', 'http://example.org/legal#member',
    'https://user:pass@example.org:8443/path?token=sample#private'],
};
for (const [kind, values] of Object.entries(examples)) {
  test('question minimization masks ' + kind + ' and keeps the surrounding question', () => {
    for (const value of values) {
      const result = redactQuestion('测试值：' + value + '，会提供给第三方吗？');
      assert.equal(result.text.startsWith('测试值：'), true);
      assert.equal(result.text.endsWith('，会提供给第三方吗？'), true);
      assert.ok(!JSON.stringify(result).includes(value));
      assert.deepEqual(result.counts, {[kind]:1});
      assert.deepEqual(redactQuestion(result.text), {text:result.text,counts:{}});
    }
  });
}

test('only the category and count survive, repeated occurrences included', () => {
  const result = redactQuestion('📧我的邮箱 a@example.org、b@example.org 和 +86 138-0000-0000 会被共享吗？');
  assert.deepEqual(result, {
    text:'📧我的邮箱 【邮箱】、【邮箱】 和 【手机号】 会被共享吗？',
    counts:{email:2,phone:1},
  });
  assert.equal(redactQuestion('https://example.org/p?mail=a@example.org&phone=13800000000#private').text,
    'https://example.org/p');
  assert.deepEqual(redactQuestion('用户 11010119900101000X，号码 13800000000。').counts, {idCard:1,phone:1});
});

test('credential values with separators are masked as a unit and leave the label intact', () => {
  assert.equal(redactQuestion('密码："示例 密文!"').text, '密码：【凭证】');
  assert.equal(redactQuestion('token=Bearer sample:part2').text, 'token=【凭证】');
  assert.equal(redactQuestion('邮箱 o\'malley@example.org').text, '邮箱 【邮箱】');
});

test('dates, ordinary links, statute references, numbers and descriptions remain unchanged', () => {
  for (const text of [
    '', '第十三条第 2 款何时生效？', '《协议》２０２６年１２月３１日生效。',
    '订单号 123456789012345678', '编号 9138000000002', '版本 v13800000000b',
    '10086、12306 和 12315 的政策一样吗？', '最低年龄 14 周岁，保存期限 180 天。',
    '手机号、身份证号及验证码会被共享吗？', 'API Key 在哪设置？忘记密码怎么办？',
    '引用原文“用户有权申请注销账号”。', '参考 https://example.org/terms/2026 。',
    '138****0000', 'https://example.org/privacy，如何撤回授权？',
  ]) assert.deepEqual(redactQuestion(text), {text,counts:{}});
});

test('model locations collapse signed variants without changing the source URL', () => {
  const input = 'https://user:password@example.org:8443/a%20b?ticket=do-not-send#/user';
  const address = new URL(input);
  assert.equal(modelUrl(address.href), 'https://example.org:8443/a%20b');
  assert.equal(modelUrl('https://example.org:8443/a%20b?v=2'), 'https://example.org:8443/a%20b');
  assert.equal(address.href, input);
  assert.equal(modelUrl('http://[2001:db8::1]/terms?secret=x'), 'http://[2001:db8::1]/terms');
  for (const bad of ['', 'not a URL', 'javascript:alert(1)', 'file:///private', 'data:text/plain,secret'])
    assert.equal(modelUrl(bad), '');
});

test('metadata handles multiple embedded URLs and contact details', () => {
  assert.equal(redactMetadata('参见《https://a.example.org/sdk?ticket=fake》及 https://b.example.org/p#id，a@example.org'),
    '参见《https://a.example.org/sdk》及 https://b.example.org/p，【邮箱】');
  assert.equal(redactMetadata('https://a.example.org:bad/terms?token=invalid'), '【链接】');
  assert.equal(redactMetadata('隐私保护与个人信息共享清单'), '隐私保护与个人信息共享清单');
});

test('model prose masks contacts, credentials and query values without changing unrelated clauses', () => {
  const text = '第十五条：保存 30 天。13800000000，11010119900101000X，support@example.org；' +
    'api_key=sample!#%^&:*+|~abc，参见 https://example.org/p?ticket=private#user。';
  const result = redactContent(text);
  assert.deepEqual(result, {
    text:'第十五条：保存 30 天。【手机号】，【身份证号】，【邮箱】；api_key=【凭证】，参见 https://example.org/p。',
    counts:{phone:1,idCard:1,email:1,credential:1,url:1},
  });
  assert.deepEqual(redactContent(result.text), {text:result.text,counts:{}});
  for (const samples of Object.values(examples)) for (const sample of samples)
    assert.ok(!redactContent(sample).text.includes(sample));
});

test('model URL path checks cover raw, encoded and doubly encoded values', () => {
  const host = 'https://example.org';
  for (const path of ['/users/u%40example.org', '/a%2540example.org/terms', '/13800000000',
    '/x/11010119900101000X/', '/user/token/not-public', '/file;sessionid=opaque123',
    '/session%2Fprivate', '/a%ZZ%40example.org', '/sk-' + 'Z'.repeat(24)]) {
    const url = host + path;
    assert.equal(modelUrl(url), host + '/_redacted_');
    for (const fn of [redactMetadata, (s:string) => redactContent(s).text])
      assert.equal(fn('来自 ' + url + '。'), '来自 ' + host + '/_redacted_。');
    assert.deepEqual(redactContent(url+'?v=2#hidden').counts,{url:1});
  }
});

test('ordinary policy prose and versioned routes are not credentials', () => {
  for (const text of ['Password: must contain eight characters.', 'Token: used only for verification.',
    '密码：登录时由您设置。有效期至 2027 年 1 月 7 日。', '第 11.2 条，编号 123456789012345678。',
    'https://example.org/legal/20261227/privacy-policy', 'https://example.org/隐私政策/2026',
    '订单号、电话号码、身份证号、邮件地址、账户密码和验证码。', '请勿提供 Bearer 令牌。'])
    assert.deepEqual(redactContent(text), {text,counts:{}});
});

test('long ordinary text and near misses preserve evidence and a sensitive tail', () => {
  const prefix = '第2026条：请输入手机号。'.repeat(18000) + 'a'.repeat(65000) + '@' + 'a.'.repeat(8000);
  const result = redactContent(prefix + ' 联系人 13800000000');
  assert.deepEqual(result.counts,{phone:1});
  assert.equal(result.text,prefix + ' 联系人 【手机号】');
});
