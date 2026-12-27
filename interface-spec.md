# 首版分工与接口规格

依据开题文档的三人分工，以及已确定的独立网页、浏览器扩展和小范围内测方案。首版采用 TypeScript。网页和扩展由 Alice 维护，分析模块由 Bob 维护，Fastify 服务由 Carol 维护。Bob 的模块在服务进程内运行，跨模块接口通过共享类型约定。

## 后端隐私与证据接口

以下为增量接口。原有提交和追问仍须显式提供 `consentToModel: true`。网页和扩展可以独立接入，不必改动原来的引用定位。

| 请求或字段 | 约定 |
| --- | --- |
| `GET /api/privacy` | 说明预览、网页读取、模型数据范围、脱敏局限、会话留存和默认空闲有效期。 |
| `POST /api/privacy/preview` | 输入 `{"question":"邮箱 demo@example.org 会被共享吗？"}`，返回 `{"text":"邮箱 【邮箱】 会被共享吗？","counts":{"email":1}}`。仅返回命中的类别及次数。原问题会到达本后端，接口不建会话、不抓网页、不调模型。 |
| `answer.receipt` | 每个成功的分析或追问响应附本次 HTTP 请求的记录。预览可不调用，正式分析会独立执行相同规则。 |
| `receipt.selected` 和 `receipt.related` | 按本次涉及的不同原始 URL 统计。requested = read + failed + skipped，reused 是 read 中复用旧快照的数量。related 只包含实际尝试或被预算跳过的补查，不统计页面上所有链接。 |
| `receipt.documents[]` | 按文档 ID 去重。scope 取 selected、related、previous。source 区分 backend 和 browser。readAt 为后端取得正文或接收浏览器补读的时间，sha256 对段落数组 JSON 的 UTF-8 字节计算，供核对快照一致性，不能证明网站真实性。 |
| `paragraphs / inputParagraphs / citedParagraphs` | 已获得的段落数、本次 SDK 请求正文中出现的不同段落 ID 数、通过逐字验证的不同引用段落数。包括工具返回的正文。历史引用与搜索片段不计入正文。未观测到请求体时 inputParagraphs 为 null。 |
| `redactions / historyOmitted / candidatesOmitted` | 当前问题的规则命中次数，省略的旧对话轮数和候选链接数。候选保留原 ID，未曝光的 ID 不允许工具读取。 |
| `receipt.transfers[]` | 一次 SDK fetch 尝试对应一项，包括服务 origin、模型名、序列化请求体字节数、问题字符数、历史轮数、工具消息、搜索片段数和各文档段落数。状态为 pending、http-ok、http-error 或 transport-error。网络成功不代表模型结论正确。 |
| `error.transfers` | 失败或浏览器补读暂停前若已有模型尝试则一并返回。409 暂停和恢复分别记账，界面应依次保留，避免只展示最后一次。 |

展示建议为“已读取 1 份主协议，2 份附件中读到 1 份。快照共 3 段，模型请求中包含 3 段，最终引用 1 段”。不要将任何比率标成回答可信度。若读不到附件，可显示“未能核实第三方名单”。无法观测请求时显示“未记录到模型请求体”。

查询参数和片段在模型视图移除。网页读取、同意后的补读、用户自己的来源链接和快照保留原地址。完整原文可含个人信息，脱敏无法覆盖任意路径、自由文本或图片。接口使用 no-store，回执不保存问题原文、凭证或引文。模型服务商可能独立保存请求。浏览器授权、原文访问和清除仍按原会话规则执行。

### 追问与证据适用范围

- 改变链接集合会默认切换证据范围，同时隔离旧的模型历史和工具候选。没有新链接时继续当前范围。当前链接全部读取失败时不调用模型，下次无链接追问也不会回退到旧平台。用户仍可通过原会话查看旧快照。
- 指定 `evidenceScope: "selected"` 仅使用本次选择与其关联材料，必须提供链接。指定 `"compare"` 或在问题中明确提出与上一份比较时允许引入此前的活动材料。“只看”或“不要比较”等限制优先。回执 `evidenceScope` 标明 selected、compare 或 continue，`documents[].inScope` 标明可引用的材料。
- `bodyRedactions` 单独统计模型副本中段落正文及章节标题的替换次数，可能包含最终因超出预算而省略的段落。原文和模型可见副本都要能定位逐字引文，跨越替换占位符的引文会被剔除。观测到 SDK 请求时还核对对应段落或搜索片段是否出现。
- `rejectedFindings` 按判断计数。invalidCitation 表示无有效引文，outOfScope 表示范围或来源不符，contradiction 表示许可与禁止方向相反，unsupportedClaim 表示部分明确的条件、期限或处理动作得不到支持，protectedText 表示引文跨越脱敏内容。每条被剔除的判断按首个原因计一次，在 gaps 中返回可显示的提示。检查仅覆盖部分明确模式，不能替代对适用条件的人工复核。

