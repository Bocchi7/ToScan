# 公开协议抽测记录

[45 个原链接复核明细](policy-reading-followup.md)

## 至少 100 个不同网站的正文验收（2026-12-04）

**通过 131 个不同网站。** 隔离 Edge 打开原链接，正式后端从同一个提交地址独立读取。两端须落在同一文档地址。按顺序拼接后端的章节标题和正文段落，做 Unicode NFC 规范化、忽略空白，和 Edge 正文区域的可见文本作全文相等比较。每份文档还从浏览器开头、中部、结尾各取一处原句，定位到三个不同的后端段落。按最终可注册域名和正文散列去重。同一网站的两个协议、不同站点重复发布同一正文，都只计一次。

通过证据包括中国区应用商店开发者链接 100 站、ToS;DR 13 站、Open Terms Archive 11 站、360 导航与历史原链接 7 站。后端实际读取开发者的公开协议网址。测试范围是该 URL 在本次 Edge 会话中显示的正文；结论不覆盖该站其他版本、其他页面、每次请求的成功率或模型回答质量。初测的 147 个候选数保留作历史记录。

| 原来未通过的样本 | 本轮全文及三处引用通过 | 两端有结果，完整比对未通过 | 后端未取得可比正文 |
|---|---:|---:|---:|
| 原有差异的 24 站 | 3 | 20 | 1 |
| 原先未读到的 34 站 | 10 | 19 | 5 |
| 合计 58 站 | 13 | 39 | 6 |

通用修复覆盖单一正文容器、连续章节标题和浏览器延迟显示的文本。公开 GET 在连接被重置时重新校验地址并重试一次，两次共用原有时限。Next of Windows 的 41 行、RiseUp 的 51 行、GamingOnLinux 的 64 行已按原链接全文通过。未通过的样本仍保留，例如 Tory Burch 输出夹有购物导航，Aternos 部分联系信息仍与浏览器不同。Flipboard 的长行抽测曾通过，本轮更严格的全文比对发现一个标题的大小写不同。ABCya、SigFig、IVPN 未取得可用正文，NPR 和 Bose 收到访问限制，Zoom 在验证跳转链后仍超时。

[逐站验收证据](./policy-body-verification.json)保存每个通过网站的原链接、最终地址、浏览器正文区域、两侧观察时间、两份全文 SHA-256、三处原句和段落编号，也保存原 58 站的各次复测。浏览器和后端的采集可先后完成；复测会复用同日同一原链接成功采集的那一侧。本轮未新增站点专用解析规则。本地 75 项测试通过，生产构建通过。

单站复核示例：从仓库根目录运行 `node scripts/recheck-verified-policy.mjs cls.cn`。使用需显式选择备用公网解析的测试网络时，先将进程变量 `TOSCAN_PUBLIC_DNS_HOSTS` 设为该站的实际公开主机名（本例为 `image.cls.cn`）。工具重新打开 Edge、调用后端，输出两端散列和三处段落编号。财联社原链接独立复跑得到相同版本，三处对应 p3、p61、p133。

## 现有站点例外复核（2026-12-04）

本轮复核三个站点的专用读取路径，分别记录浏览器对照结果和保留原因。

| ToScan 的站点分支 | 正文复测 | 处理 |
|---|---|---|
| B 站的用户协议、隐私政策 | ToScan 跳过专用读取器，直接用受限 Chromium 渲染，两页均超时。正式入口按官方版本清单和页面模块读取，分别返回 189、298 段，首中末共六处均能在 Edge 原文定位。 | 保留这两个精确路径。 |
| 抖音用户服务协议 | 此前同一 Edge 对照实测，默认标识收到 HTML，后端标识收到空 JSON。本轮正式入口从原地址出发，用已校验的官方静态副本返回 163 段，首中末均在原页可见。 | 保留空响应时的副本校验。仅原页面发生变化时，副本摘要不会报警。 |
| 携程旧三标签协议页 | 旧页的“?1／?2／?3”有该站自己的选项含义。本轮 ?2 返回 115 段，Edge 页面可见文本仅 16 个非空白字符，三处均无法在可见正文定位。前轮已核对原始 HTML 分区。 | 保留仅限旧路径的编号映射；浏览器可见原文核验未通过。 |

另查到 B 站和抖音合计五个精确主机名用于特殊网络下再次解析公网地址；该名单不参与正文选择。上述复核未改变网络校验。

## 扩大公开目录样本（2026-12-04）

从 ToS;DR 目录按平台选取官方地址，按输入主域去重。隔离 Edge 与正式 readPage 对照了 147 个候选站点。[逐站记录](./policy-directory-audit.json)保留目录编号、提交与落地地址、浏览器标题、错误或后端段落数。先用浏览器可见文本筛查，再复核页面身份，剔除导航、问答、身份不明确、已知重复及无法确认有正文的网页。其中 71 个计入本批有效正文样本。批量选择 main、article 等正文容器，找不到时取页面可见文本。长行阈值为去空白后 40 个字符，反查阈值为 12 个字符。差异可能来自语言、目录、跨段换行、正文缺失或多余文字，需要逐页解释。

