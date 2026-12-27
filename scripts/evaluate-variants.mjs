import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPageReader } from '../src/server/page-reader.ts';

const data = readFileSync(new URL('../tests/reader-benchmark/variants.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const samples = JSON.parse(data);
assert.equal(createHash('sha256').update(data).digest('hex'), 'f57e3236a235d0c37a907053d29d073930fd691247d4cb3526e7df2be02f60ec', 'unexpected variant corpus change');
const normalize = text => text.normalize('NFC').replace(/\s/gu, '');
const url = 'https://reader.example/terms';
const seen = new Set();
const rows = [];
for (const {id, html, expected} of samples) {
  assert.ok(id && !seen.has(id) && (expected === null || normalize(expected)));
  seen.add(id);
  let requestedRender = false;
  const read = createPageReader(async address => {
    assert.equal(address, url);
    return {url, body: Buffer.from(html), contentType:'text/html; charset=utf-8'};
  });
  let doc;
  try {
    doc = await read(url, AbortSignal.timeout(5000), () => { requestedRender = true; return false; });
  } catch (error) {
    if (!['TEXT_UNAVAILABLE','POLICY_INDEX','POLICY_REDIRECTED'].includes(error.code)) throw error;
  }
  const parts = [];
  let last;
  for (const {section,text} of doc?.paragraphs ?? []) {
    if (section && section !== last) parts.push(section);
    last = section;
    parts.push(text);
  }
  const actual = normalize(parts.join(''));
  const exact = expected === null ? !doc : doc?.url === url && actual === normalize(expected);
  rows.push({ id, negative:expected === null, requestedRender, exact, ...(!exact ? {actual} : {}) });
}
const score = items => ({passed:items.filter(r=>r.exact).length,total:items.length});
const result = {
  sha256:createHash('sha256').update(data).digest('hex'),
  positive:score(rows.filter(r=>!r.negative)), negative:score(rows.filter(r=>r.negative)),
  errors:rows.filter(r=>!r.exact).map(r=>r.id),
};
console.log(JSON.stringify({...result,...(process.argv.includes('--json') && {rows})}, null, 2));
if (process.argv.includes('--check')) assert.deepEqual(result.errors, [], 'variant regressions');
