import type { ExtractedPage } from './extract.ts';

const clean = (s: string) => s.replace(/[\u200B-\u200F\u2060\uFEFF]/gu, '').trim();
const status = /^(?:loading(?: (?:page|content|document|data))?|please wait|just a moment|(?:请稍候|请稍后|请等待)|(?:正在)?(?:页面|内容|数据|正文|协议|条款|文本)?加载(?:中)?|正在载入(?:中)?)[\s…。.！!~～]*$/iu;
const scriptNotice = /^(?:(?:please |you (?:must|need to) )?enable javascript\b|javascript (?:is )?(?:disabled|required)\b|请(?:先)?(?:开启|启用|打开)\s*javascript|您的浏览器(?:不支持|禁用了)\s*javascript)/iu;
const challenge = /^(?:access denied|forbidden|service unavailable|bad gateway|checking your browser|verify (?:that )?you are human|安全验证|访问受限|请求失败|请完成安全验证|请先登录|登录后查看|请登录后(?:查看|重试)|页面加载失败|获取数据失败|暂时无法访问)[\s…。.！!]*$/iu;
const unavailable = /^(?:(?:系统|服务器|服务|网络)(?:暂时)?(?:繁忙|忙碌|异常|不可用)|暂时不可用|(?:server|service) (?:is )?(?:busy|temporarily unavailable))[，,。.!！\s]*(?:请(?:稍后)?(?:再试|重试|刷新(?:页面)?(?:后重试)?)|please try again later)?[。.!！\s]*$/iu;
// Match interface messages as entire lines. A term explaining remedies
// during an outage or login failure is substantive even if it is one line.
const progress = /^(?:正在)?(?:读取|载入|加载|跳转)(?:中)?[\s…。.！!]*$/iu;
const auth = /^(?:请(?:先)?(?:登录|登陆|登入)(?:后|以|再)?(?:查看|继续|访问|重试)(?:此|该|本)?(?:内容|页面|文档|文件)?|(?:单点|扫码|账户|账号|密码|短信|一键)登录|(?:please )?(?:log in|sign in)(?: (?:to (?:continue|read|view|access)|with (?:your )?(?:work )?(?:email|account|password)))?)[\s。.!！]*$/iu;
const verification = /^(?:(?:please )?(?:verify|confirm|prove)(?: that)? you (?:are|['’]re) (?:not a (?:robot|bot)|(?:a )?human)|(?:正在)?(?:进行)?(?:安全|人机|身份)(?:检测|验证|校验)(?:[，, ]*(?:完成|通过)后(?:将)?自动跳转)?|(?:please )?complete (?:the )?(?:security check|captcha))[\s…。.!！]*$/iu;
const failure = /^(?:(?:(?:您|你)(?:正在)?访问的|此|该|本)?(?:分享)?(?:链接|页面|网页|文件)(?:可能)?(?:已|已经)?(?:失效|过期|被删除|不存在)|(?:请求|连接|访问)超时[，,。 ]*(?:请(?:稍后)?(?:重试|再试|刷新))?|(?:the )?(?:server|site|website|service) is (?:temporarily )?(?:under maintenance|unavailable)|you (?:do not|don['’]t) have permission to (?:access|view) (?:this|the) (?:resource|page|document)|(?:40[134]|50[0234])\s*(?:[-:]\s*)?(?:access denied|not found|forbidden|service unavailable|bad gateway|gateway timeout))[\s…。.!！]*$/iu;
const directory = /^(?:(?:用户|法律|相关|全部|服务)?(?:协议|条款|政策|文档)(?:目录|列表|中心|索引|汇总)|(?:policy|agreement|terms|legal) (?:directory|index|center|documents))$/iu;
const copyright = /^(?:©|copyright\s+(?:©|\d{4})|版权所有)/iu;

// Shared by static HTML, browser snapshots and text responses. A single short
// clause may be sufficient. Look for combinations of UI-only lines instead
// of setting a minimum character count for the document.
function hasExtractedProse(page: ExtractedPage) {
  if (page.awaitingPublishedProse || !page.paragraphs.length) return false;
  const title = clean(page.title);
  const labels = new Set(page.links.map(link => clean(link.label)));
  const address = new URL(page.url);
  const policy = /\b(?:privacy|terms|agreement|notice|licen[cs]e|polic(?:y|ies))\b|隐私|条款|服务协议|声明|个人信息|用户协议|使用协议/iu;
  if (!policy.test(title) && !page.paragraphs.some(p => policy.test(p.section ?? ''))) {
    // Login pages and storefronts can have many paragraphs, including the
    // titles of policies in a footer. A document can also live at '/'.
    const entry = /^(?:(?:account )?(?:sign in|log ?in)|登录(?:中心|页面)?|登入|账户登录|用户登录|统一身份认证)(?:\s|[-—|]|$)/iu.test(title) ||
      /\/(?:signin|login|sign-in|log-in)(?:\/|\.|$)/i.test(address.pathname);
    const home = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(address.pathname) && !address.hash;
    // A sign-in page often mentions "our Privacy Policy" in its consent
    // footer. Distinguish that label from a substantive policy paragraph.
    if (entry && page.hasSignInField && !page.paragraphs.some(p =>
      /(?:本(?:隐私政策|协议|声明|条款)|我们(?:会|将|如何)(?:收集|使用|处理)|(?:this|our) (?:privacy policy|agreement) (?:applies|explains|describes|covers|governs)|we (?:may |will )?(?:collect|process|store) (?:your|personal))/iu.test(p.text))) return false;
    if ((entry || (home && labels.size >= 10)) &&
        !page.paragraphs.some(p => p.text.length > 30 &&
          /(?:this|our) (?:privacy (?:policy|notice)|agreement|terms of (?:service|use))|本(?:隐私政策|协议|声明|条款)|我们(?:会|将|如何)(?:收集|使用|处理)/iu.test(p.text))) return false;
  }
  if (page.links.length && page.paragraphs.every(p => labels.has(clean(p.text)) &&
      (directory.test(clean(p.section ?? '')) || directory.test(title)))) return false;
  if (page.paragraphs.every(p => {
    const text = clean(p.text);
    return !text || text === title || status.test(text) || scriptNotice.test(text) || challenge.test(text) || unavailable.test(text) ||
      (text.length <= 128 && (auth.test(text) || verification.test(text) || failure.test(text) || progress.test(text))) ||
      (text.length <= 100 && (copyright.test(text) || labels.has(text) && !p.section && !/[。！？]|[.!?]$/u.test(text)));
  })) return false;
  if (page.paragraphs.length === 1 &&
      /^(?:正文|文本|内容|页面|数据)加载失败[，,。 ]*(?:请刷新(?:页面)?(?:后)?重试|请稍后重试)[。！!]?$/u.test(page.paragraphs[0].text.trim())) return false;
  if (page.paragraphs.length <= 4 && page.paragraphs.some(p => /正在.{0,10}加载/u.test(p.text)) &&
      page.paragraphs.every(p => /^(?:正在.{0,10}加载|请稍(?:后|候)|放松一下吧)[\s~～…。.！!]*$/u.test(p.text.trim()))) return false;
  const shortStatus = /^(?:(?:啊[，, ]*)?发生了一个错误[，, ]*(?:我们会尽快修复该问题|请稍后再试)[！!。]?|(?:对不起[，, ]*)?连接需要一些时间[。…]*|(?:already (?:a subscriber|a member|registered)\?\s*)?sign in|log in)$/iu;
  if (page.paragraphs.length <= 2 && shortStatus.test(page.paragraphs.map(p => p.text.trim()).join(' '))) return false;
  if (page.paragraphs.length === 1 && /^(?:we|this (?:site|website)) (?:use|uses) cookies\b/i.test(page.paragraphs[0].text) &&
      /learn more about our (?:privacy|cookie) policy\s*[.!]?$/i.test(page.paragraphs[0].text.trim()) &&
      page.links.some(link => /(?:privacy|cookie) policy/i.test(link.label))) return false;
  if (page.links.length >= 2) {
    const chrome = /^(?:©\s|(?:sign in|log in|登录|登入)$)/iu;
    if (page.paragraphs.every(p => !p.section && (labels.has(p.text.trim()) || chrome.test(p.text.trim())))) return false;
  }
  const networkNotice = /^(?:当前)?网络(?:异常|错误|出现了?(?:一些)?问题)[，,。 ]*(?:请稍后(?:再试|重试))?[。.!！]?$/u;
  if (page.paragraphs.length === 1 && networkNotice.test(page.paragraphs[0].text.trim())) return false;
  if (page.paragraphs.every(p => /^(?:下载|下載|download)$/iu.test(p.text.trim()))) return false;
  if (page.paragraphs.length === 1 && /^(?:选择版本|select (?:a )?version)\s*[:：]?$/iu.test(page.paragraphs[0].text.trim())) return false;
  const shortError = /^(?:(?:很抱歉|对不起)[！!，, ]*)?(?:您(?:浏览|访问)的)?(?:网页|页面)(?:不存在|已删除)|^(?:404\s*[-:：]?\s*)?page not found\b/iu;
  if (page.paragraphs.length <= 6 && page.paragraphs.every(p => p.text.length < 100) &&
      [page.title, ...page.paragraphs.map(p => p.text)].some(text => shortError.test(text))) return false;
  return true;
}

export interface BodyAssessment {
  state: 'readable' | 'needs-render' | 'unavailable';
  reason: 'PROSE_FOUND' | 'EMPTY_CONTENT_ROOT' | 'TITLE_PLACEHOLDER' | 'AWAITING_PROSE' | 'NO_PROSE' | 'DEFERRED_CONTENT';
  hasProse: boolean;
}

/** A static suspicion asks for confirmation; a rendered placeholder is not prose. */
export function assessBody(page: ExtractedPage, rendered = false): BodyAssessment {
  const signals = page.contentSignals;
  let reason: BodyAssessment['reason'] | undefined;
  if (signals?.emptyContentRoot && signals.hasExecutableScripts) reason = 'EMPTY_CONTENT_ROOT';
  else if (signals?.titleOnly && (signals.hasExecutableScripts || signals.visibilityUncertain || rendered)) reason = 'TITLE_PLACEHOLDER';
  else if (page.awaitingPublishedProse) reason = 'AWAITING_PROSE';
  else if (!hasExtractedProse(page)) reason = 'NO_PROSE';
  if (reason) return { state: rendered ? 'unavailable' : 'needs-render', reason, hasProse: false };
  if (page.hasDeferredText || (!rendered && page.hasUrlSelectedPanels)) {
    return { state: 'needs-render', reason: 'DEFERRED_CONTENT', hasProse: true };
  }
  return { state: 'readable', reason: 'PROSE_FOUND', hasProse: true };
}

export function hasBody(page: ExtractedPage) { return assessBody(page).hasProse; }
