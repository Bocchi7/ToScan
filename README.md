# ToScan

后端回归测试见[网页解析评测](tests/reader-benchmark/README.md)、[独立样本评测](tests/reader-independent/README.md)和[性能测试](tests/backend-performance/README.md)。安装依赖后，用 `npm run eval:backend` 在本地检查网页解析、证据覆盖和隐私控制，不需要模型密钥。

ToScan 是一个面向公开用户协议和隐私政策的问答工具。给出一份或多份协议链接，就可以围绕具体问题提问，例如「平台可以把我上传的原创作品用于付费广告吗？」回答中的引文可以点开，查看本轮实际读取的原文段落。

- **网页工作台**支持粘贴多份协议链接、查看引文和继续追问。追问时可以补充新链接。
- **Chrome 扩展**扫描当前页面已经显示的协议入口。需要先展开登录或注册弹窗时，展开后再打开侧边栏或重新扫描。勾选候选链接即可高亮页面上的对应元素，也可以直接打开原链接核对。
- **协议读取**支持公开 HTML、纯文本和带文字层的 PDF。后端先尝试提取正文，必要时用独立的 Chromium 渲染动态页面。符合条件的读取失败可以由扩展补读，涉及新站点或跳转目标时界面会提示授权。缺少文字层的扫描件需要先做 OCR。
- **证据核对**会在展示前检查引文是否出现在所指的原文段落中。核对失败的结论会被移除，无法读取或缺少材料的情况会在结果中列出。

## Windows 一键安装