## 分工边界

| 负责人 | 独立交付 | 依赖和验收方式 |
| --- | --- | --- |
| Alice | Chrome/Edge 扩展的当前页链接发现、勾选和跳转。网页的导入与手动输入、分析结果、原文定位、追问、清除对话及反馈表入口。 | 用模拟 HTTP 响应验证完整交互。扩展和网页通过 URL 约定对接。 |
| Bob | 问题理解、相关条款查找、候选链接选择、模型调用、条件与例外解释、引文选择，以及答案质量评估。 | 用固定协议材料和模拟 `readRelated` 验证分析。模型适配器支持注入测试替身。 |
| Carol | 浏览器会话、HTTP API、网页读取和渲染、正文及链接提取、材料编号、读取限制、答案结构与引文原文校验，以及内测部署。 | 用模拟分析模块验证 API、链接限制、来源定位、会话和错误处理。 |

Carol 维护共享接口类型和联调样例。Alice 和 Bob 各自维护本模块的模拟实现，三人用同一份协议样例联调。调整字段或行为时同步更新类型和样例，并请受影响的接口使用方确认。

## 扩展 → 网页

- 使用网页根路径的片段 `/#v=1&url=…&url=…`。扩展用 `URLSearchParams.append('url', value)` 编码，按勾选顺序传递完整 URL。接收端用 `getAll('url')` 读取，保留协议 URL 自带的查询参数和片段，以支持散列路由。导入和手动输入的链接在提交分析时由服务按同一配置校验。
- 网页读取片段后用 `history.replaceState` 清除跳转参数，将导入的链接填入可编辑表单。导入和手动输入用同一表单。未知版本或非法参数在页面上提示，并允许手动输入。点击提交时才把链接交给 API。
- 扩展仅传链接。扫描范围、链接排序和标签由 Alice 在扩展内维护。后台读取和正文抽取统一由 Carol 的服务实现。

## 网页 → 服务

所有接口同源。用户可直接发起分析，服务复用有效的浏览器会话。没有有效会话时，服务在分析成功后自动建立会话，并在响应中设置 `HttpOnly`、`SameSite=Lax` 的 Cookie，HTTPS 部署时启用 `Secure`。追问、回查和删除通过该 Cookie 校验记录归属。达到配置的会话闲置期限后清除整组会话数据。分析接口在一轮处理结束后返回 JSON，网页在此期间显示等待状态。

| 接口 | 请求 JSON | 成功响应 |
| --- | --- | --- |
| `POST /api/analyses` | `{ "urls": ["…"], "question": "…", "consentToModel": true }` | `201`，`AnswerResponse`。返回追问和回查需要的 `analysisId`，新建会话时同时设置 Cookie。 |
| `POST /api/analyses/:analysisId/messages` | `{ "question": "…", "additionalUrls": ["…"], "consentToModel": true }` | `200`，`AnswerResponse`。`additionalUrls` 可省略，服务加载此前材料与对话。 |
| `GET /api/analyses/:analysisId/documents/:documentId` |  | `200`，`DocumentSnapshot`。网页加载正文并定位引文的 `paragraphId`。 |
| `DELETE /api/analyses/:analysisId` |  | `204`，清除该对话及其材料快照。 |

初问的 URL 列表必填且非空，追问可追加链接。URL 必须是绝对的 HTTP(S) 地址，禁止包含用户名或密码。问题去掉首尾空白后须非空。网页校验必填项和格式，并展示模型发送说明。服务端再次校验，并按配置检查初问与追问的链接数量、单个 URL 的长度和问题长度。

