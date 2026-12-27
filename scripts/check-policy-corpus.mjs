// Opt-in live check. No model, account, local browser session or stored cookies.
import { createHash } from 'node:crypto';
import { createPageReader } from '../src/server/page-reader.ts';
import { readPublicResource } from '../src/server/public-web.ts';
import annexes from '../tests/policy-annexes.json' with { type:'json' };
import extraPages from '../tests/policy-holdout.json' with { type:'json' };
import pages from '../tests/policy-pages.json' with { type:'json' };
import ledger from '../policy-body-verification.json' with { type:'json' };

const historical = process.argv.includes('--ledger');
const holdout = process.argv.includes('--holdout');
const annex = process.argv.includes('--annexes');
if ([holdout,historical,annex].filter(Boolean).length > 1) throw Error('Choose just one corpus.');
const subset = process.argv.slice(2).filter(arg => arg.startsWith('--indices='));
let selected = ledger.passed;
if (subset.length) {
  const ids = subset[0].slice('--indices='.length).split(',');
  if (!historical || subset.length !== 1 || ids.some(id => !/^(0|[1-9][0-9]*)$/.test(id) || !ledger.passed[Number(id)]) ||
      new Set(ids).size !== ids.length) throw Error('Use --ledger --indices=0,1,... with unique ledger indices.');
  selected = ids.map(id => ledger.passed[Number(id)]);
}
const cases = historical ? selected.map(row => ({
  url: row.submitted, finalUrl: row.readerUrl, digest: row.visibleSha256,
  anchors: row.excerpts.map(e => e.quote),
})) : holdout ? extraPages : annex ? annexes : pages;
if (process.argv.includes('--policy-dns')) {
  // Explicit per-run opt-in for networks that return synthetic 198.18/15 addresses.
  const hosts = cases.flatMap(row => [
    ...[row.url, row.finalUrl].filter(Boolean).map(url => new URL(url).hostname),
    ...(row.via ?? []), ...(row.host ? [row.host] : []),
  ]);
  process.env.TOSCAN_PUBLIC_DNS_HOSTS = [...new Set(hosts)].join(',');
}
const compact = s => s.normalize('NFC').replace(/\s/gu, '');
async function check(row) {
  const { url, finalUrl, digest, anchors, minChars, host, exclude = [] } = row;
  const group = row.negative ? 'negative' : row.explanatory ? 'explanation' : 'document';
  let received = false;
  const readPage = createPageReader(async (...args) => {
    const resource = await readPublicResource(...args);
    if (args[0] === url && resource.body.length && /^text\/html\b/i.test(resource.contentType) &&
        new URL(resource.url).hostname === new URL(url).hostname) received = true;
    return resource;
  });
  let requestedRender = false;
  const claim = () => {
    requestedRender = true;
    return !process.argv.includes('--static');
  };
  try {
    const doc = await readPage(url, AbortSignal.timeout(45000), claim);
    if (row.negative) return {url, group, requestedRender, status:'false-positive'};
    let previous = null;
    const parts = [];
    const paragraphs = doc.paragraphs.map(p => {
      if (p.section && p.section !== previous) parts.push(p.section);
      parts.push(p.text);
      previous = p.section;
      return compact(p.text);
    });
    const text = compact(parts.join(''));
    const hash = createHash('sha256').update(text).digest('hex');
    const failures = [];
    if (finalUrl ? doc.url !== finalUrl : new URL(doc.url).hostname !== (host ?? new URL(url).hostname))
      failures.push('destination');
    if (minChars && text.length < minChars) failures.push('length');
    if (digest && digest !== hash) failures.push('edition-or-body');
    if (exclude.some(needle => text.includes(compact(needle)))) failures.push('UI');
    let offset = 0;
    const hits = new Set();
    if (holdout || annex) {
      // Locale may vary. Require all terms of one language, never a mixture.
      const lower = text.toLowerCase();
      if (![anchors, row.alternative].some(set => set?.every(key => lower.includes(compact(key).toLowerCase()))))
        failures.push('keywords');
    } else for (const [i, needle] of anchors.entries()) {
      const key = compact(needle);
      if (historical) {
        const index = paragraphs.findIndex(p => p.includes(key));
        if (index < 0 || hits.has(index)) failures.push('quote-' + (i + 1));
        if (index >= 0) hits.add(index);
      } else {
        const index = text.indexOf(key, offset);
        if (index < 0) failures.push('anchor-' + (i + 1));
        else offset = index + key.length;
      }
    }
    return {url, group, finalUrl:doc.url, title:doc.title, requestedRender, paragraphs:paragraphs.length,
      ...(historical && {distinctQuotes:hits.size, deferred:!!doc.hasDeferredText}),
      chars:text.length, sha256:hash, status:failures.length ? 'review' : 'pass', failures};
  } catch (error) {
    const rejected = row.negative && received && ['TEXT_UNAVAILABLE','POLICY_INDEX'].includes(error.code);
    return {url, group, requestedRender, status:rejected ? 'pass' : error.code ?? error.name, reason:error.message};
  }
}
let index = 0;
const results = [];
async function worker() {
  while (index < cases.length) {
    const i = index++;
    results[i] = await check(cases[i]);
    console.log(JSON.stringify(results[i]));
  }
}
await Promise.all(Array.from({length: 3}, worker));
const totals = {};
for (const {status} of results) totals[status] = (totals[status] ?? 0) + 1;
const groups = {};
for (const {group,status} of results) {
  const count = groups[group] ??= {pass:0, total:0};
  count.total++;
  if (status === 'pass') count.pass++;
}
console.log(JSON.stringify({total: cases.length, totals, groups}));
if (totals.pass !== cases.length) process.exitCode = 1;
