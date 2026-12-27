import type { AnalysisInput, Material, ReadResult } from '../analysis/contracts.ts';
import type { AnswerResponse } from '../contracts.ts';
import { modelUrl, redactContent, redactMetadata } from './privacy.ts';
import config from '../../config/default.json' with { type: 'json' };

// The reader owns the original URLs. Expose only short-lived candidate IDs
// and a display URL to the analyzer. Never mutate citation snapshots.
const cost = (value: unknown) => JSON.stringify(JSON.stringify(value)).length;
function priority(label: string) {
  if (/SDK|合作方|共享|权限|接收方|第三方|清单|recipients|permissions/iu.test(label)) return 2;
  return Number(/隐私|协议|条款|保护|声明|授权|privacy|terms|agreement/iu.test(label));
}

export function historyAnswer(answer: AnswerResponse): AnswerResponse {
  return {
    analysisId: '', // internal record ID is not evidence
    findings: answer.findings.map(f => ({ ...f, text: redactMetadata(f.text) })),
    citations: answer.citations.map(c => ({ ...c, quote: redactMetadata(c.quote) })),
    sources: answer.sources.map(s => ({ id: s.id, url: modelUrl(s.url), title: redactMetadata(s.title) })),
    gaps: answer.gaps.map(g => 'url' in g ? { ...g, url: modelUrl(g.url) } :
      'detail' in g ? { ...g, detail: redactMetadata(g.detail) } : g),
  };
}

export function modelInput(raw: AnalysisInput, limit = config.analysis.maxInputChars) {
  const history: AnalysisInput['history'] = [];
  let available = Math.floor(limit * 0.16);
  for (let i = raw.history.length - 1; i >= 0; i--) {
    available -= cost(raw.history[i]);
    if (available < 0) break;
    history.unshift(raw.history[i]);
  }
  const historyOmitted = raw.history.length - history.length;
  const size = new Set([...raw.knownMaterials, ...raw.seedResults.flatMap(r => r.ok ? [r.material] : [])]).size;
  const projected = new Map<string, Material>();
  const exposed = new Set<string>();
  const bodyRedactions: Record<string, number> = {};
  const stats = { historyOmitted, candidatesOmitted: 0, bodyRedactions };
  function clean(text: string) {
    const result = redactContent(text);
    for (const [kind, n] of Object.entries(result.counts)) bodyRedactions[kind] = (bodyRedactions[kind] ?? 0) + n;
    return result.text;
  }
  let budget = Math.floor(limit * 0.18 / Math.max(size, 1));
  function project(material: Material): Material {
    const { document, candidates } = material;
    const cached = projected.get(document.id);
    if (cached) return cached;
    let remaining = budget;
    const links = [...candidates].sort((a, b) => priority(b.label) - priority(a.label));
    const kept = [];
    for (const c of links) {
      const link = { id: c.id, label: redactMetadata(c.label), url: modelUrl(c.url) };
      const chars = cost(link) + 1;
      if (chars > remaining) continue;
      remaining -= chars;
      kept.push(link);
      exposed.add(c.id);
    }
    const omitted = candidates.length - kept.length;
    stats.candidatesOmitted += omitted;
    const view: Material = {
      document: { ...document, url: modelUrl(document.url), title: redactMetadata(document.title),
        paragraphs: document.paragraphs.map(p => ({ ...p,
          section: p.section && clean(p.section), text: clean(p.text),
        })) },
      candidates: kept, ...(omitted && { candidatesOmitted: omitted }),
    };
    projected.set(document.id, view);
    return view;
  }
  function result(r: ReadResult): ReadResult {
    return r.ok ? { ok: true, material: project(r.material) } : { ...r, url: modelUrl(r.url) };
  }
  const input: AnalysisInput = {
    question: raw.question, history, ...(historyOmitted && { historyOmitted }),
    knownMaterials: raw.knownMaterials.map(project),
    seedResults: raw.seedResults.map(result),
    ...(raw.relatedFailures?.length && { relatedFailures: raw.relatedFailures.map(r => ({ ...r, url: modelUrl(r.url) })) }),
  };
  // Related tool results share the remainder with existing evidence.
  budget = Math.floor(limit * 0.03);
  return { input, exposed, projected, result, stats };
}
