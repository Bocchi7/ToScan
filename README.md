# ToScan

设计见[整体架构](architecture.md)、[分工与接口规格](interface-spec.md)和[Alice 的网页与扩展方案](alice-design.md)。

## 本地运行

使用 Node.js 24 或更新版本。

```sh
npm ci
npm run dev
```

终端会显示 Vite 网页地址。网页通过 Vite 代理访问 `/api`，可用 `/api/health` 检查接线。可选的 `VITE_TOSCAN_FEEDBACK_URL` 设为反馈表地址，网页在页眉显示反馈入口。

## 网页模拟联调

```sh
npm run dev:mock -- --port 5174 --strictPort
```

打开终端显示的地址。右上角可以切换完整答案、材料缺失、超时、对话失效和其他测试场景。模拟模式使用内置样例。`npm run dev` 和发布构建通过 HTTP 调用真实 API。

## 打包扩展

在 PowerShell 中设置目标网页地址后构建。联调包指向本机 Vite，内测包指向实际 HTTPS 站点。

```powershell
$env:VITE_TOSCAN_WEB_URL = 'http://127.0.0.1:5173'
npm run build:extension
```

在 Chrome 或 Edge 的扩展管理页以「加载已解压的扩展程序」加载 `dist/extension/`。在注册页等普通网页点击扩展图标，在侧边栏勾选协议、输入问题并点击「同意并分析」。分析、引用回查、追问和清除均在侧边栏内完成，使用配置站点的正式 API。

扫描结果包含当前已渲染的协议、隐私政策等相关入口。打开网页的登录弹窗或展开菜单后，再打开扩展即可扫描新增内容。扩展自动解析可识别的条款地址并显示完整 URL，提交前可核对所选地址。如果某项地址无法解析，可从原网页打开条款并复制地址到 ToScan。跨域嵌入页面需按来源授权，授权后回到原页重新打开扩展。

## 验证

`npm test` 使用模拟服务和模拟模型验证 Fastify 路由及分析模块，`npm run build` 检查类型并构建网页。首次运行浏览器测试前用 `npx playwright install chromium` 安装测试浏览器，再执行 `npm run test:browser`，覆盖多链接导入、引用切换、超时重试、恢复与清除，以及窄屏布局。

## 开发入口

| 负责人 | 入口 |
| --- | --- |
| Alice | `web/src/` 和 `extension/` 包含网页及扩展入口，`src/contracts.ts` 提供共享 HTTP 类型。 |
| Bob | [分析模块说明](src/analysis/README.md)：模型配置、独立运行和后端接入。共享类型见 [analysis/contracts.ts](src/analysis/contracts.ts)。 |
| Carol | `src/server/analysis-service.ts` 提供 `AnalysisService`，通过 `buildApp` 注入。`config/default.json` 集中存放开发配置和各项限制。 |

当前启动入口使用占位服务，分析路由返回 `501 NOT_IMPLEMENTED`。配置中 `limits` 的分析、读取和会话上限供后续服务实现消费。

分析模块已支持通过 `readRelated` 多轮补查材料并生成 `DraftAnswer`，格式校验失败时最多修复一次。后端通过 `createAnalyze(model)` 接入；原文核验、会话保存和 HTTP 响应由服务层负责。具体用法见[分析模块说明](src/analysis/README.md)。
