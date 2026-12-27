import type { AnalysisReceipt, CitationRef, Gap } from '../contracts.ts';
import type { DraftAnswer, Material } from '../analysis/contracts.ts';
import type { TransferLog } from '../model-transfer.ts';

// Detect high-confidence reversals of a stated permission. Unknown, mixed
// and qualified language is not proof of either polarity. This is not NLI.
const actions = [
  /退款|退费|退还(?:款项|费用)|\brefunds?\b/iu,
  /商用|商业(?:使用|用途|目的)|\bcommercial use\b/iu,
  /注销(?:账号|账户|帐号)?|\bclose (?:your |the )?account\b/iu,
  /转让(?:账号|账户|帐号)|\btransfer (?:your |the )?account\b/iu,
  /自动续费|自动续订|\bauto(?:matic)?[ -]?renew(?:al)?\b/iu,
  /(?:向第三方)?共享(?:您|你|用户)?的?(?:个人)?(?:信息|数据)|\bshar(?:e|ing) (?:personal |your )?(?:data|information)\b/iu,
];
const negative = /(?:不(?:予|得|能|可(?:以)?|允许|支持|接受|提供|会|再|予以|享有|适用)|禁止|严禁|无权|无法|拒绝|不得擅自|一律不|不)[\s]*(?:(?:申请|办理|使用|用于|进行|发起|请求|开启|提供|获得|向第三方|将作品用于|全额|部分)\s*){0,3}$/iu;
const positive = /(?:允许|可以|可|有权|支持|提供|接受|同意|能够|能|将会|会)[\s]*(?:(?:申请|办理|使用|用于|进行|发起|请求|开启|提供|获得|向第三方|将作品用于|全额|部分)\s*){0,3}$/iu;