批量初测中，13 个样本长行双向匹配，24 个返回段落但有差异，34 个未返回段落。该统计保留初测结果。独立复核还包括中国银行（112 行全部匹配，混入“分享 打印”）、智谱清言（148 行全部匹配）和小红书专业号（Edge 可见正文，正式入口未读出）。147 是候选覆盖数；各轮覆盖、可见正文和后端成功有不同分母。

Flipboard 初测把导航当正文，97 行无一命中。检查页面发现正文组件在脚本运行前只含初始化数据。修改通用富文本组件识别后，同一原链接成功复测返回 132 段，97 行全部匹配，反查无多余段落，三处抽样分别定位到 p3、p73、p132。复测期间也发生连接重置及 TEXT_UNAVAILABLE，尚未证实每次均可读取。该规则没有域名分支。修复后本地 72 项测试通过，生产构建通过。

## 失败样本修复与连续换站验证（2026-12-04）

以下结果覆盖旧记录中的同一原链接。浏览器为隔离 Edge，后端使用正式 `readPage`。从浏览器的协议正文区域取文本，移除空白后检查至少 20 个字符的非空行能否在后端正文或章节标题中找到，并反查每个输出段落是否出现在浏览器正文区域。苹果逐个点击展开控件、读取对应分区。长行匹配不等同于逐字验证标点、短句、段落边界及所有链接。

| 旧样本 | 修复及原链接复核 |
|---|---|
| 学信网 | 空正文容器触发受限浏览器渲染；此前 4 段导航，现有 55 段，52 行长文均命中。测试网络显式配置了本页所用的公开脚本域名 t1.chei.com.cn、t2.chei.com.cn。 |
| 汽车之家 | 根据 UTF-16 字节序标记解码，从 5 段乱码恢复为 43 段。39 行长文均命中。 |
| Apple 简体中文政策 | 识别展开按钮明确关联的正文。逐个展开 12 节核对，75 行长文均命中；最终输出 85 段，反查均有出处。 |
| 前程无忧、同程、人民网 | 分别核对 64、75、79 行长文；最终输出 92、102、111 段，反向核对均在相应正文区域。 |

