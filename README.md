<p align="center">
  <img src="apps/website/assets/linkgo-mark.svg" width="90" alt="LinkGo">
</p>

<h1 align="center">LinkGo</h1>

<p align="center"><strong>把创作留给自己，把搬图和适配交给 LinkGo</strong></p>
<p align="center">内置 Markdown 编辑器的浏览器扩展，无需启动本地服务。<br>直接写稿或导入文章，按平台微调标题、简介与封面，一键同步至 35 个平台的草稿箱、云文档或本地笔记。</p>

<p align="center">
  <a href="https://github.com/IvanCodesDev/Linkgo/releases/tag/v1.2.1-beta"><img src="https://img.shields.io/badge/LinkGo-1.2.1%20Beta-FF6146?style=flat-square" alt="LinkGo 1.2.1 Beta"></a>
  <a href="https://ivancodesdev.github.io/Linkgo/install/"><img src="https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge-2684C7?style=flat-square" alt="Chrome 和 Edge"></a>
  <a href="https://ivancodesdev.github.io/Linkgo/docs/editor/"><img src="https://img.shields.io/badge/Editor-Markdown-287E72?style=flat-square&amp;logo=markdown&amp;logoColor=white" alt="Markdown 编辑器"></a>
</p>

<p align="center">
  <a href="https://github.com/IvanCodesDev/Linkgo/releases/download/v1.2.1-beta/linkgo-extension.zip"><strong>下载浏览器扩展</strong></a> ·
  <a href="https://ivancodesdev.github.io/Linkgo/">项目官网</a> ·
  <a href="https://ivancodesdev.github.io/Linkgo/docs/"><strong>使用手册</strong></a> ·
  <a href="https://ivancodesdev.github.io/Linkgo/platforms/">支持平台</a> ·
  <a href="https://ivancodesdev.github.io/Linkgo/changelog/">更新记录与历史版本</a> ·
  <a href="https://github.com/IvanCodesDev/Linkgo/issues/new/choose">反馈问题</a>
</p>

<p align="center">
  <a href=".github/readme/workspace.jpg"><img src=".github/readme/workspace.jpg" width="100%" alt="LinkGo 文章编辑器中预览《我做了一个软著 Skill，可以一键生成申请材料》，右侧已选微信公众号、稀土掘金和知乎"></a><br>
  <sub>示例文章 · <a href="https://blog.csdn.net/2401_83830408/article/details/163854815">我做了一个软著 Skill，可以一键生成申请材料</a> · <a href=".github/readme/skill-article.zip?raw=1">下载示例节选（含配图）</a></sub>
</p>

## 快速开始

1. **安装扩展**　[下载扩展](https://github.com/IvanCodesDev/Linkgo/releases/download/v1.2.1-beta/linkgo-extension.zip)并解压，在 Chrome 或 Edge 中开启开发者模式，加载包含 `manifest.json` 的目录。已安装的用户请按[更新说明](https://ivancodesdev.github.io/Linkgo/install/#update)保留原稿。
2. **导入文章**　点击工具栏的 LinkGo 打开编辑器，直接写稿，或点击「导入」后拖入上方示例 ZIP（无需解压）。也可以在 CSDN 原文页点击 LinkGo，选择「导入到文章编辑器」。
3. **检查并分发**　核对配图、勾选目标平台，点击「分发前检查」预览各平台的标题与格式。仅试用示例时，点「返回编辑」即可。

> 分发自己的文章时，确认无误后再发送。**最终公开发布由你在目标平台完成**。云文档会直接写入所选位置，请提前核对访问权限。

## 核心功能

<table width="100%" align="center">
  <tr>
    <td width="460" align="center" valign="top">
      <a href="apps/website/assets/guide/article-files.png"><img src="apps/website/assets/guide/article-files.png" width="100%" alt="文章文件窗口按正文行号列出配图，可定位和替换图片"></a><br>
      <a href="https://ivancodesdev.github.io/Linkgo/docs/editor/#check-images"><strong>检查与替换配图</strong></a><br>
      <sub>按行号找到缺图，一次替换文中所有相同的图片。</sub>
    </td>
    <td width="460" align="center" valign="top">
      <a href="apps/website/assets/guide/dispatch-review.png"><img src="apps/website/assets/guide/dispatch-review.png" width="100%" alt="分发前检查中展开微信公众号，单独调整本次分发的标题和简介"></a><br>
      <a href="https://ivancodesdev.github.io/Linkgo/docs/distribution/#preflight"><strong>按平台调整稿件</strong></a><br>
      <sub>只为公众号修改标题和简介，其他平台沿用原稿。</sub>
    </td>
  </tr>
</table>

## 使用手册

当前版本支持 **35 个分发目标**，覆盖内容平台（微信公众号、CSDN、稀土掘金、知乎等）、云文档（飞书、Notion 等）与本地笔记（Obsidian）。各平台的保存方式、格式限制与常见问题详见[官网使用手册 →](https://ivancodesdev.github.io/Linkgo/docs/)

[安装扩展](https://ivancodesdev.github.io/Linkgo/install/) · [首次分发](https://ivancodesdev.github.io/Linkgo/docs/quick-start/) · [编辑与配图](https://ivancodesdev.github.io/Linkgo/docs/editor/) · [平台与分发方式](https://ivancodesdev.github.io/Linkgo/docs/distribution/) · [备份与恢复](https://ivancodesdev.github.io/Linkgo/docs/editor/#backup)

## 本地开发

需要 Git 和 [Node.js](https://nodejs.org/) 24.13+，测试与打包另需 Python 3.12。

```sh
git clone https://github.com/IvanCodesDev/Linkgo.git
cd Linkgo
npm run setup
npm start
```

在浏览器扩展管理页加载 `apps/extension`，打开[本地文章编辑器](http://127.0.0.1:5176/)。扩展版与本机服务版使用同一扩展标识，文章库各自独立。请二选一安装，切换或卸载前先[备份文章库](https://ivancodesdev.github.io/Linkgo/docs/editor/#backup)。

<details>
<summary>测试、打包与官网发布</summary>

首次测试前运行 `npm run setup:tests` 安装测试依赖。修改扩展或编辑器后，请先运行 `npm run pack:extension`，再核对下载包。模拟分发无需登录，不会写入真实账号。

| 命令 | 用途 |
| --- | --- |
| `npm run verify` | 运行本地测试，构建编辑器和官网，校验扩展包 |
| `npm run test:clipboard -- --matrix` | 轮换 35 种剪贴板来源，检查混合图文两次 ZIP 导出、恢复后的内容与图片位置 |
| `npm run test:tech -- 0 --packed` | 用下载包中的扩展模块模拟博客园、魔搭和飞桨的多图中断恢复与草稿核对 |
| `npm run test:packaged` | 从下载包加载扩展模块，运行整套测试 |
| `npm run setup:browser` 和 `npm run test:browser` | 用 Chromium 加载安装包，模拟平台响应，验证导入、分发与中断恢复。详见[浏览器回归说明](apps/extension-tests/browser/) |
| `npm run pack:extension` | 生成 `dist/linkgo-extension.zip` 并更新站点下载包 |
| `npm run pack:beta` | 完成校验，在 `dist/` 生成内测包和 SHA-256 校验文件 |
| `npm run build:website` | 构建官网到 `apps/website/dist` |

[持续集成](.github/workflows/verify.yml)会在推送和拉取请求时运行。官网需在 [GitHub Actions](https://github.com/IvanCodesDev/Linkgo/actions/workflows/pages.yml) 中手动选择 `main` 分支运行[发布工作流](.github/workflows/pages.yml)。

</details>