function polarity(text: string, action: RegExp) {
  const values = new Set<number>();
  for (const clause of text.split(/[。！？!?\n；;，,]|(?<!\d)\.(?!\d)/u)) {
    const hit = action.exec(clause);
    if (!hit) continue;
    const prefix = clause.slice(0, hit.index).trimEnd();
    const suffix = clause.slice(hit.index + hit[0].length).trimStart();
    if (/并非|不是不|不代表|并不意味着|不一定|不保证|未明确|无法确认|是否|能否|不得拒绝|不排除|未说明|不确定|可能|除非|如果|仅限|未经|not necessarily|unsure|unclear|whether/iu.test(clause)) continue;
    if (negative.test(prefix) || /^(?:不被允许|不受支持|被禁止)/u.test(suffix) ||
        /\b(?:no|cannot|can['’]t|not|prohibited from|not allowed to)(?: (?:get|obtain|request|receive|issue|a|any|use|for)){0,4}$/iu.test(prefix) ||
        /^(?:(?:is|are) )?(?:not (?:allowed|permitted|available|supported)|prohibited|forbidden)\b/iu.test(suffix)) {
      values.add(-1);
    } else if (positive.test(prefix) || /^(?:是)?(?:被允许|可用)/u.test(suffix) ||
        /\b(?:can|may|allowed to)(?: (?:get|obtain|request|receive|issue|a|any|use|for)){0,4}$/iu.test(prefix) ||
        /^(?:(?:is|are) )?(?:allowed|permitted|available|supported)\b/iu.test(suffix)) {
      values.add(1);
    }
  }
  return values.size === 1 ? [...values][0] : 0;
}

export function directConflict(claim: string, evidence: string[], question = '') {
  // “简答：不可以。” refers to the single named action in a simple
  // question. Do not interpret a bare yes/no for a compound question.
  const short = claim.match(/^(?:简答[：:]\s*)?(可以|允许|支持|不可以|不能|禁止|不支持|不允许|不可)[。.!！]?$/u);
  const single = short && !/不|禁止|不得|拒绝|不能/iu.test(question) &&
    actions.filter(a => a.test(question)).length === 1;
  for (const action of actions) {
    const finding = single && action.test(question) ? (/^(?:不|禁止)/u.test(short[1]) ? -1 : 1) : polarity(claim, action);
    if (finding && polarity(evidence.join('\n'), action) === -finding) return true;
  }
  return false;
}

// A duration is compared only for unambiguous fixed retention periods.
// A bound, multiple subjects with different periods, or unit conversion
// needs interpretation and cannot be decided by simple number equality.
function retention(text: string) {
  if (/至少|至多|最多|不超过|不少于|不低于|最长|最短|大约|约为|可能|到期|例外|除非|或|[-–~～]|[0-9]\s*至|[0-9]\s*到/u.test(text)) return;
  const matches = [...text.matchAll(/(?:保留|留存|保存|存储)(?:期限|期|时间)?(?:为|是|共|：|:)?\s*(\d{1,6})\s*(个工作日|工作日|自然日|小时|个月|天|日|年)/gu)];
  if (matches.length !== 1) return;
  const [, amount, unit] = matches[0];
  return { amount: Number(amount), unit: unit.replace(/^个工作日$/u,'工作日').replace(/^(?:自然)?日$/u,'天') };
}

export function unsupportedClaim(claim: string, evidence: string[]) {
  if (/不代表|不等于|不意味着|未说明|未明确|不能|无法|尚不|不确定|可能|是否|并非|并不|不会|没有|并未|不保证|否认/u.test(claim)) return false;
  const source = [...new Set(evidence)].join('\n');
  const stated = retention(claim);
  const cited = stated && retention(source);
  if (stated && cited && stated.unit === cited.unit && stated.amount !== cited.amount) return true;
  if (/停止(?:新增|继续|进一步)?(?:收集|采集|处理)|不再(?:收集|采集)/u.test(source) &&
      !/删除|清除|擦除|销毁/u.test(source) &&
      /(?:全部|一律|立即|自动|彻底|永久|将会?|已被)(?:被)?(?:删除|清除|销毁)|删除(?:所有|全部|历史|已收集)/u.test(claim)) return true;
  return /(?:无条件|任何情况|所有(?:用户|订单)|一律|随时).{0,15}(?:退款|退费|商用|转让|注销)/u.test(claim) &&
    !/(?:无条件|任何情况|一律|随时)/u.test(source) &&
    /(?:仅限|只有|仅在|须先|必须先|除非|方可|才可)/u.test(source) &&
    actions.some(action => action.test(claim) && action.test(source));
}

// Preserve the surrounding sentence. In particular “允许退款” is also a
// substring of “不允许退款”. Only evidence containing the quote is used.
function context(text: string, quote: string) {
  const parts = text.split(/[。！？!?\n；;]|(?<!\d)\.(?!\d)/u);
  const needle = quote.replace(/[。！？!?\n；;.]+$/u, '').trim();
  const matches = needle && parts.filter(part => part.includes(needle));
  return matches && matches.length ? matches.join('\n') : quote;
}

type Reason = keyof AnalysisReceipt['rejectedFindings'];
type Finding = DraftAnswer['findings'][number];

export function evidenceReview(originals: Map<string, Material>, projected: Map<string, Material>, log: TransferLog, question: string) {
  const rejected: AnalysisReceipt['rejectedFindings'] = {
    invalidCitation: 0, outOfScope: 0, contradiction: 0, unsupportedClaim: 0, protectedText: 0,
  };
  // Only use explicit document titles, never infer platform identity from
  // a CDN host. A title mentioned in the quoted passage is also admissible.
  const names = new Map<string, Set<string>>();
  for (const [id, { document }] of originals) {
    const name = document.title.trim().replace(/^[《「]|[》」]$/gu, '')
      .replace(/[\s·-]*(?:用户服务协议|用户协议|服务协议|服务条款|隐私政策|隐私声明|使用条款|隐私保护政策)$/u, '').trim();
    if (name === document.title.trim() && !/(?:平台|公司|网站|商城|音乐|社区)$/u.test(name)) continue;
    if (name.length < 2 || name.length > 30 || /^(?:用户|个人|平台|本平台|本站|通用|关于|在线|软件|服务|使用|协议|隐私|会员|网站|公司|客户端|应用|隐私保护|账户|条款|隐私条款|privacy|terms|terms of service|privacy policy)$/iu.test(name)) continue;
    const ids = names.get(name) ?? new Set<string>();
    ids.add(id);
    names.set(name, ids);
  }
  function inspect(ref: CitationRef, evidence: string[]): Reason | undefined {
    const { documentId, paragraphId, quote } = ref;
    const raw = originals.get(documentId)?.document;
    if (!raw || !quote.trim()) return 'invalidCitation';
    const visible = projected.get(documentId)?.document;
    if (!visible) return 'outOfScope';
    const p = visible.paragraphs.find(p => p.id === paragraphId);
    const source = raw.paragraphs.find(p => p.id === paragraphId);
    if (!source || !p) return 'invalidCitation';
    if (!source.text.includes(quote) || !p.text.includes(quote)) {
      if (p.text !== source.text && (p.text.includes(quote) || source.text.includes(quote))) return 'protectedText';
      return 'invalidCitation';
    }
    if (!log.includesQuote(documentId, paragraphId, p.text, quote)) return 'outOfScope';
    evidence.push(context(p.text, quote));
  }
  function check(finding: Finding): Reason | undefined {
    if (!finding.citations.length) return 'invalidCitation';
    const evidence: string[] = [];
    for (const ref of finding.citations) {
      const reason = inspect(ref, evidence);
      if (reason) return reason;
    }
    for (const [name, ids] of names) {
      if (finding.text.includes(name) && !finding.citations.some(c => ids.has(c.documentId)) &&
          !evidence.some(t => t.includes(name)) && !finding.citations.some(c => originals.get(c.documentId)?.document.title.includes(name)))
        return 'outOfScope';
    }
    if (directConflict(finding.text, evidence, question)) return 'contradiction';
    if (unsupportedClaim(finding.text, evidence)) return 'unsupportedClaim';
  }
  function accept(finding: Finding, gaps: Gap[]) {
    const reason = check(finding);
    if (!reason) return true;
    rejected[reason]++;
    if (reason === 'invalidCitation') gaps.push({ code: 'CITATION_INVALID' });
    if (reason === 'contradiction') gaps.push({ code: 'AMBIGUOUS_CLAUSE', detail: '判断与引用条款的许可或禁止表述相反，已移除该判断，请核对原文。' });
    if (reason === 'unsupportedClaim') gaps.push({ code: 'MISSING_CLAUSE', detail: '引用未能支持所述的适用条件、处理方式或期限，已移除该判断。' });
    if (reason === 'outOfScope') gaps.push({ code: 'MISSING_CLAUSE', detail: '引用不在本次可用的证据范围内，无法确认该判断。' });
    if (reason === 'protectedText') gaps.push({ code: 'MISSING_CLAUSE', detail: '引用跨越脱敏内容，无法逐字核实，请查看原文。' });
    return false;
  }
  return { accept, rejected };
}
