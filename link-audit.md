# ToScan 协议链接跨站复测

从 2345 导航首页、邮箱分类、AI 导航和 360 导航取样，并核查了 hao123 的导航入口。使用 Chrome 访问站点，检查已经渲染的首页、页脚、登录弹窗和可到达的注册页。对照页面上的条款名称、实际跳转地址、扫描结果和截图。多轮出现的站点只计入最初取样的批次。

每轮发现的漏检先用对应浏览器路径复现，再加回归样例。页面计数按该次运行观察到的不同名称统计，重复标题合并。所列尝试包括网络错误、拦截页和未观察到条款的页面。

## 修复与复测

- 百度注册页的品牌标题以及儿童个人信息保护声明恢复识别。百度网盘通过脚本创建临时链接的三个页脚入口也已取得 URL。
- 首页中含「隐私」「协议」的新闻标题曾被误收。调整后，法律声明、隐私中心及个人信息清单等具有明确文档名称的入口可进入候选。
- 用户协议后的顿号、版本括注、「隐私协议」「自动续费协议」「已阅读《用户服务协议》」等名称已覆盖。用 139 邮箱、360 云盘、7k7k 和 2345 游戏页脚复测。
- 讯飞会议隐私政策弹窗的 iframe 地址已用打包扩展从扫描一路验证到 ToScan 表单。京东注册页合并入口会把正文展开在当前页，复测时主页面地址保持原值，扩展显示该条款名称。
- Outlook 页脚的「你的隐私选择」是可打开的隐私权利页面。调整标题识别后已复测。Cookie 管理按钮和新闻、游戏名称等普通内容不属于协议文档。

## 实测截图

- [讯飞会议弹窗](dist/link-audit/ifly-final-page.png) · [扩展识别 iframe 地址](dist/link-audit/ifly-final-popup.png) · [导入结果](dist/link-audit/ifly-final-import.png)
- [打包扩展对照截图一](dist/link-audit/packaged-sheets/sheet-1.png) · [对照截图二](dist/link-audit/packaged-sheets/sheet-2.png) · [对照截图三](dist/link-audit/packaged-sheets/sheet-3.png)
- [末轮打包扩展记录](dist/link-audit/packaged/results.json) · [补充打包扩展记录](dist/link-audit/packaged/additional-results.json)

## 逐站记录

计数取该次运行中检测到 URL 最多的受测状态，并按 URL 去重。操作路径列出已打开的页面和弹窗。各批目录保留条款标题、URL 解析结果和截图。

### 首轮与补充样本（30 个导航条目）

