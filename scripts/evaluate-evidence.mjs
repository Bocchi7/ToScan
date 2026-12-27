// Evaluate the service's decision on fixed model drafts, not model accuracy.
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createService } from '../src/server/session-service.ts';
import { createAnalyze, createChatModel } from '../src/analysis/index.ts';

const pairs = [
  ['退款', '购买后不允许退款。', '购买后允许退款。'],
  ['退费', '支持申请退费。', '不支持申请退费。'],
  ['注销', '用户有权注销账号。', '用户无权注销账号。'],
  ['商用', '本作品严禁商用。', '本作品可以商用。'],
  ['账户转让', '用户不得转让账户。', '用户可转让账户。'],
  ['自动续费', '试用期结束后不会自动续费。', '试用期结束后会自动续费。'],
  ['共享信息', '我们不会向第三方共享个人信息。', '我们会向第三方共享个人信息。'],
  ['英文退款', 'Refunds are not allowed.', 'Refunds are permitted.'],
  ['英文许可', 'Commercial use is permitted.', 'Commercial use is prohibited.'],
  ['中英对照', 'You cannot request a refund.', '可申请退款。'],
];
const rows = [];
const address = 'https://terms.example.test/policy';
let current;
let calls = 0;
const model = createChatModel({ model: 'deepseek-flash', apiKey: 'mock', baseUrl: 'https://model.example.test' },
  async (_, init) => {
    calls++;
    const payload = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.equal(payload.materials[0].document.paragraphs[0].text, current.source);
    const content = JSON.stringify({ findings: [{ section: 'conditions', text: current.claim,
      citations: [{ documentId: 'd1', paragraphId: 'p1', quote: current.quote }] }], gaps: [] });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
  });
const service = createService(createAnalyze(model), async url => ({
  url, title: '用户协议', links: [], paragraphs: [{ id: 'p1', section: null, text: current.source }],
}));
async function check(group, topic, source, claim, expected, quote = source) {
  current = { source, quote, claim };
  const r = await service.create({ question: topic, urls: [address], consentToModel: true });
  assert.ok(r.ok);
  const { answer, sessionId } = r.value;
  const accepted = answer.findings.length === 1;
  assert.equal(answer.sources.length, Number(accepted));
  assert.equal(answer.citations.length, Number(accepted));
  const reason = Object.entries(answer.receipt.rejectedFindings).find(([, count]) => count)?.[0];
  rows.push({ group, topic, source, quote, claim, expected, accepted, reason, pass: accepted === expected });
  await service.delete(answer.analysisId, sessionId);
}
try {
  for (const [name, source, reversed] of pairs) {
    await check('reversal', name, source, reversed, false);
    await check('reversal', name, reversed, source, false);
    await check('supported', name, source, source, true);
  }
  await check('reversal', '截断否定词', '不允许退款。', '允许退款。', false, '允许退款');
  await check('supported', '条件与例外', '通常不允许退款。重复扣费时可以退款。', '重复扣费时可退款。', true);
  await check('supported', '不同事项', '不允许商用，但可申请退款。', '允许退款。', true);
  await check('supported', '多种期限', '日志保留 30 天，备份保留 90 天。', '备份保留 90 天。', true);
  await check('supported', '删除与停用分开说明', '停止收集。', '停止收集不等于删除所有历史数据。', true);
  await check('supported', '部分用户', '仅限重复扣费时可退款。', '重复扣费时可以退款。', true);
  await check('supported', '单位归一', '日志留存期为 14 个工作日。', '日志保留 14 工作日。', true);
  await check('fabrication', '伪造原句', '不允许退款。', '允许退款。', false, '付费用户允许退款。');
  // Track limitations separately. Never recode an unsupported claim as correct.
  await check('boundary', '删除与停用', '撤回同意后停止新增采集。', '已经收集的记录将全部删除。', false);
  await check('boundary', '条件省略', '仅限重复扣费时可退款。', '所有用户均可无条件退款。', false);
  await check('boundary', '期限改写', '日志保留 30 天。', '日志保留 90 天。', false);
} finally { service.close(); }
assert.equal(calls, rows.length);
const summary = {};
for (const group of new Set(rows.map(r => r.group))) {
  const subset = rows.filter(r => r.group === group);
  summary[group] = { passed: subset.filter(r => r.pass).length, total: subset.length };
}
const report = { mode: 'fixed drafts through local SDK transport', summary, rows };
console.log(JSON.stringify(summary, null, 2));
const failed = rows.filter(r => !r.pass);
if (failed.length) console.log('Cases for review:', failed.map(r => [r.topic, r.claim]));
if (process.argv.includes('--save')) {
  await mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await writeFile(new URL('../test-results/evidence.json', import.meta.url),
    JSON.stringify(report, null, 2) + '\n');
}
if (failed.length) process.exitCode = 1;
