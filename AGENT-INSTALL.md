---
description: "How an agent installs this bundle: read this file, then call plugin_manager install_bundle with this folder's absolute path."
---

# 给 Agent 的安装说明 / Install instructions for an agent

你被要求安装「聊天模式」(deepseek-chat) Agent preset。这个文件夹是一个完整、
自包含的 DSH bundle，**不需要**联网、npm、pnpm，也不需要手动改任何 profile 文件。

## 一句话

用 `plugin_manager` 工具，`action: "install_bundle"`，
`target` 填**本文件所在文件夹的绝对路径**（release zip 解压后的目录，或 `git clone`
出来的仓库目录都可以）。然后重启 DSH。

这个包里自带自检（不需要启动 DSH）：进入包目录跑 `node scripts/selfcheck.mjs`，
看到 `ALL PASS (selfcheck)` 即为通过。

## 步骤

1. 确定本文件夹的绝对路径 `P`（本文件 `AGENT-INSTALL.md` 所在目录）。
   路径必须是绝对路径；可以含空格和中文字符（release zip 解压目录、git clone 仓库目录都行）。
2. 调用：

   ```
   plugin_manager({ action: "install_bundle", target: "<P>" })
   ```

   - 若结果里出现 `pendingBuilds`：本包没有任何安装脚本，不需要批准；
     直接忽略或再次不带 `approvedBuilds` 调用即可。
   - 若结果含 `nextStep`：按 `nextStep` 说的做（通常是生效方式），不要自己手改
     profile 的 `package.json` / `cordis.patch.yml` / `node_modules`。
   - 若返回“已安装 / already-installed”：说明之前装过，直接进第 3 步。
3. 让改动生效：重启 DSH（桌面版退出后重开；CLI 重新运行 `dsh`）。
   bundle 的选择列表在安装时读取，热更新通常不会加载新 bundle。
4. 验证：`plugin_manager({ action: "list_bundles" })` 的输出里应有
   `dsh-chat-preset`，并处于已安装/启用状态。
5. 告诉用户：新建会话，在模式选择器里选「聊天模式」。

## 这个包里有什么

| 行 | 作用 |
|---|---|
| `preset-deepseek-chat` | 注册 preset id `deepseek-chat`，显示名「聊天模式」 |
| `persona` | 完整的聊天系统提示词（`complete: true`，不含编码/工作区上下文） |
| `compaction` 组 | 上下文压缩：`compaction-basic`、`command-compact`、`tool-result-pruner` |
| `tool-web` | 唯一可用的工具：`web_search` / `web_fetch`，默认不联网 |
| `context-guard` | 每个会话 50000 token 的有效窗口，到 95% 自动 `/compact` |

`context-guard` 这一行的 `name` 是本包的包名 `dsh-chat-preset`。`install_bundle` 会把
本文件夹作为链接依赖装进当前 profile（写入 profile 的 `package.json` 依赖和
`dsh.profile.bundles`），profile 的 `node_modules/` 里因此有指向本文件夹的链接；
preset 挂载时该包名会按这个链接解析到 `package.json` 的 `exports["."]`（即
`plugin/index.js`）。所以 release zip 解压到任意路径、或 `git clone` 的仓库目录都能用，
不需要在 row 里写盘符或绝对路径。

> 不要把它改成相对路径（`./plugin/index.js`）：preset 里嵌套的行名不会被 patch 加载器
> 锚定，而是按当前 profile 目录解析，整行导入会失败，界面显示
> `context-guard (./plugin/index.js): never started`。这是 1.4.2 修复的问题。
>
> 如果以后改包名：同步改 `package.json` 的 `name`、`exports["."]` 和这一行的 `name`。

## 自定义

- 改有效窗口：编辑 `cordis.patch.yml` 里 `context-guard.config.contextWindow`，重启 DSH。
- 改提示词：同一文件 `persona.config.prefix`。
- 改完自检：在包目录里跑 `node scripts/selfcheck.mjs`。它会依次做四件事：静态检查
  `package.json`（manifest 坏掉会让 preset 里每一行都加载失败）和 `cordis.patch.yml`；
  用假的 harness 服务跑一遍 `plugin/index.js` 的行为；必要时从 `app.asar` 解出
  harness 依赖树到 `app-asar-dsh/`；再用 DSH 自己的 `cordis-plugin-loader` 在临时
  profile 里走一遍 preset 的挂载路径，逐行导入并跑 `auditRows`。各步骤全部退出 0 时输出
  `ALL PASS (selfcheck)`。

  单项测试也可以单独跑：

  ```
  node scripts/static-check.mjs
  node scripts/run.mjs
  node --expose-internals scripts/simulate.mjs
  node plugin/tests/adversarial.mjs
  ```

  找不到 `app.asar` 时设 `DSH_APP_ASAR` 指向安装目录里的 `resources/app.asar`，或用
  `--bundle-dir` 直接跑 `scripts/simulate.mjs`。

## 卸载

`plugin_manager({ action: "remove_bundle", target: "dsh-chat-preset" })`，然后重启 DSH。

## 注意

- 这是用户级 bundle，装进当前 DSH profile（桌面版默认 profile 为 `desktop`）。
- 不要 `install_bundle` 后再手动 `pnpm install`：没有任何依赖需要安装。
- profile 里存的是指向本文件夹的链接依赖：安装后不要移动/删除文件夹；如果确实移动了，
  用新路径重新 `install_bundle` 一次，再重启 DSH。