后端按配置执行分析时限。同一对话的追问串行处理，处理中收到新的追问时返回 `ANALYSIS_BUSY`。超时或服务错误时保留此前已提交的对话，删除对话时中止其在途处理。

```ts
export interface CreateAnalysisRequest {
  urls: string[];
  question: string;
  consentToModel: true;
}

export interface FollowUpRequest {
  question: string;
  additionalUrls?: string[];
  consentToModel: true;
}

export interface ErrorResponse {
  error: {
    code:
      | 'INVALID_INPUT' | 'NOT_FOUND'
      | 'ANALYSIS_BUSY' | 'ANALYSIS_FAILED' | 'ANALYSIS_TIMEOUT';
  };
}

export type Section = 'conditions' | 'platformRights' | 'impact' | 'choices';

export interface Source {
  id: string;
  title: string;
  url: string;
}

export interface Paragraph {
  id: string;
  section: string | null;
  text: string;
}

export interface DocumentSnapshot extends Source {
  paragraphs: Paragraph[];
}

export interface CitationRef {
  documentId: string;
  paragraphId: string;
  quote: string;
}

export interface Citation extends CitationRef {
  id: string;
}

export interface Finding {
  section: Section;
  text: string;
  citationIds: string[];
}

export type ReadFailureCode =
  | 'BLOCKED_URL' | 'LOGIN_REQUIRED' | 'FETCH_FAILED' | 'TEXT_UNAVAILABLE';

export type Gap =
  | { code: ReadFailureCode; url: string }
  | { code: 'MISSING_CLAUSE' | 'AMBIGUOUS_CLAUSE' | 'CONFLICTING_SOURCES'; detail: string }
  | { code: 'BUDGET_EXHAUSTED' | 'CITATION_INVALID' };

export interface AnswerResponse {
  analysisId: string;
  findings: Finding[];
  citations: Citation[];
  sources: Source[];
  gaps: Gap[];
}
```

- `findings` 为本轮答案，每条对应一个展示区域并引用至少一个 `citationId`。每条引文都可以找到对应的 `source` 和快照段落。`sources` 列出本轮引用所用的文档。来源 URL 为服务实际读取的最终地址，文档和段落 ID 在同一对话中稳定。原文定位使用服务保留的提取快照，外部来源链接用于打开原网页。
- 有材料缺失或部分判断无法给出时仍返回成功响应，`gaps` 带上原因，`findings` 可以为空。Alice 将 `gaps` 展示为待确认事项，可按 `code` 显示固定文案，涉及补充材料时同时展示地址或 `detail`。全部当前及历史材料均无法使用时由服务组装此响应。
- 请求失败统一返回 `{ "error": { "code": "…" } }`。`400 INVALID_INPUT` 表示字段无效、输入超出配置限制或模型发送确认无效，`404 NOT_FOUND` 表示资源不存在或当前浏览器无法访问该资源，`409 ANALYSIS_BUSY` 表示该对话仍在处理，`502 ANALYSIS_FAILED` 表示本轮模型调用或输出失败，`504 ANALYSIS_TIMEOUT` 表示本轮超时。网页保留问题草稿。对话无法访问时，提示用户可重新发起分析。

## 服务 → 分析模块

Carol 调用 Bob 导出的 `analyze(input, tools)`。服务先读取用户提交的种子链接，再传入读取结果、已保存的材料和先前对话。分析模块可继续读取自己筛出的关联链接，返回解释和候选引文。服务完成最终校验、组装响应和会话保存。

```ts
export interface Candidate {
  id: string;
  url: string;
  label: string;
}

export interface Material {
  document: DocumentSnapshot;
  candidates: Candidate[];
}

export type ReadResult =
  | { ok: true; material: Material }
  | { ok: false; url: string; code: ReadFailureCode };

export type RelatedResult =
  | { candidateId: string; result: ReadResult }
  | { candidateId: string; code: 'UNKNOWN_CANDIDATE' | 'BUDGET_EXHAUSTED' };

export interface AnalysisInput {
  question: string;
  history: Array<{ question: string; answer: AnswerResponse }>;
  knownMaterials: Material[];
  seedResults: ReadResult[];
}

export interface AnalysisTools {
  signal: AbortSignal;
  readRelated(candidateIds: string[]): Promise<RelatedResult[]>;
}

export interface DraftAnswer {
  findings: Array<{ section: Section; text: string; citations: CitationRef[] }>;
  gaps: Array<{ code: 'MISSING_CLAUSE' | 'AMBIGUOUS_CLAUSE' | 'CONFLICTING_SOURCES'; detail: string }>;
}

export type Analyze = (input: AnalysisInput, tools: AnalysisTools) => Promise<DraftAnswer>;
```

