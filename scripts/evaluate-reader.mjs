// Node 24+. Deterministic fixtures, no model, live fetch or browser session.
// Run from the repo root. --history also uses the existing local response cache.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'parse5';
import { createPageReader as currentReader } from '../src/server/page-reader.ts';
import { extractPage } from '../src/server/extract.ts';
import { readPublicResource } from '../src/server/public-web.ts';
import config from '../config/default.json' with {type:'json'};
import cases from '../tests/reader-benchmark/cases.json' with {type:'json'};
import ledger from '../policy-body-verification.json' with {type:'json'};

const flags = process.argv.slice(2);
const live = flags.includes('--live');
const cached = flags.includes('--history');
if ((live && cached) || (flags.includes('--policy-dns') && !live) ||
    flags.some(f => !['--history','--json','--live','--policy-dns','--reference-main','--check'].includes(f))) {
  throw Error('Usage: node scripts/evaluate-reader.mjs [--history | --live [--policy-dns]] [--json] [--reference-main | --check]');
}
const reference = flags.includes('--reference-main');
const revision = '1748ae62f5dcf67a6855b7043317f7bb679e0b22';
if (reference && (live || flags.includes('--check'))) throw Error('Compare the reference version offline only.');
const source = new URL('../test-results/diag/ToScan-' + revision + '/src/server/page-reader.ts', import.meta.url);
if (reference && !existsSync(source)) throw Error('Missing reference source. See tests/reader-benchmark/README.md.');
const createPageReader = reference ? (await import(source.href)).createPageReader : currentReader;

if (flags.includes('--policy-dns')) {
  const hosts = ledger.passed.flatMap(s => [s.submitted,s.readerUrl].map(u => new URL(u).hostname));
  process.env.TOSCAN_PUBLIC_DNS_HOSTS = [...new Set(hosts)].join(',');
}
const normalize = text => text.normalize('NFC').replace(/\s/gu,'');
const digest = text => createHash('sha256').update(text).digest('hex');
const round = x => Math.round(x * 10000) / 10000;
const sum = a => a.reduce((s,x) => s + x,0);

// Each occurrence can be matched only once, preserving order. Only run on
// the small authored fixtures. Historical full text is available as a hash.
function orderedScore(expected, actual) {
  const x = Array.from(normalize(expected));
  const y = Array.from(normalize(actual));
  const dp = new Uint32Array(y.length + 1);
  for (const c of x) {
    let previous = 0;
    for (let j = 1; j <= y.length; j++) {
      const old = dp[j];
      dp[j] = c === y[j-1] ? previous + 1 : Math.max(dp[j-1],old);
      previous = old;
    }
  }
  const matched = dp[y.length];
  return {precision:y.length ? matched/y.length : 0, recall:matched/x.length, f1:2*matched/(x.length+y.length)};
}
assert.equal(orderedScore('甲乙','甲乙甲乙').precision,0.5);
assert.equal(orderedScore('甲乙','乙甲').f1,0.5);
assert.equal(orderedScore('甲乙','').recall,0);
assert.equal(orderedScore('é','e\u0301').f1,1);