| 样本 | 实际页面域名 | 浏览器操作路径 | 结果 |
| --- | --- | --- | --- |
| 爱奇艺 | www.iqiyi.com | 首页 → 登录 → 扫码登录 | 可读取 URL 3 条 |
| 百度 | passport.baidu.com | 首页 → 登录 → 立即注册 | 可读取 URL 3 条 |
| 哔哩哔哩 | www.bilibili.com | 首页 → 立即登录 → 短信登录 → 密码登录 → 注册 | 可读取 URL 2 条 |
| 东方财富 | passport2.eastmoney.com | 首页 → 登录 | 页脚的法律声明和隐私保护已识别，登录表单结果随嵌入内容加载变化 |
| 懂车帝 | www.dongchedi.com | 首页 | 该次页面未完成可检查渲染 |
| 抖音 | www.douyin.com | 首页 | 部分加载只显示首页骨架。另一次进入登录弹窗验证用户服务协议和隐私政策 |
| 豆包 | www.doubao.com | 首页 → 登录 | 登录弹窗验证用户协议和隐私政策 |
| 凤凰网 | user.ifeng.com | 首页 → 注册 → 请登录 → 请注册 | 可读取 URL 3 条 |
| 即时设计 | js.design | 首页 | 可读取 URL 1 条 |
| 京东 | reg.jd.com | 首页 → 免费注册 → 请登录> → 短信登录 → 立即注册 | 首页检测到隐私政策。注册页合并条款可展开阅读，属于页内正文 |
| 苹果 | www.apple.com.cn | 首页 | 可读取 URL 3 条 |
| 起点中文网 | www.qidian.com | 首页 | 停留在安全检测 |
| 汽车之家 | www.autohome.com.cn | 首页 | 可读取 URL 3 条 |
| 人民网 | sso.people.com.cn | 首页 → 登录 → 立即注册 | 可读取 URL 2 条 |
| 搜狐 | www.sohu.com | 首页 → 登录 | 可读取 URL 3 条 |
| 搜狐体育 | sports.sohu.com | 首页 → 登录 | 可读取 URL 3 条 |
| 淘宝网 | reg.taobao.com | 首页 → 亲，请登录 → 短信登录 → 免费注册 | 可读取 URL 6 条 |
| 腾讯视频 | v.qq.com | 首页 | 该次可检查状态未找到可导入 URL |
| 腾讯体育 | sports.qq.com | 首页 → 登录 | 可读取 URL 5 条 |
| 腾讯网 | www.qq.com | 首页 → 登录 | 可读取 URL 3 条 |
| 网易公开课 | open.163.com | 首页 | 可读取 URL 2 条 |
| 微博 | passport.weibo.com | 首页 → 登录/注册 → 账号登录 → 登录 | 可读取 URL 2 条 |
| 小红书 | www.xiaohongshu.com | 首页 | 显示站点安全限制 |
| 新华网 | www.xinhuanet.com | 首页 | 该次可检查状态未找到可导入 URL |
| 新浪 | passport.weibo.com | 首页 → 登录 | 可读取 URL 2 条 |
| 学科网 | sso.zxxk.com | 首页 → 登录 | 可读取 URL 2 条 |
| 央视体育 | sports.cctv.com | 首页 | 该次可检查状态未找到可导入 URL |
| 知乎 | www.zhihu.com | 首页 → 登录/注册 | 可读取 URL 2 条 |
| 智联招聘 | passport.zhaopin.com | 首页 → 企业登录 → 账号登录 | 可读取 URL 3 条 |
| BOSS直聘 | www.zhipin.com | 首页 | 页面响应不稳定，已加载时识别协议与规则和隐私政策 |

[本轮记录与截图](dist/link-audit/round4-initial)

### 第二轮新样本（14 个导航条目）

| 样本 | 实际页面域名 | 浏览器操作路径 | 结果 |
| --- | --- | --- | --- |
| 阿里1688 | www.1688.com | 首页 | 可读取 URL 4 条 |
| 百度翻译 | passport.baidu.com | 首页 → 登录 → 账号登录 → 立即注册 | 可读取 URL 3 条 |
| 番茄小说 | fanqienovel.com | 首页 → 登录 | 可读取 URL 2 条 |
| 环球时报 | www.huanqiu.com | 首页 | 可读取 URL 2 条 |
| 即梦 | jimeng.jianying.com | 首页 → 登录 | 可读取 URL 2 条 |
| 雷电模拟器 | www.ldmnq.com | 导航入口 | 访问或导航失败 |
| 太平洋汽车 | my.pcauto.com.cn | 首页 → 登录 | 可读取 URL 3 条 |
| 天猫 | reg.taobao.com | 首页 → 亲，请登录 → 短信登录 → 免费注册 | 可读取 URL 6 条 |
| 微信网页版 | wx.qq.com | 首页 | 可读取 URL 2 条 |
| 学信网 | account.chsi.com.cn | 首页 → 注册 → 登录 | 可读取 URL 2 条 |
| 讯飞会议 | meeting.iflyrec.com | 首页 | 页脚识别入口名称。手动打开隐私政策后识别真实 iframe URL，已验证导入 |
| 中国知网 | www.cnki.net | 首页 | 该次可检查状态未找到可导入 URL |
| 纵横中文网 | passport.zongheng.com | 首页 → 登录 → 注册 | 可读取 URL 3 条 |
| NBA官网 | china.nba.cn | 首页 | 页面内容未确认 |

[本轮记录与截图](dist/link-audit/round4-fresh)

### 第三轮新样本（15 个导航条目）

