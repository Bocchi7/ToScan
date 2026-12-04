# 45 个协议原链接复核

2026-12-04。隔离 Edge 打开原链接，正式后端独立读取同一地址。优先核对协议主体，折叠页面另在浏览器展开后核对。下文的长行指浏览器原文中去除空白后至少 40 个字符的行，命中表示能在读取结果中连续找到。长行全命中只证明这些行得到保留，全文一致另行注明。

39 个原有差异按主要原因各归一类。页面菜单被多读仍会干扰检索，程度与漏掉法律条款不同。严格通过数沿用原记录的 131 个，本轮分类不直接加到该数字。

## 三个动态协议页的扩展复测（2026-12-05）

临时 Edge 通过扩展的后台标签页读取原链接，另一份 Edge 会话独立打开同一地址、展开协议章节并提取可见正文。两端全文在 NFC 规范化、忽略空白后相等。下面的长行至少有 40 个非空白字符。

| 原链接 | 修复与本轮证据 |
| --- | --- |
| [The Weather Channel 隐私政策](https://weather.com/en-US/twc/privacy-policy) | 单独弹出目标网站授权页，临时 Edge 的原生权限提示仅列出 trust.weather.com。授权后读到 34 个章节，410/410 条长行匹配。 |
| [Pinterest 隐私政策](https://policy.pinterest.com/en/privacy-policy) | 多个一级标题含有隐私政策关键词。按网页标题选中协议主标题，再展开有明确关联的章节。6 个折叠章节的 114/114 条长行匹配，整份正文也一致。 |
| [ABCya 使用条款](https://www.abcya.com/terms/) | 条款有一级标题及 87 个段落，但没有二三级标题。识别标题开头的多段正文容器后，110/110 条长行匹配。 |

本轮实测扩展回退读取和域名授权。后端能直接取得正文时仍直接返回。需要跨域回退时，后端提供经公网读取实际到达的 HTTPS 目标地址，接收快照时再次核对；扩展只在实际标签页到达该地址并获对应权限后读取。

## 专用读取规则与扩展回退（2026-12-05）

用原链接检查后端发出的回退请求，在临时 Edge 配置运行扩展的实际后台读取函数，再从会话取回快照，与独立 Edge 的可见正文区域作 NFC 规范化、忽略空白的全文比较。本轮只核验读取与快照，不调用模型。

| 页面 | 使用通用读取后的结果 |
| --- | --- |
| [B 站用户使用协议](https://www.bilibili.com/protocal/licence.html) | 正常渲染额度下，通用后端读到全部 96 条长行，另带一个版本选择提示。将后端可用渲染次数设为零后，服务请求扩展接手，快照 189 段，全文相等。 |
| [B 站隐私政策](https://www.bilibili.com/blackboard/privacy-pc.html) | 正常额度下，全部 160 条长行匹配。零渲染额度下走扩展，快照 298 段，全文相等。 |
| [抖音用户服务协议](https://www.douyin.com/draft/douyin_agreement/douyin_agreement_user.html) | 后端收到空响应，扩展打开勾选的原链接，快照 164 段，99 条长行全部匹配，全文相等。该路径未访问备用副本。 |
| 携程旧协议页的三个编号入口 | 分别打开 ?1、?2、?3，Edge 均只显示“用户协议、服务协议、隐私政策、免责说明”。扩展没有可见正文可读，去掉编号映射的后端则对三个链接都输出同样的 228 段。继续保留原有选页逻辑。 |

授权扩展的提交可以跳过 B 站专用读取器和抖音副本。纯网页提交、未获授权及扩展未能交回文本时仍有原有路径可用。测试保留公网地址校验，网络层的域名设置不属于正文处理规则。

## 扩展提交后回退验收（2026-12-05）

在临时 Edge 配置里授权所测网站，用本地测试页展示两个真实协议链接，分别从扩展勾选并导入。工作台提交问题后，正式后端读取失败，扩展才创建后台标签页，读取完成后关闭。对照端是另一份隔离 Edge 会话，独立打开同一原链接。本次验证工作台弹窗导入流程。

| 协议原链接 | 回传正文 | 独立核对与实际提问 |
| --- | --- | --- |
| [Bose 隐私政策](https://www.bose.com/en_us/legal/privacy_policy.html) | 31,261 字符，最终路径为 `/legal/privacy-policy` | 96 条长行全部匹配。询问 Cookies 后，正式 DeepSeek 返回 3 处引用，逐个点击均定位到 Edge 可见原句。 |
| [SigFig 服务条款](https://www.sigfig.com/site/#/tos/) | 59,917 字符，保留页面的前端路由 | 142 条长行全部匹配。询问注销账户的办法后，正式 DeepSeek 返回 3 处引用，逐个点击均定位到 Edge 可见原句。 |

两份浏览器回传正文、会话保存的段落与独立 Edge 正文均在 NFC 规范化并忽略空白后全文相等。长行指至少 40 个非空白字符的一行。Bose 的全文 SHA-256 为 `63ba92f93c6e98b5f6e4d2e2f170120841bbfa65792864ba9b67845eeb1b7bb5`，SigFig 为 `d735388642947d3051554cb38228c76a7dc76b6ec52ca6e23a24e9b90a110e0a`。长协议保留完整快照供回查，在模型输入预算内选取原段落，引用沿用快照段落编号。两站单列为扩展回退结果；后端独立读取覆盖数维持原记录。

## 四站后续复测

再次用原链接分别启动正式后端读取和隔离 Edge 核对。以下结果更新后文中这四个网站的历史记录。

| 网站 | 本轮正式读取及独立核对 |
| --- | --- |
| The Weather Channel | 从原链接跳转到发布者的隐私页。静态布局有 34 个章节，30 个关闭的面板为空，同次响应的页面数据已有段落、列表和表格。按页面章节标识、顺序、标题全部匹配后补入空面板。正式读取从 18 段增至 651 段。Edge 逐节展开，34 节中的 410 条长行全部能连续匹配，首、中、末抽句定位到 p6、p303、p615。一次请求超时，随后原链接重试成功。 |
| Tory Burch | 页面数据有当前协议的规范地址和正文组件顺序。依发布顺序还原后得到 50 段。Edge 中 37 条长行有 36 条连续匹配，另 1 条商标段落的三个图标在浏览器中各多显示一个 ®。首、中、末抽句定位到 p2、p25、p50。 |
| Bose | Edge 原链接跳转后显示 Privacy Policy，HTTP 200。正式公共读取仍收到拒绝（403），无可核对段落。保留读取失败。 |
| SigFig | Edge 的原链接显示用户条款，正式读取仍为 TEXT_UNAVAILABLE。上轮诊断已定位到脚本体积及执行策略两道限制，修改正文解析对这两项均无作用。 |

核对时忽略 Unicode NFC 规范化后的空白，长行要求至少 40 个字符。此处给出逐行覆盖及三个引用锚点，不增加前述严格全文通过数。两种解析均按页面声明的数据格式工作，无新增域名规则。生产构建通过，82 项自动测试全部通过。

## 原先没有正文的 6 站

| 网站及原链接 | 核对结果 |
| --- | --- |
| [IVPN](https://www.ivpn.net/privacy/) | 原链接返回 364 字节的同源即时跳转页。跟随跳转后得到 115 段，与 Edge 正文全文一致。 |
| [NPR](https://text.npr.org/179878450) | 首次公共请求返回 HTTP 403，后来用同一原链接得到 175 段，全文一致。访问结果有波动。 |
| [ABCya](https://www.abcya.com/terms/) | 初始 HTML 只有应用外壳。受限并发加载脚本后得到 141 段，Edge 协议区 110 条长行全部找到。 |
| [Zoom Video Communications](https://zoom.us/privacy) | 原地址跨多个官方域名跳转，页面还根据语言返回不同版本。在测试环境配置跳转主机的公网 DNS 后，按中文请求读到 165 段，首中末均可定位。Edge 主体 103 条长行中 98 条能连续匹配，其余 5 条涉及账户所有者等内容，未确认逐字完整。另有请求超时。 |
| [Bose](https://www.bose.com/en_us/legal/privacy_policy.html) | 原链接在隔离 Edge 能显示，正式读取收到 HTTP 403，仍无正文。 |
| [SigFig](https://www.sigfig.com/site/#/tos/) | 原地址是 Angular 应用。主脚本解压约 2.85 MB，超过正式读取单资源 2 MiB 上限。仅诊断时扩大预算后，又遇到脚本执行策略限制，随后内容组件未初始化。正式模式仍无正文。 |

## 原先确有漏读的 10 站

| 网站及原链接 | 核对结果 |
| --- | --- |
| [Pinterest](https://policy.pinterest.com/en/privacy-policy) | 原来漏掉折叠章节。修后读出 286 段，手动展开 6 节后，114 条长行全部能在结果中找到。 |
| [NerdWallet](https://www.nerdwallet.com/blog/privacy-policy/) | 原来主要读到章节摘要。修后读出 204 段，展开 15 节后，169 条长行全部命中，包括句中按钮的文字。 |
| [The Weather Channel](https://weather.com/en-US/twc/privacy-policy) | 读取结果只有 18 段。浏览器展开 34 个章节后有 410 条长行，其中 399 条在结果中找不到。正文需要交互后加载，仍有大段漏读。 |
| [Tory Burch](https://www.toryburch.com/en-us/terms-of-use/content-terms-and-conditions/) | 初始 HTML 的脚本含协议数据，可见部分主要是购物导航。Edge 渲染后能看到撤回期限等条款。修后正式读取报告无可用正文，避免误把约 50 段购物内容当条款，正文尚未恢复。 |
| [Outfit7](https://outfit7.com/eula/en) | 多个条款的联系邮箱仍显示为占位文字，涉及争议处理及退出渠道。属于实质信息缺失。 |
| [Aternos](https://aternos.gmbh/en/aternos/privacy) | 原差异涉及邮箱。本次 39 段与浏览器全文一致。 |
| [Electrify America](https://www.electrifyamerica.com/privacy/) | 原差异涉及邮箱。本次 214 段与浏览器全文一致。 |
| [Among Us](https://among-us.io/privacy-policy/) | 原问题涉及联系邮箱。复测所得 103 段含联系方式，剩余明显差异来自站点推广页脚。 |
| [remove.bg](https://www.remove.bg/privacy) | 复测所得 63 段含原先缺失的法律联系邮箱，页面另有 Canva 迁移横幅。 |
| [INKR](https://inkr.com/privacy) | 复测得到 104 段。规范化核对未发现实质段落缺失或多出，残差集中在重复页脚和换行。 |

## 额外条件说明及语言版本 2 站

| 网站及原链接 | 核对结果 |
| --- | --- |
| [Ruhrtalradweg.de](https://www.ruhrtalradweg.de/de/Datenschutz) | 后端多收一条仅在启用外部服务时适用的数据传输说明，初始可见原文没有该句，不能把它当作无条件条款。 |
| [search.ch](https://www.search.ch/privacy) | 原先服务端取到德语版、浏览器为英语版。复测得到 90 段英语正文，实质行均找到，余下有菜单和语言选项差异。 |

## 文字显示差异 3 站

| 网站及原链接 | 核对结果 |
| --- | --- |
| [Avaaz](https://secure.avaaz.org/en/privacy/) | 忽略大小写、排版后词序一致。 |
| [Creative Commons](https://creativecommons.org/privacy/) | 忽略大小写、排版后词序一致。 |
| [Flipboard](https://about.flipboard.com/privacy/) | 忽略大小写、排版后词序一致。复测有过读取失败，后续同一链接得到 134 段，98 条长行全部找到。 |

## 差异集中在菜单、目录和页面附属内容的 24 站

| 网站及原链接 | 核对结果 |
| --- | --- |
| [JustPark](https://www.justpark.com/privacy-policy) | 结果混入应用下载、登录等入口，页面还有取消订单及其他政策入口。 |
| [Goguardian](https://www.goguardian.com/privacy.html) | 目录重复，结果另有通用链接标签。 |
| [Clario](https://clario.co/eula/) | Cookie 提示和订阅推广造成差异，读取结果仍含推广文字。 |
| [Vidble](https://vidble.com/termsofservice) | 上传、相册和页脚导航。 |
| [Huawei](https://consumer.huawei.com/en/legal/privacy-policy/) | 国家选择、Cookie 和产品导航。 |
| [PURE](https://pure.app/content/en/privacy) | 历史版本日期选择器。此次只核对当前展示的版本。 |
| [MyAnimeList](https://myanimelist.net/about/privacy_policy) | 多收约 46 段搜索建议、排名和菜单。 |
| [Parler](https://parler.com/terms-of-service) | 产品导航中的 Parler Play。 |
| [Magic Earth](https://www.magicearth.com/privacy/) | 页脚、订阅和公司链接。 |
| [DAVx⁵](https://www.davx5.com/privacy ) | 逐项定位到页脚，涉及源码、GPL 和产品说明，未发现对应隐私条款缺失。 |
| [Asus](https://www.asus.com/Terms_of_Use_Notice_Privacy_Policy/Official-Site/) | 官网导航与出口管制链接。两处长行差异对应页面导航。 |
| [online-convert](https://www.online-convert.com/privacy) | 安装浏览器扩展的提示及同意按钮。 |
| [fruux](https://fruux.com/terms-of-service/) | 多收旧浏览器提示与更换浏览器说明。 |
| [Daybreak Game Company](https://www.daybreakgames.com/terms-of-service?locale=en_US) | 商店、订阅、Cookie 控件及其他政策入口，含一条加州政策链接。 |
| [Prezi](https://prezi.com/legal-new/terms-of-service/) | 法律文件总目录入口。顺序比对一度产生大量错位。 |
| [Kik](https://www.kik.com/privacy-policy/) | 社交 Cookie 横幅及社区标准链接。 |
| [AeroBase Group](https://aerobasegroup.com/privacy) | 多收约 16 项菜单或搜索文字。 |
| [PythonAnywhere](https://www.pythonanywhere.com/privacy_v2/) | Cookie、反馈和定价入口。 |
| [Disroot](https://disroot.org/en/privacy_policy) | 额外的变更记录与 Tor 链接。 |
| [Open Knowledge Foundation](https://okfn.org/privacy-policy/) | 机构及页脚版权、授权说明。 |
| [Transifex](https://www.transifex.com/legal/terms/) | 目录重复正文已有的标题。 |
| [The Church Factory](https://thechurchfactory.com/privacy/) | 订阅入口及标题大小写。 |
| [Cloud DNS](https://www.cloudns.net/privacy-policy/) | 语言和站点地图混入，访问者 Cookie 横幅在两端不同。 |
| [Replika](https://replika.ai/legal/privacy) | 语言切换标签。 |

## 通用处理与验证

ToScan 后端在隔离浏览器中等待页面就绪，再提取正文。本轮改动覆盖明确的同源即时跳转、带有结构关联的折叠正文、条款句中的按钮文字，以及只有导航、实际条款仍等待渲染的页面。请求使用一致的语言偏好，并在既有时间与资源限额内并发读取至多两个公开资源。仍逐跳检查实际连接的公网地址。

生产构建通过，80 项自动测试全部通过。上述站点结论来自公开原链接实测。
