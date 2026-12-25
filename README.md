# LinkGo 1.0 Beta

LinkGo 是在本机运行的 Markdown 文章编辑器。写好一篇文章，按平台调整标题、简介和封面，再将图文保存为草稿、云文档或本地笔记。公开发布由你在目标平台完成。

[下载浏览器扩展](https://github.com/IvanCodesDev/Linkgo/releases) · [功能与平台清单](releases/1.0-beta.md) · [反馈问题](https://github.com/IvanCodesDev/Linkgo/issues/new/choose)

## 首次使用

1. 下载[浏览器扩展](https://ivancodesdev.github.io/Linkgo/downloads/linkgo-extension.zip)，将 ZIP 完整解压到固定目录。
2. 在桌面版 Chrome 打开 `chrome://extensions/`，Edge 打开 `edge://extensions/`。开启开发者模式，加载含 `manifest.json` 的解压目录。
3. 点工具栏的 LinkGo 图标，选择「打开文章编辑器」。编辑器随扩展安装，无需 Node.js。官网和[使用文档](https://ivancodesdev.github.io/Linkgo/docs/)在线访问。

原本机版与扩展版分别保存文章。切换前请备份文章库，再在新编辑器恢复为副本。卸载扩展前也请先备份。

## 可选的本机服务版

从 Obsidian 桌面插件直接发送笔记或使用自建飞书授权服务时，选择以下方式。

1. 准备桌面版 Chrome 或 Edge，以及 [Node.js](https://nodejs.org/) 24.13 或更高版本。
2. 按下方「从源码运行」启动项目。若已有本机服务版内测包，可解压后在 Windows 双击 `start.cmd`，或在解压目录运行 `npm start`。保持终端开启。
3. 在 Chrome 地址栏输入 `chrome://extensions/`，Edge 使用 `edge://extensions/`。打开开发者模式，选择「加载已解压的扩展程序」，选中项目里的 `apps/extension`。
4. 用同一浏览器打开[本地文章编辑器](http://127.0.0.1:5176/)，在「目标平台」旁点「设置」检查扩展连接。按[首次使用教程](https://ivancodesdev.github.io/Linkgo/docs/quick-start/)新建或导入自己的文章，选一个已登录的平台保存草稿。

本地链接在服务启动后可用。浏览器扩展和本机服务版使用相同的扩展标识，请选择一种安装方式。

## 分发前请留意

- 目前接入 24 个文章或讨论目标，另有飞书、语雀、Notion 和 Obsidian。账号权限、登录状态和编辑器变化都会影响实际保存效果。详见[使用文档](https://ivancodesdev.github.io/Linkgo/docs/)。
- 云文档会写入所选位置，请先核对访问范围。Obsidian 仅选择你希望写入的仓库，笔记和素材会保存在仓库的 `LinkGo` 目录。
- 显示「保存待确认」时，先点「核对分发结果」并检查平台草稿箱。确认没有同一份稿件后再重试，避免重复建稿。
- 浏览器按站点保存文章。请固定使用上面的编辑器地址。换电脑、浏览器配置或清除站点数据前，在「我的文章 → 备份与恢复」选择「备份全部」，另行保留外链图片原件。

## 更新、恢复与卸载

确认分发结束，导出备份并保留旧版目录，若正在使用本机服务版，在终端按 Ctrl+C 停止服务。将新版完整解压，沿用原扩展路径时请完整替换扩展文件并点「重新加载」。启动后刷新编辑器，核对文章、配图和扩展版本。

需要恢复时，在「备份与恢复」点「从备份恢复」，选择整库 ZIP，核对数量后点「恢复为副本」。同名文章会分别保留。登录状态和分发历史不随文章库迁移。

卸载时停止服务，在浏览器扩展管理页移除 LinkGo，再移走解压目录。**核对备份前请保留原浏览器的站点数据。**

## 从源码运行

在项目根目录执行以下命令。校验和打包还需要 Git 和 Python 3.12。

```sh
npm run setup
npm run setup:tests
npm start
```

扩展仍从 `apps/extension` 加载。在另一个终端运行 `npm run verify` 进行本地测试和构建，或运行 `npm run pack:beta` 完成完整检查并在 `dist/` 生成内测包和 SHA-256 校验文件。这些命令不会向真实账号分发。

## 官网静态托管

[官网发布工作流](.github/workflows/pages.yml)只发布 `apps/website/dist`，包括使用文档、插图、视频和浏览器扩展下载包。浏览器扩展包含内置编辑器，官网与文档通过线上链接访问。

1. 发布前检查 `git status --short -- apps/website`，确保新增页面、截图和删除的旧文件都随代码提交。构建只收录 Git 跟踪的文件。站内链接使用相对路径，确保在 `/Linkgo/` 下也能打开。
2. 安装上面的依赖后，运行 `node --test apps/extension-tests/dom/website.test.mjs` 和 `npm run build:website`。扩展或编辑器更新后，先运行 `npm run pack:extension`，核对 `dist/linkgo-extension.zip` 并提交两份相同的站点下载包。
3. 首次上线时，将审核过的改动推送到 `main`，在 [Settings → Pages](https://github.com/IvanCodesDev/Linkgo/settings/pages) 的 **Source** 中选择 **GitHub Actions**。
4. 每次发布都需在 [Actions](https://github.com/IvanCodesDev/Linkgo/actions) 选择 **Publish LinkGo website → Run workflow**，选择 `main`。普通推送不会触发发布。成功后从部署记录打开官网，检查首页、文档搜索和扩展下载。

## 反馈内测问题

请使用[问题模板](https://github.com/IvanCodesDev/Linkgo/issues/new/choose)，提供复现步骤、浏览器和扩展版本、目标平台及实际结果。请用不含敏感信息的短文复现，不要提交私密原稿、账号、令牌、Cookie 或带有私密链接的截图。
