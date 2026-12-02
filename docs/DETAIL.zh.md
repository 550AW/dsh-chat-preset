# 聊天模式

一个以对话为中心的 DeepSeek Harness Agent 预置。当你想把事情讨论清楚，而不是把任务交给编码智能体时，选它。

## 预置包含什么

| 行 | 包 | 作用 |
| --- | --- | --- |
| persona | `@deepseek-ai/dsh-persona` | 完整系统提示词，不注入运行时上下文 |
| compaction 组 | `compaction-basic`、`command-compact`、`tool-result-pruner` | 让长对话仍能放进上下文窗口 |
| tool-web | `@deepseek-ai/dsh-tool-web` | `web_search` 与 `web_fetch` |
| context-guard | `dsh-chat-preset` | 本会话 50K 有效上下文窗口：接近上限时自动压缩，不在对话里插提示 |

context-guard 行用本 bundle 的包名 `dsh-chat-preset` 命名，不用相对路径。`config.plugins`
里的行不会被锚定到 patch 文件，相对写法 `./plugin/index.js` 会从 profile 目录解析并以
`ERR_MODULE_NOT_FOUND` 失败（界面上显示 `context-guard (./plugin/index.js): never started`）。
`install_bundle` 会把 bundle 链接进 `profile/node_modules/`，在那里裸包名经 `exports["."]`
解析到 `plugin/index.js`，任何安装布局都成立。

除此之外不挂载任何东西，所以模型不会看到文件、终端、代码执行、子代理、工作流、后台任务、定时任务、目标、待办、计划、技能或 Office 工具。

## 50K 上下文窗口

DSH 的上下文窗口是供应商路由上的全局设置（`deepseek-flash` 为 1M），预置无法单独修改它。本预置用 context-guard 行在会话层模拟一个窗口：

- 窗口与压缩阈值都直接显示在输入框旁的上下文标尺上，对话里不插入任何说明文字；
- 每次请求前估算“下一次请求会有多大”（上下文计量器最近一次实测值 + 计量器尚未计入的新消息）；
- 一旦估算值超过窗口的 `compactRatio`（默认 0.95，即 50K 窗口下的 47500 token），就调用与 `/compact` 完全相同的压缩流程，把较早的历史总结成一条摘要，然后继续回答；
- 压缩失败或历史已无法再压缩时，最多再重试 `compactRetries` 次（默认 2 次）便停止，绝不因为压缩而拒绝回答；
- 压缩在后台进行时，请求会等待它完成再发出。

改窗口长度：编辑本 bundle 的 `cordis.patch.yml` 中 `context-guard.config.contextWindow`（单位 token，最小 1024），保存后重启 DSH 生效。窗口与阈值改完重启后，标尺会显示新的数字。

## 只在需要时联网

聊天模式默认不联网。只有你明确要求搜索、或明确要求最新信息时，它才会调用 `web_search`；只有你明确要求读取某个页面时，它才会调用 `web_fetch`。它会标注引用的来源，然后回到普通对话。

## 越聊越省

每条搜索结果都只整理成一行：标题、日期、一句话和链接，不复制整页内容、不重复之前写过的行。每次搜索后它会说明这次有没有带来新信息；没有新信息就停止搜索。这样长对话里的历史只增长很少，模型不用一遍遍重读整段网页。

## 限制

- 它不能读取、写入、运行或修改你机器上的任何东西；如果被要求这么做，它会说明本预置只负责聊天，并建议你切换到具备编码能力的预置。
- 联网搜索需要搜索服务可用；若当前没有可用的搜索服务，那一步的 `web_search` 工具就不会被提供。
- `web_fetch` 之外的上网方式（点击、登录、脚本抓取）在本预置中不可用。

## 已知边界

- 代理团队（Agent Teams）的任务板工具属于基础组合，由会话的「Use Agent Teams」模式决定是否出现在模型步骤中；本预置通过系统提示词明确禁止使用任何委派与任务板能力。
- 50K 是按 DSH 上下文计量器的保守估算（每 4 个字符约 1 token）控制的，不是模型侧的真实 token 计数；真实计数略高或略低都属正常。

## Token 预算

聊天模式每一次请求的固定开销只有三块：persona（即全部系统提示词，约 300 token）、两个工具 schema（约 580 token）、对话历史；不注入运行时上下文、不注入工具指引段落、不每步注入时钟行。一次搜索最多带回 3 条摘要、每条不超过 500 字符，结果在对话变长后被裁剪成 3200 + 800 字符；一次网页读取上限 20000 字符。

## 自检

在包目录里跑一条命令即可：`node scripts/selfcheck.mjs`（纯 Node，不需要启动 DSH）。

它依次做四件事：

1. `scripts/static-check.mjs`——只读检查不依赖 DSH 的部分：`package.json` 是合法 JSON、
   版本号存在、`dsh.bundle.patch` 指向存在的 patch、`files` 白名单、patch 里每行都有名字、
   名字里没有本机绝对路径。`package.json` 一份坏 JSON 就足以让 preset 里每一行都加载失败，
   而界面上只会留下一条 `never started`。
2. `scripts/extract-app-asar.mjs`——`app-asar-dsh/` 不存在时，从 `$DSH_APP_ASAR`
   （默认本机安装目录）解出 harness 的依赖树，每个文件都按 asar 头里的 SHA-256 校验。
3. `scripts/run.mjs`——用假的 harness 服务驱动 `plugin/index.js`：投射窗口、到阈值时
   调 `/compact`、失败重试与放弃、其它 preset 的会话不受影响、通知只出现一次。
4. `scripts/simulate.mjs`——用 DSH 自己的代码重演预设的挂载：先搭一个临时“已安装 profile”
   （bundle 链接到 `node_modules/`、`@deepseek-ai/*` 依赖就位，与 `install_bundle` 的产物一致），
   再由 `dsh-app-boot` 解析 patch、真实 `cordis-plugin-loader` `EntryTree` 逐行导入，
   最后跑 `dsh-agent-preset-registry` 的 `auditRows`。所有行都导入、审计里没有 `never started`
   才算通过。`--raw`（跳过已安装布局，相对 `./plugin/index.js` 会复现 `ERR_MODULE_NOT_FOUND`）
   和 `--break-manifest`（临时破坏一份 manifest）是负对照：它们必须失败，用来证明这套检查
   真的能抓到问题。

所以加载不进来的行，会在 DSH 显示 `never started` 之前就在这里报出来。
