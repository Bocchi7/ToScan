# ToScan

ToScan 帮你在使用服务或上传作品前读懂用户协议。粘贴协议链接，或用浏览器扩展勾选协议，然后提一个具体问题，例如“上传原创插画后，平台可以把它用于付费广告吗？”你可以点开回答引用的条款，核对适用条件，再决定是否上传。

## 本地运行

安装 Node.js 24 或更新版本。在仓库根目录复制 `.env.example` 为 `.env`，填写 `TOSCAN_MODEL_API_KEY`（或在服务端设置 `DEEPSEEK_API_KEY`）。当前模型适配器支持 `deepseek-flash`。仅在本机配置密钥，不将其放入扩展、网页或 Git。真实分析会调用模型服务并产生相应费用。

```sh
npm ci
npx playwright install chromium
npm run dev
```

打开终端显示的 Vite 网页地址。粘贴公开协议链接，输入问题，点击“同意并分析”。点击回答中的引用可以回查当次读取的原文段落，也可继续追问或清除对话。网页通过 Vite 代理访问 `/api`，可用 `/api/health` 检查接线。可选的 `VITE_TOSCAN_FEEDBACK_URL` 设为反馈表地址，网页在页眉显示反馈入口。

协议读取支持 HTML、纯文本和带文字层的公开 PDF。PDF 沿用公网地址与响应大小校验，按页提取文本并保留页码，扫描图像暂不支持文字识别。HTML 只有加载提示或缺少正文时，后端会用临时 Chromium 运行页面脚本，再提取段落和关联链接。浏览器没有登录态，所需脚本和数据通过同一个公网读取器获取。每轮分析默认最多渲染三个页面，单页最长 15 秒；可在 `config/default.json` 的 `limits` 中调整。登录、需要交互或渲染后仍无正文的协议会作为材料缺口返回。

## 网页模拟联调

```sh
npm run dev:mock -- --port 5174 --strictPort
```

打开终端显示的地址。右上角可以切换完整答案、材料缺失、超时、对话失效和其他测试场景。模拟模式使用内置样例。`npm run dev` 和发布构建通过 HTTP 调用真实 API。

## 打包扩展

在 PowerShell 中设置目标网页地址后构建。将下面的网页地址换成终端实际显示的 Vite 地址。内测包填写部署站点地址。

```powershell
$env:VITE_TOSCAN_WEB_URL = 'http://localhost:5173'
npm run build:extension
```

在 Chrome 或 Edge 的扩展管理页加载已解压的 `dist/extension/`。打开登录、注册或提交页面，点击 ToScan 图标打开侧边栏。勾选要分析的协议，输入问题并提交。点击回答中的引用可定位到协议原句，也可以继续追问或清除当前对话。希望在独立网页阅读时，勾选链接后点击「在工作台打开」。

扫描范围是当前页面已显示的协议入口。展开登录弹窗后可以重新扫描。扩展按所选协议的来源请求读取权限。服务端需要浏览器协助时，扩展在后台打开已授权的协议链接并读取正文。跨域跳转可单独授权。若获取证据失败，界面会标出相应链接。

## 验证

`npm test` 使用模拟服务和模拟模型验证 Fastify 路由及分析模块，`npm run build` 检查类型并构建网页。首次运行浏览器测试前用 `npx playwright install chromium` 安装测试浏览器，再执行 `npm run test:browser`，覆盖多链接导入、引用切换、超时重试、恢复与清除，以及窄屏布局。

## 开发入口

设计见[整体架构](architecture.md)、[分工与接口规格](interface-spec.md)和[Alice 的网页与扩展方案](alice-design.md)。

| 负责人 | 入口 |
| --- | --- |
| Alice | `web/src/` 和 `extension/` 包含网页及扩展入口，`src/contracts.ts` 提供共享 HTTP 类型。 |
| Bob | [分析模块说明](src/analysis/README.md)：模型配置、独立运行和后端接入。共享类型见 [analysis/contracts.ts](src/analysis/contracts.ts)。 |
| Carol | `src/server/analysis-service.ts` 提供 `AnalysisService`，通过 `buildApp` 注入。`config/default.json` 集中存放开发配置和各项限制。 |

真实 API 调用现有分析模块生成答案草稿。服务读取公开 HTML 或纯文本，为正文段落和关联链接编号，并为模型执行受限的 `readRelated` 补查。每项判断的全部引文须能在指定快照段落中逐字找到；有错误引文的判断会被移除，并显示待确认项。引文能回查并不能单独证明模型对条款的解释准确，用户可对照上下文判断。

本版本支持服务端能直接读取的正文。需要登录、完全依赖 JavaScript 才出现正文、读取失败或超过额度时，页面会显示相应材料缺口。用户同意后才处理首问或追问。快照和对话保存在当前服务进程内，由浏览器会话隔离；默认闲置一小时后清除，也可主动删除。清除影响本服务保存的数据，托管模型的数据处理遵循其服务规则。

## 复现原创插画授权样例

无需模型密钥即可在安装依赖后运行下列验收。样例协议为小组自编，模型返回预设工具调用与回答。测试运行真实的分析循环、服务端补查、引用核验和会话逻辑。

```sh
node --test src/server/session-service.test.ts src/server/integration.test.ts
```

- 材料齐全时，首问只提供服务条款。模型经 `readRelated` 获得内容授权规则，答案分别引用站内展示许可与“用于付费广告须另行授权”的段落。
- 关联材料读取失败时，保留服务条款支持的展示许可，广告用途列为待确认。
- HTTP 测试检查首次提交返回 201、会话持有人可以回查原文、无会话不能回查，以及删除后原快照失效。
