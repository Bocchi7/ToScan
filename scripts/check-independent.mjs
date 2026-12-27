// Keep the original scoring program and its frozen checksum intact.
import assert from 'node:assert/strict';
import { format } from 'node:util';
import cases from '../tests/reader-independent/cases.json' with { type: 'json' };

assert.equal(process.argv.length, 2, 'offline only; for websites use evaluate-independent.mjs --live');
const print = console.log;
let report;
try {
  console.log = (...args) => { report = JSON.parse(format(...args)); };
  await import('./evaluate-independent.mjs');
} finally {
  console.log = print;
}
assert.deepEqual(report.rows.map(r => r.id), cases.synthetic.map(r => r.id));
console.log('Independent set, offline regression:', report.summary);
assert.deepEqual(report.rows.filter(r => r.status !== 'pass').map(r => r.id), []);