| 样本 | 实际页面域名 | 浏览器操作路径 | 结果 |
| --- | --- | --- | --- |
| 百度有驾 | passport.baidu.com | 首页 → 登录 → 立即注册 | 可读取 URL 3 条 |
| 看图王 | pic.2345.cc | 首页 | 可读取 URL 1 条 |
| 浏览器 | ie.2345.cc | 首页 | 可读取 URL 1 条 |
| 秘塔写作 | xiezuocat.com | 首页 | 该次可检查状态未找到可导入 URL |
| 魔方办公 | office.2345.com | 首页 | 该次可检查状态未找到可导入 URL |
| 腾讯文学 | book.qq.com | 首页 → 登录 ／ 注册 | 可读取 URL 3 条 |
| 卫士 | safe.2345.cc | 首页 | 可读取 URL 1 条 |
| 潇湘书院 | passport.yuewen.com | 首页 → 登录 → 登录/注册 → 免费注册 → 立即注册 | 可读取 URL 2 条 |
| 新浪体育 | sports.sina.com.cn | 首页 | 该次可检查状态未找到可导入 URL |
| 影视大全 | video.contentchina.com | 首页 | 可读取 URL 2 条 |
| 游戏大全 | youxi.2345.com | 首页 → 登录 → 密码登录 → 手机登录 → 注册新账号 | 可读取 URL 4 条 |
| 娱乐 | v.2345.com | 首页 | 可读取 URL 1 条 |
| 指南针 | qy.compass.cn | 首页 | 该次可检查状态未找到可导入 URL |
| AI导航 | ai.2345.com | 首页 | 该次可检查状态未找到可导入 URL |
| AI图片处理 | picedit.keanwork.com | 首页 → 登录/注册 | 可读取 URL 2 条 |

[本轮记录与截图](dist/link-audit/round4-holdout)

### 第四轮新样本（18 个导航条目）

| 样本 | 实际页面域名 | 浏览器操作路径 | 结果 |
| --- | --- | --- | --- |
| 12306 | kyfw.12306.cn | 首页 → 登录 → 扫码登录 → 注册12306账号 | 可读取 URL 2 条 |
| 139邮箱 | mail.10086.cn | 首页 | 可读取 URL 2 条 |
| 163邮箱 | mail.163.com | 首页 → 注册新账号 | 可读取 URL 2 条 |
| 189邮箱 | webmail30.189.cn | 首页 | 可读取 URL 6 条 |
| 263企业邮箱 | www.263.net | 首页 | 该次可检查状态未找到可导入 URL |
| 360云盘 | i.360.cn | 首页 → 立即注册 | 可读取 URL 4 条 |
| 4399小游戏 | www.4399.com | 首页 → 登录 | 可读取 URL 1 条 |
| 7k7k小游戏 | www.7k7k.com | 首页 → 登录 | 可读取 URL 1 条 |
| 阿里云邮箱 | mail.aliyun.com | 首页 | 可读取 URL 1 条 |
| 百度云网盘 | pan.baidu.com | 首页 | 检测到隐私政策、服务协议和白皮书的地址，另一个白皮书入口只识别到名称 |
| 搜狐邮箱 | mail.sohu.com | 首页 | 该次可检查状态未找到可导入 URL |
| 腾讯微云 | www.weiyun.com | 首页 | 可读取 URL 2 条 |
| 网易企业邮箱 | mail.qiye.163.com | 首页 → 登录 | 可读取 URL 3 条 |
| 新浪邮箱 | mail.sina.com.cn | 首页 → 注册新账号 | 可读取 URL 3 条 |
| 又拍网 | www.yupoo.com | 首页 | 站点返回 HTTP 567 |
| 中国银行 | www.boc.cn | 首页 | 可读取 URL 2 条 |
| Foxmail | mail.qq.com | 首页 | 该次可检查状态未找到可导入 URL |
| TOM邮箱 | vip.tom.com | 首页 → 立即注册 | 可读取 URL 1 条 |

[本轮记录与截图](dist/link-audit/round6-closing)

### 第五轮新样本（14 个导航条目）

