# SNN · Interactive AI Learning & Lab

**从一条线，看见智能。**

SNN（Smart Neural Network）起源于面向人工智能、机器人与智能系统的学生科技社团，现已发展为集交互式 AI 学习、实时可视化实验与 AI 辅助教学于一体的公开平台，并保留社团实践活动与招新入口。

这个仓库包含 SNN 网站、学习中心、神经网络交互课程、火箭回收强化学习实验、科技资讯精选、SNN AI 工作台、入社笔试系统，以及配套的 AI Node 和 Cloudflare 网关服务。

[网站](https://snnai.cn/) · [学习中心](https://snnai.cn/learn) · [神经网络笔记](https://snnai.cn/learn/neural-networks) · [火箭实验](https://snnai.cn/play/rocket) · [SNN AI](https://snnai.cn/ai) · [科技资讯](https://snnai.cn/news) · [入社笔试](https://snnai.cn/join/interview)

## 在这里探索什么

| 页面 | 路径 | 内容 |
| --- | --- | --- |
| 首页 | `/` | 交互式线性分类边界首屏、继续学习、精选实验、学习路径、SNN AI、科技资讯与社团入口 |
| 学习中心 | `/learn` | 课程目标、前置知识、四步学习路径进度总览与课堂演示切入点 |
| 神经网络笔记 | `/learn/neural-networks` | 交互式几何分类与 ReLU 课程（含归档完整长文 `/learn/neural-networks/archive`） |
| 回收挑战 | `/play/rocket` | 控制连续油门，与 Energy PPO 策略同场完成火箭回收并获得复盘诊断 |
| 怎样推理 | `/play/rocket/explain` | 查看输入、128 神经元计算和油门输出，支持回放与对象选择 |
| 怎样学习 | `/play/rocket/train` | 探索真实 PPO 训练记录、权重变化，以及可交互的简化教学实验 |
| SNN AI | `/ai` | 对话、深度思考、联网搜索及 Agent 文件工作区，支持带着课程/实验快照提问并返回 |
| 科技资讯 | `/news` | 精选中文科技订阅，按 AI、机器人、芯片与开发工具筛选并联动延伸学习 |
| 入社笔试 | `/join/interview` | 社团招新笔试作答、成绩查询（`/join/interview/result`）与负责人阅卷后台（`/join/interview/review`） |

### 科技资讯

- 在顶部主导航首位、快速跳转与首页首屏下方「前沿动态，每日速览」（`#news-briefing`）均设有高优先级入口。
- 数据通过 [worker/news-api.ts](worker/news-api.ts) 从 Elsewhere 公开中文订阅获取并去重筛选，排除播客、融资通稿与机构活动，按 AI、机器人、芯片、开发工具归类。
- 首页使用 `/api/news?soft=1` 进行轻量预览：上游不可用且无缓存时自动降级为引导卡片而不触发浏览器错误；完整 `/api/news` 接口仍严格返回 `503`。

### SNN AI

- 支持流式回答、停止生成、历史记录、会话恢复与删除。
- 使用 Markdown 和 KaTeX 展示列表、代码块、表格与数学公式。
- 提供深度思考、联网搜索及 Agent 模式；界面按后端返回的能力状态启用功能。
- Agent 工作区支持上传、预览、下载，以及受限的文件编辑。
- 桌面侧栏与移动抽屉共享同一套交互，长内容在自身容器内滚动。

启动网站不代表模型服务已经连接，服务状态以实际接口返回为准。

### 神经网络笔记与火箭学习实验室

从拖动一条分类线开始，理解偏置、非线性与 ReLU；再进入火箭控制实验，观察网络如何做决策、如何根据反馈调整权重。

回收挑战与推理页在浏览器中运行公开的 PPO 权重和物理计算；训练页展示从初始化开始记录的 PPO 训练过程。页面中的 `y = x²` 小实验用于解释前向计算、误差与权重更新，不等同于真实 PPO 训练算法，也不代表模型已经学会稳定着陆。

模型来源、记录格式和复现说明见 [PPO 训练记录](docs/PPO-TRAINING-RECORD.md)。

### 社团日常与加入

- 社区通过技术小课（20 分钟方法分享）、项目冲刺（2–4 周组队交付）与开放交流推进实践。
- 招新流程接入线上入社笔试（`/join/interview`），加入方式与公众号二维码保留在首页 `#join` 板块。

## 技术栈

| 部分 | 实现 |
| --- | --- |
| 页面与组件 | Next.js 16 路由约定、React 19、TypeScript |
| 3D 与交互图形 | Three.js、React Three Fiber、Drei、SVG / Canvas |
| 构建 | Vinext + Vite |
| 网站运行时 | Cloudflare Workers + Assets |
| 样式 | CSS Modules、原生 CSS、统一 Design Tokens |
| 内容渲染 | react-markdown、remark-gfm、remark-math、KaTeX |
| 验证 | ESLint、TypeScript、Node.js Test Runner、Playwright |

具体版本以 [package.json](package.json) 和 [package-lock.json](package-lock.json) 为准。

## 本地运行

### 环境要求

- 推荐使用 **Node.js 24.16.0**，与 [.nvmrc](.nvmrc) 一致。
- 仓库声明的兼容版本为 Node.js `>=22.19.0`；固定版本的 DSH 不支持 Node.js 22.13.x。
- 使用 Node.js 配套的 npm，通过 lockfile 安装依赖。
- `npm run dev`、`npm run build` 和 `npm run verify` 含 shell 脚本；完整流程需要 Bash 与 GNU `timeout`。原生 PowerShell 可使用下面的 Windows 命令。

### Windows / PowerShell

在仓库目录执行：

```powershell
npm.cmd ci
powershell -ExecutionPolicy Bypass -File .\scripts\Start-Local.ps1
```

打开 [本地首页](http://127.0.0.1:5173/)。启动脚本固定使用 `127.0.0.1:5173`；保持终端运行，按 Ctrl+C 停止。

### Bash 环境

```bash
npm ci
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

### AI 服务配置

网站前端和 AI 服务独立启动。仅查看首页、资讯、神经网络笔记、运行火箭计算或调整 UI，不需要配置真实模型。

浏览器当前通过 [public/ai-config.js](public/ai-config.js) 中的公开入口访问 SNN API：

- 对话：`https://api.snnai.cn/api/ai`
- Agent：`https://api.snnai.cn/api/agent`

连接其他开发环境时，修改公开 API 配置并重启预览；不要把内部模型地址、访问凭据或服务密钥写入浏览器配置。服务部署与主机设置见 [AI 主机配置](docs/ai-host-setup.md)。

### Agent 文件能力边界

| 类型 | 已实现能力 |
| --- | --- |
| 文本与代码 | 读取、编辑、创建和下载；前端工作区支持直接文本编辑 |
| PDF | 上传、读取、提取；不修改原文档 |
| DOCX | 正文与表格文本预览；按段读取、精确替换及润色，支持跨格式片段匹配；保留文档结构与原有样式属性 |
| XLSX | 工作表发现、指定范围读取；批量修改已有数据单元格，保护公式；支持删除一条精确匹配的数据行 |
| XLS / XLSM、加密或外部链接工作簿 | 不支持相应的 XLSX 编辑流程 |

Excel 改值先通过 `workspace.spreadsheet.inspect` 读取工作表、范围与版本，再以 `operation: updateCells` 调用 `workspace.spreadsheet.patch`，每批最多 100 个已有单元格。公式与其他工作簿部件保留，打开 Excel 时重新计算；服务不计算公式结果。删除行仍要求唯一精确匹配。

Word 润色通过 `workspace.word.inspect` 分页读取，再用 `workspace.word.patch` 修改段内文字；建议逐短语修改以保留混合强调样式。文字变长可能改变换行、分页，不保证渲染结果完全一致。不支持旧版 `.doc`、页眉页脚或排版编辑。具体能力受服务配置与工具权限约束，详见 [Office 文件编辑](docs/OFFICE-EDITING.md)。

SNN 负责产品界面与 API 边界，DeepSeek Harness 提供底层 Agent 运行时。前端不直接连接内部运行时，公开 Agent 不提供任意 Shell 执行能力。

## 构建与验证

### Windows 前端验证

```powershell
npm.cmd run lint
npx.cmd tsc --noEmit --incremental false
npm.cmd run test:news
npm.cmd run test:ai-state
npm.cmd run test:neural-foundations
npm.cmd run test:rocket
npm.cmd run test:interview
npm.cmd run test:production-readiness
node --test tests/markdown-content.test.mjs
npx.cmd vinext build
node scripts/performance-budget.mjs
npm.cmd run test:production-artifact
```

Playwright 配置会在 Windows 优先寻找本机 Edge / Chrome。其他环境若缺少浏览器，可先执行 `npx playwright install chromium`。标准浏览器测试与 `test:rendered-html` 依赖 `workerd`（`startBuiltWorker`）提供 `127.0.0.1:3000` 构建产物服务；若在本地开发机只验证渲染页面，也可启动 Vite 开发服务器并设置 `SNN_BROWSER_BASE_URL=http://127.0.0.1:5173` 后运行：

```powershell
node --test tests/site-navigation.test.mjs tests/site-responsive.test.mjs
```

### 完整验证流程

在满足 shell 要求的环境中：

```bash
npm run verify
# npm test 是同一流程的别名
```

该流程包含 lint、神经网络课程测试、火箭测试、资讯测试、AI 状态测试、AI Node / Gateway 测试、构建、产物与页面渲染检查。Playwright 浏览器测试需另行运行。

| 命令 | 用途 |
| --- | --- |
| `npm run test:news` | 科技资讯解析、筛选与软降级 API 测试 |
| `npm run test:neural-foundations` | 神经网络课程几何与交互模型测试 |
| `npm run test:rocket` | 火箭物理、PPO 推理与训练热力图测试 |
| `npm run test:ai-state` | AI 会话状态机与响应式 CSS 契约测试 |
| `npm run test:interview` | 入社笔试接口与评分逻辑测试 |
| `npm run test:ai-node` | AI Node 与 Agent 服务测试 |
| `npm run test:ai-gateway` | 网关、访问边界与流式转发测试 |
| `npm run test:production-readiness` | 生产配置、密钥脱敏与部署产物校验 |
| `npm run test:browser-smoke` | Playwright 浏览器回归 |
| `npm run test:mobile-smoke` | 移动端回归 |
| `npm run test:workspace-edit-real-model` | 显式配置真实模型后的文件能力验证 |
| `npm run build` | 通过 shell 包装脚本生成生产构建 |
| `npm run test:production-artifact` | 检查 Worker 与 React 客户端产物 |
| `npm run gen:og` | 重新生成分享图，需要 Python 与 Pillow |

真实 Agent 测试需要固定版本的 DSH 构建产物；真实模型验证还需要单独配置模型服务。缺少前置条件时的 **skip 不等于通过**，模拟 API 的浏览器测试也不代表线上服务可用。CI 的 DSH 版本和启动方式以 [.github/workflows/ci.yml](.github/workflows/ci.yml) 为准。

## 设计约定

网站采用基于 Apple HIG（`apple-design-skill`）的分组界面系统与纯净纯色画布，通过排版层级、留白与交互实验建立识别度：

- **Token 管线**：[lib/design/tokens.ts](lib/design/tokens.ts) 是颜色、圆角、阴影、字体与动效参数的唯一来源；修改后运行 `node scripts/generate-design-tokens.mjs` 生成 [app/design-foundation.css](app/design-foundation.css)，再由 [app/design-tokens.css](app/design-tokens.css) 与 [app/globals.css](app/globals.css) 汇总导出。
- **外观与对比度**：浅色采用 Apple 分组灰/白（`#f2f2f7` / `#ffffff`），深色采用纯黑/深灰（`#000000` / `#1c1c1e`），强调色使用系统蓝（`#0071ec` / `#0974df`，正文链接 `#0062ce` / `#4da3ff`）；全站文本对在浅/深色模式下均满足 WCAG `≥ 4.5:1` 对比度，并响应 `prefers-contrast: more` 与 `prefers-reduced-motion: reduce`。
- **纯跟随系统主题**：遵循 Apple HIG 不向终端用户暴露应用内外观开关，完全跟随系统 `prefers-color-scheme`，并通过 `UnifiedNav` 中的 `matchMedia` 监听同步 `html[data-theme]` 与 `snn-theme-change` 事件供 Canvas/Three 组件使用。
- **双层材质边界**：内容层使用不透明表面卡片（无玻璃效果）；仅顶部导航、移动端展开菜单与快速跳转弹窗等浮动功能层使用常规 Liquid Glass（`backdrop-filter: saturate(180%) blur(20px)`），并在 `prefers-reduced-transparency: reduce` 下自动回退为不透明表面。
- **样式与布局约束**：[app/ai/ai-chat.module.css](app/ai/ai-chat.module.css)（聊天与工作区）受 `tests/ai-responsive-contract.test.mjs` 保护；全站媒体查询统一使用传统 `@media (max-width: ...)` 语法，兼容 Safari 等浏览器并防止 320px 窄屏横向溢出。

## 项目结构

```text
app/
├── _components/              # Markdown 等共享组件
├── _sections/                # 统一导航、快速跳转弹窗与社团活动数据
├── ai/                       # 对话、Agent 与文件工作区
├── design/calibrated-sheet/  # 首页首屏交互实验与实时现场板块
├── join/interview/           # 入社笔试、成绩查询与阅卷后台
├── learn/neural-networks/    # 神经网络几何与 ReLU 交互课程
├── news/                     # 科技资讯筛选与阅读页
├── play/rocket/              # 火箭回收挑战、推理与训练可视化
├── design-foundation.css     # 由 tokens.ts 生成的基础 CSS 变量
├── design-tokens.css         # 语义兼容变量入口
├── globals.css               # 基础样式与公共控件
├── layout.tsx                # 共享导航、预加载与页面元数据
└── page.tsx                  # 首页入口
lib/                          # Design Tokens、SNN API 客户端、资讯抓取、持久化与火箭计算
public/
├── assets/                   # Logo、二维码与分享图
├── fonts/                    # 自托管字体
└── rocket/                   # 模型权重与训练记录
ai-node/                      # 独立 AI 服务与 Harness 适配
cloudflare-ai-gateway/        # 独立网关实现
worker/                       # 网站 Worker 入口与资讯 API（news-api.ts）
shared/                       # 跨层共享常量与目录
scripts/                      # 启动、构建、Token 生成、预算检查与校验脚本
tests/                        # 单元、集成、契约与 Playwright 浏览器测试
docs/                         # 部署、实验与操作文档
```

## 部署

生产构建输出为：

```text
Worker: dist/server/index.js
Assets: dist/client/
Config: dist/server/wrangler.json
```

在已配置权限与生产环境的 shell 中执行：

```bash
npm run deploy:production
```

该命令依次完成构建、生产产物检查和 Cloudflare Workers 部署。配置、凭据和发布检查见 [生产检查清单](docs/production-checklist.md)。

- `NEXT_PUBLIC_SITE_URL` 用于生成站点分享元数据中的绝对地址。
- 浏览器 API 入口以 `public/ai-config.js` 为准；网站构建时将它内联进页面以避免额外阻塞请求，修改后需要重新部署。仅设置环境变量不会自动改写该文件。
- 首屏预算、按需字库和公开页面缓存规则见 [性能维护说明](docs/performance.md)。
- `.openai/hosting.json` 和 `vite.config.ts` 定义可选绑定与构建配置。
- 网站、AI Node 和网关是不同部署单元；网站构建成功不代表模型或 Agent 服务已就绪。
- 密钥和私有配置放在部署环境中，不提交到仓库。

## License

项目代码使用 [MIT License](LICENSE)。第三方字体与火箭资源另保留各自的许可说明，见 [public/fonts](public/fonts/) 和 [public/rocket/LICENSE.txt](public/rocket/LICENSE.txt)。

© 2026 SNN · Smart Neural Network
