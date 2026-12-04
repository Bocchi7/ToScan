# 公开协议抽测记录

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