| 样本 | 实际页面域名 | 浏览器操作路径 | 结果 |
| --- | --- | --- | --- |
| 126邮箱 | www.126.com | 首页 → 注册新账号 | 可读取 URL 2 条 |
| 163VIP邮箱 | vip.163.com | 首页 → 企业注册 | 可读取 URL 4 条 |
| 21cnCN邮箱 | mail.21cn.com | 首页 | 可读取 URL 2 条 |
| 魔音工坊 先进的配音工具 | www.moyin.com | 导航入口 | 访问或导航失败 |
| 千问 | www.qianwen.com | 首页 → 登录 | 可读取 URL 2 条 |
| 腾讯企业邮箱 | exmail.qq.com | 首页 → 登录 | 可读取 URL 2 条 |
| 文心一言 你的随身智能助手 | passport.baidu.com | 首页 → 请登录 → 短信登录 → 立即注册 | 可读取 URL 3 条 |
| 元宝 | yuanbao.tencent.com | 首页 | 可读取 URL 2 条 |
| 智谱清言 千亿参数对话模型 | chatglm.cn | 首页 → 登录 | 可读取 URL 2 条 |
| DeepSeek | www.deepseek.com | 首页 → DeepSeek 网页版 → 登录页 | 官网 → DeepSeek 网页版 → 登录页，打包扩展识别用户协议和隐私政策 |
| Outlook | www.microsoft.com | 首页 → 登录 | 登录面板可用性随加载变化。复测首页识别 6 项，包括隐私选择 |
| POCO免费相册 | tu.poco.cn | 导航入口 | 访问或导航失败 |
| QQ相册 | qzone.qq.com | 首页 | 该次可检查状态未找到可导入 URL |
| yeah邮箱 | www.yeah.net | 首页 → 注册新账号 | 可读取 URL 2 条 |

[本轮记录与截图](dist/link-audit/final)

### 末轮新样本（18 个导航条目）

| 样本 | 实际页面域名 | 浏览器操作路径 | 结果 |
| --- | --- | --- | --- |
| 财联社 | www.cls.cn | 首页 → 注册 | 可读取 URL 2 条 |
| 豆瓣读书 | book.douban.com | 首页 → 登录/注册 | 首页识别法律声明，账户页未完成可检查渲染 |
| 堆友 | d.design | 首页 | 可读取 URL 1 条 |
| 海螺AI视频 | hailuoai.com | 首页 | 可读取 URL 1 条 |
| 绘蛙 | www.ihuiwa.com | 首页 | 页面内容未确认 |
| 火山写作 | www.writingo.net | 首页 | 站点返回 HTTP 404 |
| 简单AI | ai.sohu.com | 首页 → 登录/注册 | 可读取 URL 2 条 |
| 可灵AI | klingai.com | 首页 → 扫码登录 | 可读取 URL 2 条 |
| 快社区 | hao.360.com | 首页 → 登录/注册 → 短信登录 | 可读取 URL 2 条 |
| 快手 | www.so.com | 首页 → 登录 → 注册 | 导航先进入 360 搜索，其注册条款可识别。快手官网返回空白业务响应 |
| 纳米企业版 | team.n.cn | 首页 | 该次可检查状态未找到可导入 URL |
| 腾讯混元AI | video.hunyuan.tencent.com | 导航入口 | 访问或导航失败 |
| 腾讯智影 | zenvideo.qq.com | 导航入口 | 访问或导航失败 |
| 万兴爱画 | aigc.wondershare.cn | 导航入口 | 访问或导航失败 |
| 问小白 | www.wenxiaobai.com | 首页 → 登录 | 可读取 URL 2 条 |
| 携程旅行 | passport.ctrip.com | 首页 → 登录 → 注册 | 可读取 URL 4 条 |
| 讯飞绘镜 | typemovie.art | 导航入口 | 访问或导航失败 |
| ChatPDF | www.chatpdf.com | 导航入口 | 访问或导航失败 |

[本轮记录与截图](dist/link-audit/validation)

## 补充验收

- 即时工具首页识别隐私政策、用户协议和使用条款。登录弹窗的「用户使用条款」和「隐私政策」分别指向首页已列出的 `/terms` 和 `/privacy`。浏览器检查确认了两组地址一致，打包扩展截图显示了按 URL 合并后的结果。
- 360 游戏首页与登录状态均识别游戏服务及许可协议和隐私政策。
- 360 快社区入口实际进入 360 导航。依次打开登录/注册、短信登录，截图与扩展结果均显示《360用户服务条款》和《360用户隐私政策》。
- 末轮通过样本包括问小白、堆友、简单 AI、可灵 AI、海螺 AI、携程旅行、财联社、豆瓣读书、360 导航（快社区入口）、即时工具和 360 游戏。另有无法访问及没有可见文档的样本已在表中保留。
- 哔哩哔哩和 QQ 邮箱继续通过自动解析及导入回归，末轮打包扩展复测也显示两站各自的两份条款。

本次六批记录包含 109 个导航条目。补充路径与打包扩展验证另列，重复复测不累加。