// Baseline: parse HTML, collect all body text outside non-prose elements.
// Keep block boundaries for quotation checks. Do not follow additional links.
const ignore = new Set(['head','script','style','noscript','template','svg','canvas','iframe']);
const blocks = new Set('article aside blockquote br dd div dl dt footer h1 h2 h3 h4 h5 h6 header li main nav ol p pre section table td th tr ul'.split(' '));
function decode({body,contentType}) {
  const charset = contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
    ?? body.subarray(0,1024).toString('latin1').match(/<meta\s+[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1];
  try { return new TextDecoder(charset).decode(body); }
  catch { return body.toString('utf8'); }
}
function baseline(resource) {
  const paragraphs = [];
  let parts = [];
  function flush() {
    const text = parts.join('').trim();
    if (text) paragraphs.push({text});
    parts = [];
  }
  const stack = [parse(decode(resource))];
  while (stack.length) {
    const node = stack.pop();
    if (!node) { flush(); continue; }
    if (ignore.has(node.tagName)) continue;
    if (node.nodeName === '#text') parts.push(node.value);
    if (blocks.has(node.tagName)) { flush(); stack.push(null); }
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  flush();
  return {url:resource.url,paragraphs};
}

function toText(page) {
  let section;
  const parts = [];
  for (const p of page.paragraphs) {
    if (p.section && p.section !== section) parts.push(p.section);
    parts.push(p.text);
    section = p.section;
  }
  return normalize(parts.join(''));
}

function prepare(id, url, resources) {
  // The production reader may resolve an explicit cross-origin navigation
  // before invoking its injected fetch function. Exclude unsupported inputs
  // before invoking it so that an offline run cannot cause such a DNS request.
  for (const r of resources.values()) {
    if (!/^text\/html\b/i.test(r.contentType)) throw Error('NOT_HTML');
    if (extractPage(decode(r),r.url).publishedDestination) throw Error('EXTERNAL_REDIRECT');
  }
  const reader = createPageReader(async address => {
    const r = resources.get(address);
    if (!r) throw Error('MISSING_RESOURCE');
    return r;
  });
  const first = resources.get(url);
  return {
    id,
    baseline: () => baseline(first),
    toscan: requestRender => reader(url,AbortSignal.timeout(5000),requestRender),
  };
}

const methods = ['baseline','toscan'];
const acceptableRejections = new Set(['TEXT_UNAVAILABLE','POLICY_INDEX','POLICY_REDIRECTED']);
async function measure(item, key, attempts) {
  const times = [];
  let doc, reason;
  let renderRequested = false;
  for (let i = 0; i < attempts; i++) {
    const start = performance.now();
    try {
      doc = await item[key](() => { renderRequested = true; return false; });
      reason = doc.paragraphs.length ? 'read' : 'empty';
    } catch (e) {
      if (!(acceptableRejections.has(e.code) || e.message === 'MISSING_RESOURCE')) throw e;
      doc = null;
      reason = e.code ?? e.message;
    }
    times.push(performance.now() - start);
  }

  return {doc, reason, renderRequested, text:doc ? toText(doc) : '', ms:times.sort((a,b) => a-b)[Math.floor(attempts/2)]};
}

function timings(rows) {
  const times = rows.map(x => x.ms).sort((a,b) => a-b);
  return times.length ? {meanMs:round(sum(times)/times.length),p95Ms:round(times[Math.ceil(0.95*times.length)-1])} : {};
}

async function synthetic() {
  assert.equal(new Set(cases.map(row => row.id)).size,cases.length);
  const url = 'https://reader.example/policy';
  const rows = [];
  for (const row of cases) {
    assert.ok(row.expected === null || normalize(row.expected));
    const responses = new Map();
    for (const [path,html] of Object.entries({'/policy':row.html,...row.resources})) {
      const address = new URL(path,url).href;
      responses.set(address,{url:address,contentType:'text/html',body:Buffer.from(html)});
    }
    const item = prepare(row.id,url,responses);
    const result = {id:row.id,category:row.category};
    for (const key of methods) {
      await measure(item,key,1);
      const {doc,text,ms,reason,renderRequested} = await measure(item,key,5);
      assert.notEqual(reason,'MISSING_RESOURCE',row.id);
      const received = !!text;
      const exact = row.expected === null ? !received :
        (doc?.url === new URL(row.target ?? url,url).href && text === normalize(row.expected));
      result[key] = {received,exact,reason,renderRequested,ms,...(row.expected !== null ? orderedScore(row.expected,text) : {})};
    }
    rows.push(result);
  }
  const summary = {};
  for (const key of methods) {
    const all = rows.map(r => r[key]);
    const positive = all.filter(x => x.f1 !== undefined);
    const negative = all.filter(x => x.f1 === undefined);
    const average = metric => round(sum(positive.map(x=>x[metric])) / positive.length);
    const nonempty = positive.filter(x => x.received).length;
    const exact = positive.filter(x => x.exact).length;
    const rejected = negative.filter(x => !x.received).length;
    summary[key] = {
      positive:positive.length, nonempty, nonemptyRate:round(nonempty/positive.length),
      exact, exactRate:round(exact/positive.length),
      precision:average('precision'), recall:average('recall'), f1:average('f1'),
      negative:negative.length, rejected, rejectionRate:round(rejected/negative.length),
      ...timings(all),
      errors:rows.filter(r=>!r[key].exact).map(r=>r.id),
    };
  }
  return {summary, rows};
}

// Use the digest, exact destination and three quote probes from Edge.
// Record all ledger rows, including those without a cached response.
async function historical() {
  const rows = [];
  for (const [index,row] of ledger.passed.entries()) {
    const file = 'test-results/diag/corpus/' + index + '.json';
    const entry = {index,domain:row.domain};
    rows.push(entry);
    let saved;
    if (live) {
      // Fetch once through ToScan's public network boundary. Neither method
      // can choose which HTTP response to evaluate. Never store live HTML.
      const start = performance.now();
      try {
        saved = await readPublicResource(row.submitted,AbortSignal.timeout(config.limits.documentFetchTimeoutMs),
          config.limits.maxResponseBytes,undefined,true);
      } catch (error) {
        entry.missing = error.code ?? error.name;
        continue;
      } finally {
        entry.fetchMs = performance.now()-start;
      }
    } else {
      if (!existsSync(file)) { entry.missing = 'NO_CACHE'; continue; }
      saved = JSON.parse(readFileSync(file,'utf8'));
      saved.body = Buffer.from(saved.body,'base64');
    }
    entry.inputHash = digest(saved.body);
    let item;
    try {
      item = prepare(index,row.submitted,new Map([[row.submitted,saved]]));
    } catch (error) {
      if (!['EXTERNAL_REDIRECT','NOT_HTML'].includes(error.message)) throw error;
      entry.missing = error.message;
      continue;
    }
    for (const key of methods) {
      const {doc,text,ms,reason,renderRequested} = await measure(item,key,1);
      const paragraphs = doc?.paragraphs.map(p=>normalize(p.text)) ?? [];
      const hits = row.excerpts.map(({quote}) => paragraphs.findIndex(p=>p.includes(normalize(quote))));
      const quotes = new Set(hits.filter(i=>i>=0)).size;
      const urlMatch = doc?.url === row.readerUrl;
      const bodyHash = text ? digest(text) : null;
      const bodyMatch = bodyHash === row.visibleSha256;
      // Diagnostics are separate from scoring. Never accept a newer text or
      // a browser URL in place of the frozen reference to improve the score.
      entry[key] = {reason,renderRequested,nonempty:!!text,urlMatch,bodyMatch,quotes,pass:urlMatch && bodyMatch && quotes===3,ms,
        bodyHash, browserUrlMatch:doc?.url === row.visibleUrl, deferred:!!doc?.hasDeferredText,
        quotePositions:hits.map(i=>i<0 ? null : i+1)};
    }
  }
  const summary = {reference:ledger.date, mode:live ? 'live' : 'cached', total:rows.length,
    missing:rows.filter(r=>r.missing).map(({domain,missing})=>({domain,reason:missing}))};
  for (const key of methods) {
    const available = rows.filter(r=>!r.missing).map(r=>r[key]);
    summary[key] = {available:available.length, nonempty:available.filter(r=>r.nonempty).length,
      bodyMatch:available.filter(r=>r.bodyMatch).length, quotes3:available.filter(r=>r.quotes===3).length,
      strict:available.filter(r=>r.pass).length,
      strictRate:available.length ? round(available.filter(r=>r.pass).length/available.length) : null,
      strictOfAll:round(available.filter(r=>r.pass).length / rows.length), ...timings(available)};
  }
  return {summary,rows};
}

const report = {node:process.version, platform:process.platform, ...(reference && {revision}),
  synthetic:await synthetic(), ...((live || cached) && {historical:await historical()})};
if (flags.includes('--check')) {
  // All first-response cases must pass. Keep the per-page check even if the total improves.
  assert.equal(report.synthetic.rows.length, cases.length);
  const regressions = report.synthetic.rows.filter(row => !row.toscan.exact);
  assert.deepEqual(regressions.map(row => row.id), [], 'offline reader regressions');
}
if (!flags.includes('--json')) {
  delete report.synthetic.rows;
  if (report.historical) delete report.historical.rows;
}
console.log(JSON.stringify(report,(key,value)=>typeof value === 'number' ? round(value) : value,2));
if (report.historical?.summary.missing.length === ledger.passed.length) process.exitCode = 1;