| 新批次 | 原链接与观察 |
|---|---|
| 1 | [智联招聘](https://mxiaoyuan.zhaopin.com/LoginManager/Agreement)、[懂车帝企业开放平台](https://open.dongchedi.com/draft/ies-hotsoon-draft/dcar_open_platform/e2fd2cfd-cf01-4ebc-a483-79fd1024c3c4.html)通过。[知网旧协议](https://wap.oversea.cnki.net/cn/member/agreement.html)在 Edge 中显示页面不存在，后端另一次请求在 TLS 连接阶段失败。无正文可核验，单列失效。增加短错误页识别的离线回归。 |
| 2 | [百度](https://passport.baidu.com/static/passpc-account/html/protocal.html)修复动态正文容器后 108 行命中；[起点](https://acts.qidian.com/pact/user_pact.html)修复标题中的版本日期后 156 行命中。[纵横](https://doc.zongheng.com/law/privacy_agreements.html)和 [7k7k](https://web.7k7k.com/7k7kBox/ysxyyhxy/yhxy.html)分别核对 111、161 行。 |
| 3 | [东方财富](https://about.eastmoney.com/home/protocol)最初混入 4 个导航项；[1688](https://terms.alicdn.com/legal-agreement/terms/suit_bu1_b2b/suit_bu1_b2b201703271337_94551.html)最初只读到一个嵌入的 article 段落。修复正文容器优先级后，同批重跑，东方财富 82 行、1688 的 167 行、[高德](https://a.autonavi.com/outer/reg/register_protocal.html)的 19 行均命中，反向未见多余段落。 |
| 4（最终新样本） | [DeepSeek](https://cdn.deepseek.com/policies/zh-CN/deepseek-terms-of-use.html)、[TOM 邮箱](https://mail.tom.com/register/termsService.html)、[财联社](https://image.cls.cn/html/privilege/agreement.html)分别核对 78、32、103 行，输出 83、60、133 段。三站均一次通过，首中末短句均定位到具体段落。该批测试期间未改解析器。 |

累计尝试 42 个平台、43 个协议目标地址（含知网失效地址）。这是各轮累计覆盖数，不能视作最终代码对所有网站的逐字通过数。完整回归为 71 项本地测试通过，生产构建通过。

2026-12-04，Windows，隔离 Edge，后端入口为 `readPage`。从 [360 导航](https://hao.360.com/) 的平台入口选站，再定位平台自己的协议页面。样本按批次选取。网易用于检验以前读过的地址，B 站两个已知问题另列回归。

|批次|样本及结果|
|---|---|
|1|[腾讯](https://www.qq.com/contract.shtml)、[豆瓣](https://www.douban.com/about/privacy)、[小米](https://privacy.mi.com/all/zh_CN/) 通过。分别覆盖同源内嵌正文、旧式正文容器和普通静态网页。|
|2|[微博](https://weibo.com/signup/v5/privacy) 通过。[网易](https://reg.163.com/agreement.shtml) 最初读到旧条款，修复后从浏览器跳转到的新版获取 145 段。[抖音](https://www.douyin.com/draft/douyin_agreement/douyin_agreement_user.html) 浏览器重试可见正文，后端收到空的 JSON 响应，未通过。|
|3|[酷狗](https://m.kugou.com/html/agreement.html) 通过。[携程](https://pages.ctrip.com/Public/serve%20guideline.htm) 静态页面抽出 235 段，但 Edge 中点击服务协议和隐私政策都没有显示正文，无法核对，保留为未通过。|
|4|[搜狐视频](https://m.tv.sohu.com/upload/h5/agreement/private.html)、[凤凰网](https://my.ifeng.com/user/protected) 通过。凤凰网改用正文区域复核，排除了版权页脚。|
|5|[什么值得买历史版本](https://static.smzdm.com/public/protocol/user/20230706.html) 通过。[360](https://i.360.cn/reg/protocol?client=app) 把条款写在标题标签里，修复前后为 13 / 74 段，3.3 和 9.2 均已可引用。|
|6|[京东数字资源客户端](https://gw.e.jd.com/register_protocol.htm)、[爱奇艺](https://www.iqiyi.com/user/register/protocol.html) 通过。京东是 GBK 页面，爱奇艺按正文区域核对至第 11.2 条。|
|7|[4399](https://ptlogin.4399.com/www_resource/protocol.html)、[唯品会](https://www.vip.com/privacy) 通过。唯品会三处原句对应 p3、p98、p182，页面备案号排除在抽样之外。|
|原问题|[B 站用户协议](https://www.bilibili.com/protocal/licence.html) 189 段，[B 站隐私政策](https://www.bilibili.com/blackboard/privacy-pc.html) 298 段，两页各核对三处原文。|

## 复测办法

### 未参与前几轮调试的平台（2026-12-04）

#### 从早期 109 个导航条目抽出的新增正文样本

依据 `link-audit.md` 选出五个已识别到协议入口、此前未计入正文抽测的平台。隔离 Edge 使用当前公开页面，对照未修改的后端读取器。每份文档在开始、中部和末尾选择一处可见正文原句，去除空白后在单个后端段落中查找，不用导航和版权页脚充当末句。苹果的语言选择入口单列，不计作第二份协议。

| 样本 | 三处核对 | 观察 |
|---|---|---|
| [人民网隐私政策](https://sso.people.com.cn/resource/html/userInforPro.html) | 3/3，p7、p70、p112 | 输出 114 段，其中也有版权页脚。|
| [知乎协议](https://www.zhihu.com/term/zhihu-terms) | 3/3，p4、p60、p98 | 输出 98 段，末句对应协议的条款效力说明。|
| [学信网用户协议](https://account.chsi.com.cn/account/help/agreement.jsp) | 0/3 | 浏览器能看到注册、账号暂停及法律适用条款；后端只提取 4 段导航和版权信息。|
| [汽车之家直播用户充值协议](https://www.autohome.com.cn/about/agreement.html) | 0/3 | 浏览器可见充值、第三方支付及第 25 条。后端输出 5 段乱码；响应以 UTF-16LE BOM 开头，Content-Type 未声明字符集。|
| [Apple 隐私政策（简体中文）](https://www.apple.com.cn/legal/privacy/szh/) | 0/3 | 从[主题与语言入口](https://www.apple.com.cn/legal/privacy/)选择隐私政策、简体中文，在正式文档展开个人数据定义、数据共享、隐私问题三节。后端返回 9 段，三处展开后的原句均未匹配。|

本批 5 个平台、5 份文档共匹配 6/15 处。累计为 29 个平台、30 份公开协议文档，含未通过样本。109 为更早的入口识别样本量，不参与累加。

本批来自 360 导航的招聘、音乐、视频和旅行栏目。使用未修改的读取器与独立 Edge，进程级 DNS 配置仅列四个目标主机。每页先从浏览器可见正文开头、中间、末尾各取一处，再反向检查提取段落。反向计数只统计去除空白后至少 12 个字符、无法在浏览器可见文本中连续找到的段落，不能直接当作错误率。

|协议|首中末原句|反向核对及读取情况|
|---|---|---|
|[前程无忧用户协议](https://login.51job.com/xyservice.php?display=h5&page=1)|3/3|读取 1368 段，979 段未在当前可见文本中找到，包含其他协议与第三方 SDK 材料。正文范围未通过。|
|[酷我音乐用户服务协议](https://www.kuwo.cn/static/page/customer/customerservice.html)|3/3|读取 47 段，反查未发现不匹配长段。一次后续请求返回 FETCH_FAILED，重试成功；来源标题退化为域名。|
|[芒果 TV 开放平台个人信息保护政策](https://open.mgtv.com/docs/miniprogram/products/privacy-policy/)|3/3|读取 52 段，反查未发现不匹配长段；仍包含可见的页面目录文字。|
|[同程隐私权政策](https://www.ly.com/public/privacypolicy.html)|3/3|读取 190 段，其中 9 段未在可见文本中连续找到，抽查出现语言菜单、旅游导航与反馈文案。原页面标注生效日期为 2017-11-06。|

后续复核先使用第 2、3 批的两个原链接，再选三个新平台。隔离 Edge 访问携程时，浏览器报告加载标签切换所需的 HTTP jQuery 脚本被混合内容保护拦截。页面实际提供三个完整 HTML 分区。ToScan 按分区标题保存 228 段，原始 HTML 中三个分区的首中末抽样分别对应 p2/p48/p99、p116/p193/p214、p216/p222/p228。原站三个面板在普通 Edge 中仍不可见，此项仅通过原始正文复核。抖音原页在 Edge 中可读，后端复测为 HTTP 200、application/json、0 字节，显式请求 HTML 亦为空，仍未通过。

新批次全部通过浏览器可见原句与后端段落的首中末对照：[虎扑用户协议](https://www.hupu.com/policies/user) 197 段，[淘宝平台服务协议](https://terms.alicdn.com/legal-agreement/terms/TD/TD201609301342_19559.html) 186 段，[马蜂窝商家 App 隐私政策](https://m.mafengwo.cn/merchant_about/privacy.html) 285 段。

抖音后续修复复测通过。从原链接调用正式读取入口，遇到空 JSON 时读取[官方同名静态协议](https://sf3-cdn-tos.douyinstatic.com/obj/ies-hotsoon-draft/douyin_agreement/douyin_agreement_user.html)，保留静态地址作为引用来源。隔离 Edge 中原页标题和正文与提取标题及全部 163 段拼接后逐字相同（忽略空白，共 13,195 个 UTF-16 码元）。更新日期为 2026-02-13，生效日期为 2026-02-20。备用文档内容变化需重新核对；该校验不能独立发现只有原网页发生的更新。

抖音原链接的响应差异另做了对照。同一台机器、同一个 Edge 进程，每次新建禁用 JavaScript 和 Service Worker 的上下文，按“默认标识 → ToScan/0.1 → 默认标识”请求原链接。响应依次为 200 HTML（53,326 字节）、200 JSON（0 字节）、200 HTML（53,326 字节）。另在同一已验证公网节点使用 ToScan 标识分别请求 HTTP/1.1 与 HTTP/2，两者均返回空 JSON。这个结果定位了可复现的客户端标识差异，无法确定抖音服务端或 CDN 的内部判断规则。

1. 从导航目录选定本批平台和公开协议，记录完整地址。保留失败行，下批另选平台。
2. 在独立浏览器里打开页面，观察标题、版本及实际显示的正文。遇到标签页、跳转或内嵌文档，核对用户最后看到的内容。从正文开头、中间、末尾各选一段有辨识度的短句，跳过导航和版权信息。
3. 在仓库根目录运行下面的命令。工具另开干净浏览器，同时调用正式后端读取入口，输出实际来源地址以及每处原句所在的段落。任一短句不可见或找不到段落即返回失败。需要先手动点击才能显示的页面应另行交互核验。

    ```powershell
    $env:TOSCAN_AUDIT_BROWSER='msedge'
    node scripts/check-policy.mjs 'https://www.vip.com/privacy' '您的信任对广州唯品会电子商务有限公司' '获得您的单独同意后，我们会向其他方转让' '一般情况下，我们将在十五天内回复'
    ```

4. 本机代理把域名解析为 198.18/15 地址。本次为各批次显式设置了进程环境变量 `TOSCAN_PUBLIC_DNS_HOSTS`，例如上例需设置为 `www.vip.com`；网易用 `reg.163.com,hc.reg.163.com`，腾讯用 `www.qq.com,h5.news.qq.com`。该选项仅把列出的完整域名交给公共 DNS 服务再次解析，连接时仍逐跳验证实际地址。普通公网 DNS 环境无需配置。
5. 将新发现的页面结构提炼为离线测试，修复后重跑原样本和下一批。验收范围是正文读取与原句定位。短句抽样不代表逐字完整率，也不衡量模型回答质量。
