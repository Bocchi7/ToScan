// One fixed set, one initial public response per URL, no auth, HTML retention, browser or model.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parse} from 'parse5';
import {readPublicResource} from '../src/server/public-web.ts';
import {createPageReader} from '../src/server/page-reader.ts';
import {extractPage} from '../src/server/extract.ts';
import config from '../config/default.json' with {type:'json'};
import cases from '../tests/reader-independent/cases.json' with {type:'json'};
import frozen from '../tests/reader-independent/frozen.json' with {type:'json'};

const args = process.argv.slice(2);
assert(args.every(flag=>['--live','--policy-dns'].includes(flag)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceHash = path => hash(fs.readFileSync(new URL(path,import.meta.url),'utf8').replace(/\r\n/g,'\n'));
for (const [file,digest] of Object.entries(frozen)) assert.equal(sourceHash(file),digest,file);
const hosts = cases.public.map(x=>new URL(x.url).hostname);
assert.equal(new Set(hosts.map(h=>h.split('.').slice(-2).join('.'))).size,hosts.length);
assert.equal(new Set(cases.synthetic.map(c=>c.id)).size,cases.synthetic.length);
if(args.includes('--policy-dns')) process.env.TOSCAN_PUBLIC_DNS_HOSTS = hosts.join(',');
const normalize = text=>text.normalize('NFC').replace(/\s/gu,'');
const body = doc => {
  let section;
  return normalize(doc.paragraphs.map(p=>{
    const prefix = p.section && p.section!==section ? p.section : '';
    section = p.section;
    return prefix+p.text;
  }).join(''));
};

// A reference independent of production rules, not a human-verified transcript.
// Require the expected page type before grading. Pick 3 distinct long source blocks.
function probes(html,row) {
  const tree=parse(html);
  const excluded=new Set('head nav header footer script noscript template svg canvas style aside'.split(' '));
  const block=new Set('p li dd blockquote td'.split(' '));
  let password=false;
  const blocks=[];
  function collect(node) {
    if (excluded.has(node.tagName) || node.attrs?.some(a=>a.name==='hidden' || (a.name==='aria-hidden' && a.value==='true'))) return '';
    if(node.tagName==='input' && node.attrs.some(a=>a.name==='type' && a.value.toLowerCase()==='password')) password=true;
    if(node.nodeName==='#text')return node.value;
    const text=(node.childNodes??[]).map(collect).join(' ');
    if(block.has(node.tagName) && normalize(text).length>=48) blocks.push(normalize(text));
    return text;
  }
  const visible=normalize(collect(tree)).toLowerCase();
  if(row.kind==='login')return password && /login|signin|登录|登入/.test(visible)?[]:null;
  if(!row.anchors.every(a=>visible.includes(normalize(a).toLowerCase())))return null;
  const unique=[...new Set(blocks)];
  if(unique.length<3)return null;
  return [unique[0],unique[Math.floor(unique.length/2)],unique.at(-1)].map(t=>t.slice(0,36));
}

async function run(row) {
  const synthetic='html' in row;
  const kind=synthetic?(row.expected===null?'reject':'exact'):row.kind;
  const url=synthetic?'https://unused.example/terms':row.url;
  const result={id:row.id??url,kind};
  let resource;
  if(synthetic)resource={url,contentType:'text/html',body:Buffer.from(row.html)};
  else {
    try {
      resource=await readPublicResource(url,AbortSignal.timeout(5000),config.limits.maxResponseBytes,undefined,true,true);
    }catch(e){return {...result,status:'fetch_failed',reason:e.code??e.name};}
    result.inputHash=hash(resource.body);
    if(!/^text\/html\b/i.test(resource.contentType))return {...result,status:'unverified',reason:'not_html'};
  }
  let html;
  try{html=new TextDecoder('utf-8',{fatal:true}).decode(resource.body);}
  catch{return {...result,status:'unverified',reason:'encoding'};}
  const targets=synthetic?[]:probes(html,row);
  if(targets===null)return {...result,status:'unverified',reason:'insufficient_source_evidence'};
  if(extractPage(html,resource.url).publishedDestination)return {...result,status:'unverified',reason:'cross_origin_navigation'};
  let renderRequested=false;
  const reader=createPageReader(async address=>{
    if(address!==url)throw Error('NO_FOLLOWUP');
    return resource;
  });
  let actual='';
  try{actual=body(await reader(url,AbortSignal.timeout(3000),()=>{renderRequested=true;return false;}));}
  catch(e){
    if(!['TEXT_UNAVAILABLE','POLICY_INDEX','POLICY_REDIRECTED'].includes(e.code)){
      return {...result,status:'reader_error',reason:e.message==='NO_FOLLOWUP'?'no_followup':e.code??e.name};
    }
    result.reason=e.code;
  }
  const hits=targets.filter(t=>actual.includes(t)).length;
  const pass=kind==='login'||kind==='reject'?!actual:kind==='exact'?actual===normalize(row.expected):hits===3;
  return {...result,status:pass?'pass':'fail',nonempty:!!actual,renderRequested,...(targets.length?{hits}:{})};
}

const rows=[];
for(const row of cases.synthetic)rows.push(await run(row));
if(args.includes('--live'))for(const row of cases.public)rows.push(await run(row));
const summary={};
for(const kind of new Set(rows.map(r=>r.kind))){
  const group=rows.filter(r=>r.kind===kind);
  const counts={total:group.length};
  for(const key of ['pass','fail','reader_error','unverified','fetch_failed'])counts[key]=group.filter(r=>r.status===key).length;
  summary[kind]=counts;
}
console.log(JSON.stringify({node:process.version,flags:args,frozen,summary,rows},null,2));