1. 下载项目 ZIP 并解压到本机文件夹。[下载 ZIP](https://github.com/Bocchi7/ToScan/archive/refs/heads/main.zip)
2. 双击解压目录中的 `Install-ToScan.cmd`。脚本会检查 Node.js，缺少合适版本时通过 WinGet 安装，然后准备依赖、Chromium 和 Chrome 扩展。
3. 安装完成后，脚本会打开工作台。在右上角的 **设置** 中填写 API 地址、模型名称和自己的 API 密钥，再开始分析。

之后双击 `Start-ToScan.cmd` 启动。工作台使用 [http://127.0.0.1:5173/](http://127.0.0.1:5173/)，使用期间保留启动窗口。再次双击安装脚本时，如果当前版本已安装，脚本会直接打开工作台。更新版本前先关闭启动窗口。需要使用 Chrome 侧边栏时，在 Chrome 中加载同一目录下的 `dist/extension`，步骤见下文。

双击 `Uninstall-ToScan.cmd` 可停止该目录启动的工作台，清理依赖和构建产物。项目源码和模型配置会保留。若已在 Chrome 中加载 ToScan，可在扩展管理页移除对应条目。

## 从命令行运行

需要 **Node.js 24 或更高版本**和 npm。使用扩展时还需要支持侧边栏的 Chrome。如已克隆仓库，进入仓库根目录后从安装依赖开始。

```sh
git clone https://github.com/Bocchi7/ToScan.git
cd ToScan
npm ci
npx playwright install chromium
```

### 1. 配置模型

可在启动后通过网页的 **设置** 配置模型，也可提前复制 [环境变量示例](.env.example) 为仓库根目录下的 `.env`，再填写自己的 API 密钥。Windows PowerShell 可用 `Copy-Item .env.example .env`，macOS 或 Linux 可用 `cp .env.example .env`。已有 `.env` 时直接编辑。

```dotenv
TOSCAN_MODEL_PROVIDER=deepseek
TOSCAN_MODEL_BASE_URL=https://api.deepseek.com
TOSCAN_MODEL_API_KEY=在此填写你的密钥
TOSCAN_MODEL_NAME=deepseek-flash
```

| 配置项 | 用途 |
| --- | --- |
| `TOSCAN_MODEL_API_KEY` | 服务端 API 密钥。留空时读取 `DEEPSEEK_API_KEY`。 |
| `TOSCAN_MODEL_BASE_URL` | 模型 API 基址。通过兼容网关访问时填网关的 API 基址，例如 `http://localhost:3001/v1`。SDK 会追加 `/chat/completions`。 |
| `TOSCAN_MODEL_NAME` | 使用模型服务提供的模型名称。工作台调用兼容 OpenAI Chat Completions 的 API。 |
| `TOSCAN_MODEL_THINKING`、`TOSCAN_MODEL_REASONING_EFFORT` | 控制模型的思考开关和强度。 |
| `TOSCAN_MODEL_TIMEOUT_MS`、`TOSCAN_MODEL_MAX_COMPLETION_TOKENS` | 可选，分别覆盖单次模型调用的超时和输出 token 上限。 |
| `TOSCAN_DEBUG_LOG` | 设为 `1` 时，后端终端输出结构化诊断，包括读取阶段和耗时。 |

密钥保存在服务端。网页保存的配置位于本机的 `.toscan-settings.json`，会覆盖环境变量中相应的设置。`VITE_` 开头的变量用于前端或扩展构建，适合填写公开地址。整轮分析超时、网页读取预算、链接数量和会话有效期的默认值在 [运行配置](config/default.json) 中维护。

### 2. 启动网页

```sh
npm run dev
```

开发命令同时启动 Vite 网页和 Fastify API。Vite 通过同一网页地址代理 `/api`。打开终端显示的网页地址，下文以 [http://127.0.0.1:5173/](http://127.0.0.1:5173/) 为例。

填入公开协议链接和问题，按 **Enter** 或点击 **同意并分析**。用 **Shift+Enter** 换行。分析完成后，点击引文即可定位到证据栏中的原文，后续可在同一对话里追问。

提交时会将问题、相关协议材料和本次对话上下文发送给配置的模型服务。草稿和结果保存在当前标签页的会话存储中，后端在内存中保存会话和原文快照。后端重启或会话过期后，需要重新分析才能继续追问或回查快照。

如果网页能打开但分析请求失败，先访问 [API 健康检查](http://127.0.0.1:5173/api/health)。正常响应为 `{"status":"ok"}`。连不上网页时检查 Vite 的终端输出，健康检查失败时检查 API 的启动日志、模型配置和端口占用。

## 安装与使用 Chrome 扩展

保持工作台运行。Windows 一键安装会生成 `dist/extension`，可直接从 Chrome 加载步骤开始。手动构建时将 `VITE_TOSCAN_WEB_URL` 指向实际使用的工作台源地址，浏览器中也使用同一个主机名和端口。

Windows PowerShell

```powershell
$env:VITE_TOSCAN_WEB_URL = 'http://127.0.0.1:5173'
npm run build:extension
```

macOS 或 Linux

```sh
VITE_TOSCAN_WEB_URL=http://127.0.0.1:5173 npm run build:extension
```

1. 在 Chrome 打开 `chrome://extensions`，开启 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择构建生成的 `dist/extension`。
3. 打开要检查的网页，点击 ToScan 图标。选中侧边栏找到的协议后，可以直接提问，也可以点击 **在工作台打开**，将所选链接带入网页工作台。
4. 更新代码后重新构建扩展，在扩展管理页点击 ToScan 卡片上的 **重新加载**。已经打开的工作台页面也需要刷新，以加载新版扩展与网页之间的通信脚本。

## 开发与验证

| 命令 | 用途 |
| --- | --- |
| `npm run dev:mock` | 用预设场景体验网页交互。打开 Vite 在终端显示的地址。这条命令无需配置模型。 |
| `npm test` | 运行后端和分析模块的自动化测试。 |
| `npm run check` | 运行 TypeScript 类型检查。 |
| `npm run test:browser` | 使用 Playwright 验证网页交互、正文提取和扩展相关流程。先通过 `npx playwright install chromium` 安装浏览器。 |
| `npm run analysis:fixture -- --mock local-read` | 用本地材料验证分析模块的原文检索流程。 |
| `npm run build` | 类型检查并构建网页，产物位于 `dist/web`。部署时还需启动 API，并把同源 `/api` 请求转发给它。 |

## 代码结构

| 路径 | 职责 |
| --- | --- |
| [`web/src/`](web/src/) | React 工作台，负责表单、对话、证据视图和授权提示。 |
| [`extension/src/`](extension/src/) | Chrome 侧边栏、可见协议链接扫描、源元素高亮和授权后的浏览器补读。 |
| [`src/server/`](src/server/) | Fastify API、会话管理、网页读取、原文快照和引文核对。 |
| [`src/analysis/`](src/analysis/) | DeepSeek 适配器、分析流程和工具调用。工具可搜索已读取的全文、查看指定段落并补查关联协议。 |
| [`src/contracts.ts`](src/contracts.ts) | 网页、扩展和后端共享的请求与响应类型。 |

模块边界和协作接口可参阅 [总体架构](architecture.md)、[接口规范](interface-spec.md) 和 [分析模块说明](src/analysis/README.md)。遇到问题可以使用界面右上角的 **问题反馈**，默认打开 GitHub Issue 表单。可用 `VITE_TOSCAN_FEEDBACK_URL` 指定其他反馈地址。