- Carol 对所有文档请求、重定向和浏览器子请求执行公开地址校验。种子链接与关联链接共用读取器，先尝试 HTML，正文抽取失败时用隔离 Chromium。读取超时、响应大小和渲染尝试限制由配置控制。同一对话内复用文档首次成功取得的快照。
- `readRelated` 接受服务已分配给当前对话的候选 ID，按传入顺序返回结果。每轮可传多个 ID，Bob 可用已返回的材料选择后续候选。Carol 按服务端配置执行每次提交的补查轮次和新 URL 读取额度，包含种子链接、关联链接及失败读取，缓存命中不占读取额度。候选 ID 无法解析时返回 `UNKNOWN_CANDIDATE`，耗尽轮次或 URL 额度时返回 `BUDGET_EXHAUSTED`。
- Bob 负责判断引文是否支持结论，包括例外和适用条件。Carol 逐条核验文档归属、段落 ID 和引句。`quote` 必须是所指 `Paragraph.text` 的非空连续子串，以双方收到的同一快照为准。若一项判断无引用或存在无效引用，服务移除该判断及其未被使用的引用，并记录 `CITATION_INVALID`。服务合并实际读取失败、额度不足和 Bob 返回的待确认事项。读取结果、经校验的答案和本轮提问随成功响应一起保存，调用失败时撤销本轮暂存，保留之前的材料与对话。

## 联调样例与交付检查

固定样例使用 `example.org` 的模拟材料。本地测试用假读取器返回这些文档。

| 文档 | 段落及原文 | 关联候选 |
| --- | --- | --- |
| `d1` `/terms` | `p1` 上传作品即授予平台在服务内展示作品的许可。推广用途适用《内容授权规则》。 | `c1` → `/content-policy` |
| `d2` `/content-policy` | `p1` 平台将作品用于付费广告，须另行取得创作者授权。 | 无 |

Alice 可用以下响应验证引用跳转，Carol 使用相同快照提供 `GET`，Bob 使用种子 `d1` 和候选 `c1` 验证查证路径。段落 ID 在其文档内唯一。

```json
{
  "analysisId": "a1",
  "findings": [
    { "section": "platformRights", "text": "上传后平台可在服务内展示插画。将插画用于付费广告需要另行授权。", "citationIds": ["q1", "q2"] }
  ],
  "citations": [
    { "id": "q1", "documentId": "d1", "paragraphId": "p1", "quote": "上传作品即授予平台在服务内展示作品的许可。" },
    { "id": "q2", "documentId": "d2", "paragraphId": "p1", "quote": "平台将作品用于付费广告，须另行取得创作者授权。" }
  ],
  "sources": [
    { "id": "d1", "title": "服务条款", "url": "https://example.org/terms" },
    { "id": "d2", "title": "内容授权规则", "url": "https://example.org/content-policy" }
  ],
  "gaps": []
}
```

1. **Alice** 在新浏览器中验证可以直接手动提交或从扩展导入后提交，并打开引用段落。用缺材料、接口超时和对话不可访问的模拟响应验证相应界面。
2. **Bob** 用问题「上传原创插画后，平台能把它用于付费广告吗？」验证主动补查 `c1`。模拟 `c1` 无法读取，答案应保留材料支持的展示许可，并把广告用途列为待确认。补充一组隐私条款样例验证共享、留存和删除。
3. **Carol** 用模拟分析模块验证首次提交可自动建立会话，当前浏览器可追问、回查和删除，缺少有效会话或属于其他会话时返回 `404`。用不同的测试配置验证输入和补查限额、分析超时及会话过期，确认追问超时后此前对话仍可使用。构造同时含有效和无效引句的答案，确认有效判断仍可回查。
4. **三人联调** 从扩展导入服务条款，完成首次分析、打开原文和追问。阻断关联文档后复测同一流程，确认后端、分析与网页对缺失材料的处理一致。
