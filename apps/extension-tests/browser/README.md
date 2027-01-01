# LinkGo 扩展的浏览器回归

这组用例运行本地官网下载目录里的扩展 ZIP，覆盖账号检查、原文导入、分发、草稿核对和浏览器重启。测试使用真实 Chromium 和扩展后台。图文场景使用 Tiptap 或 CodeMirror 6，站点页面、上传响应和保存结果由本机模拟，不需要平台账号。

## 运行

在仓库根目录准备工作台和测试依赖。浏览器测试独立安装，普通构建和扩展包都不需要 Playwright。

```sh
npm run setup
npm run setup:browser
```

若机器没有可用的 Playwright Chromium，可执行下面的命令，或将环境变量 `LINKGO_CHROMIUM` 设为支持加载本地扩展的完整 Chromium 可执行文件路径。

```sh
npm run install:chromium --prefix apps/extension-tests/browser
```

修改扩展或工作台后，先重新打包再跑测试。测试入口会先对照源码检查 ZIP。

```sh
npm run pack:extension
npm run test:browser
```

调试单个场景时可使用以下命令。直接运行 Node 会跳过 ZIP 和源码的一致性检查。需要查看进度时，可设置环境变量 `LINKGO_TRACE=1`。

多轮验证同时进行时，直接运行 Node 可指定单独构建的 `LINKGO_BROWSER_ARCHIVE` 和预期的 `LINKGO_BROWSER_SHA256`（小写十六进制）。浏览器用例和 `--import ./apps/extension-tests/packedExtension.mjs` 加载器都会在解压前校验摘要。运行 `npm run test:browser` 或 `npm run test:packaged` 时，始终使用经过源码校验的官网下载包。

```sh
node --test --test-name-pattern="persisted suffix" apps/extension-tests/browser/infoq.test.mjs
node --test --test-name-pattern="fourth preview" apps/extension-tests/browser/infoq.test.mjs
node --test apps/extension-tests/browser/infoqRecovery.test.mjs
node --test apps/extension-tests/browser/photoWorkbench.test.mjs
node --test apps/extension-tests/browser/huaweiCloudRecovery.test.mjs
node --test --test-name-pattern="stale preview" apps/extension-tests/browser/huawei.test.mjs
node --test --test-name-pattern="COS object" apps/extension-tests/browser/tencent.test.mjs
node --test --test-name-pattern="socket" apps/extension-tests/browser/aliyun.test.mjs
node --test --test-name-pattern="refresh" apps/extension-tests/browser/alliance.test.mjs
node --test --test-name-pattern="handoff" apps/extension-tests/browser/volcengine.test.mjs
node --test --test-name-pattern="frozen writer" apps/extension-tests/browser/volcengine.test.mjs
node --test apps/extension-tests/browser/writerTimeout.test.mjs
node --test apps/extension-tests/browser/workbench.test.mjs
node --test apps/extension-tests/browser/accountAccess.test.mjs
node --test apps/extension-tests/browser/creatorFlow.test.mjs
node --test apps/extension-tests/browser/articleFlow.test.mjs
node --test apps/extension-tests/browser/technicalDrafts.test.mjs
node --test apps/extension-tests/browser/techCommunity.test.mjs
node --test apps/extension-tests/browser/publication.test.mjs
node --test apps/extension-tests/browser/baijiahao.test.mjs
node --test apps/extension-tests/browser/longArticle.test.mjs
node --test --test-concurrency=1 --test-name-pattern="long manuscript" apps/extension-tests/browser/technicalDrafts.test.mjs apps/extension-tests/browser/techCommunity.test.mjs
```

## 验证更新后能否接着核对

在同一份临时 Chromium 配置中，先用上一个扩展包操作，关闭测试浏览器后换成当前官网下载包，再打开原来的任务。适用于换包后草稿能否找回、已上传的图会不会重传等问题。它不修改个人浏览器。

直接运行 Node，指定前一版的 ZIP 路径和对应构建记录中的小写 SHA-256。仅选择确实会重启浏览器的用例。以下是 PowerShell 示例，变量只在这个脚本块的执行期间用于本轮测试。

```powershell
& {
  $oldPath = $env:LINKGO_UPGRADE_FROM
  $oldHash = $env:LINKGO_UPGRADE_SHA256
  try {
    $env:LINKGO_UPGRADE_FROM = (Resolve-Path -LiteralPath "dist/previous/linkgo-extension.zip").Path
    $env:LINKGO_UPGRADE_SHA256 = "替换为上一版构建记录里的64位摘要"
    node --test --test-concurrency=1 --test-name-pattern="partial Aliyun reply|photos swapped across paragraphs" apps/extension-tests/browser/workbench.test.mjs apps/extension-tests/browser/infoqRecovery.test.mjs
  } finally {
    $env:LINKGO_UPGRADE_FROM = $oldPath
    $env:LINKGO_UPGRADE_SHA256 = $oldHash
  }
}
```

测试要求两个包的扩展标识相同，且至少一份扩展脚本内容有变化。重启后由扩展后台读回变更脚本，比对实际加载的内容。日志会显示两个包的摘要和脚本文件名。常规 npm 回归不读取这两个变量。

## 如何判断结果

- `photoWorkbench.test.mjs` 用打包编辑器分别创建九图和十二图稿件，同一任务勾选 InfoQ 和华为云开发者社区。模拟 InfoQ 刷新中断和第 4 张图停在临时预览，华为云延迟提供上传控件。检查重启后仅补缺图、每篇只保存一次。升级复验可选择 `restart before repairing the suffix`。
- `infoq.test.mjs` 先保留 4 张图中的最后两张。若只是图片链接续签，可补前两张。若重启后调换两张已存图片，必须在上传前停下。
- 抖音、X、微信公众号和 CSDN 在首次返回游客页面、稍后恢复会话时，应自动识别登录状态。遇到明确退出、登录过期、需要验证和没有长文权限时，分别检查提示。抖音和 X 还覆盖长文写作页整页跳转、配图换序和重启后按原编号核对。
- 账号窗口测试覆盖暂时残留的旧头像、延迟出现的账号菜单、隐藏控件和切回工作台后继续复查。阿里云和小红书还模拟扩展请求显示游客、创作者页面已登录与确实未登录两种情形，核对工作台分发次数。
- 小红书长文检查账号查询被限流、响应不完整、写作页发生变化及存在多个保存入口的情形。保存前须再次核对当前账号、标题、正文和配图位置，检查异常时不点击暂存。
- 从模拟的公众号和 CSDN 文章页打开扩展弹窗，点「导入到文章编辑器」。分别投递到另一来源平台、掘金和知乎。核对七个图片位置、各自的图注、链接、代码与末段。另一组让四张不同的图重复出现，并启用浏览器默认的后台定时器限制。刷新后逐篇打开草稿，核实每个目标只提交一次。
- `sourceRefresh.test.mjs` 在弹窗打开后更新原文，检查后到段落、同地址刷新、标题变化与只剩预览的页面。另用七张实际宽度不同的图，验证原地址失效、懒加载和多尺寸图片经弹窗进入文章编辑器，再分发到掘金后的顺序及图注。
- `sourceTechFlow.test.mjs` 从两种原文页进入同一个工作台任务，并行发送到 InfoQ 与华为云。每个目标都单独核对图序、代码块、标题和图注，刷新后不再保存。
- `clipboardFlow.test.mjs` 通过浏览器粘贴事件导入腾讯文档和钉钉文档的片段，使用测试数据构造剪贴板，保持系统剪贴板不变。分发至 CSDN 核对三张图片和正文。另模拟原图拒绝访问，验证只在缺图位置留下可补选的标记。
- 启元机器人开发者社区、开源中国、51CTO 使用同一份含表格、代码、两级标题和重复配图的技术稿。分别模拟上传中断、重复地址及账号切换。启元核对已保存的封面和图序，开源中国区分临时故障和限流，51CTO 只核对可唯一辨认的原稿。模拟响应头到达前断线时，单独记录浏览器请求和本机服务收到的请求，防止把连接重试误算为第二次点击。
- 博客园、魔搭社区、飞桨 AI Studio 重启后可接续已经核实的上传。改动已保存的图片次序会使核对失败，原稿恢复后无需再次提供本地图片。魔搭另测上传签名变化而存储位置相同的情况，第二个文件不得覆盖第一个。
- 六个技术社区各有一篇万字长稿，12 张不同的图共出现 14 次。在第 10 张上传时中断，重启浏览器后从第 10 张继续。检查前 9 张没有重传，十段正文、配图顺序和末段都在。
- 微博、哔哩哔哩、头条号和百家号复用同一篇万字长稿，检查上传中断后能否在重启后接续。把读回稿件的两张图片互换，单独改变图片尺寸参数或签名。检查平台返回的长编号、保存次数和账号切换时的行为。
- 百家号分别模拟取得编号、保存响应中断的两种情况。同名稿的字数和图片数量一致，配图不同，不能据此确认成功。
- 小红书通过 Tiptap 粘贴正文和相邻的两张图。暂存离开后从新的页面打开，检查图序、末段和账号。已有同名稿、返回不完整的账号资料或切换账号时，检查暂存按钮没有被点击。
- InfoQ 用不同的像素宽度标记各张图片，逐次核对上传、保存和重新打开后的顺序。页面刷新用例要求保留已保存的两张图，只补缺失的两张，整次任务只进入一次新建入口。
- InfoQ 另测初始空页冻结、控件重建、跨段落换图以及连续十二张图都依赖浏览器绘制的情况。含代码的十二图稿必须只切前台一次，重开后即使链接重新签名也要图序和代码同时匹配。
- 前后台测试使用 Chromium 自己的页面可见状态。后台预览等待绘制、用户提前切换标签页、用户在绘制时切走是三个独立场景。只看最终的保存结果会漏掉焦点变化。
- 华为云分别走文件选择和粘贴流程，核对保存次数、正文链接、简介与封面。预览期间修改标题的用例必须保持零次提交。
- 华为云九图稿模拟文件入口延迟 3.4 秒才启用。另测临时预览不消失、不同配图返回同一地址、账号变化、保存跳转、多个草稿编号和延迟回填其他稿件。
- 腾讯云用 CodeMirror 6 重放连续七张图的上传。检查第二张图没有插入、输入框重建、重复返回前一张图的地址，以及恢复旧稿时的行为。嵌套在工具栏里的同一保存按钮只能点一次。
- 阿里云分别统计页面调用保存的次数和本机服务收到的请求数。复用的连接在返回响应头前断开时，Chromium 可能在传输层重发。用例要求页面只调用一次保存，重复交接同一任务不再产生请求。上传时另测同一张图重复使用、两张图取得相同的展示地址，以及上传地址仅签名不同的情况。
- 华为开发者社区模拟多个 Angular 根节点和编辑器服务。上传时刷新页面后只补未确认的文件，拿到编号后只读回原稿。正文截断、图片占位错序、不同图片返回同一地址时，在调用保存前停止。
- 火山引擎分别记录写作页和社区首页的账号查询。临时游客、明确退出、账号切换、平台要求验证和服务异常分别断言。另用 Chromium 的页面生命周期控制冻结原写作页，验证只在上传前更换一次写作页。只调用本地草稿接口，回读失败时不得重发。
- 工作台联测从扩展内置编辑器开始，通过文件选择框插入七张可区分的图片，勾选四个技术社区并执行分发。火山引擎为第二张图重复分配第一张的位置时，须重新申请位置。刷新后从历史记录进入四份草稿，逐一核对正文、图片顺序和提交次数。另有两组两图用例，分别验证阿里云只收到部分正文时重启 Chromium 后能直接打开对应原稿，以及火山引擎账号查询卡住后可单独重试。
- `cloudDrafts.test.mjs` 使用真实的扩展连接页和本机接口。Notion 核对 105 个内容块及丢失追加回执，飞书检查图片块对应关系，语雀模拟重启后在原私密文档中续传。
- `driveImport.test.mjs` 通过工作台的 Word 导出器生成 DOCX，对比钉钉文档、腾讯文档和飞书个人版实际接收的字节。覆盖目录变化、账号切换、文件选择器冲突，以及中断后同名文件的正文或链接不符。
- `obsidian.test.mjs` 在浏览器临时目录中用原生文件句柄写入 Markdown 和两张图片，检查同名避让、切换仓库、写入冲突和重启后的补写。不会选择或修改用户的 Obsidian 仓库。
- `pressDrafts.test.mjs` 覆盖搜狐号和网易号的长文、图片乱序、接口只返回部分数据、切换账号、导入中跳转、失去草稿编号后的列表核对。网易号接收工作台生成的 DOCX，站点导入后的 HTML 由测试页面模拟。
- `forumPosts.test.mjs` 覆盖谷歌开发者社区的独立讨论草稿和微软社区的版块自动草稿。检查账号、配图、源码窗口，以及只读回查时的提交次数。
- `postDrafts.test.mjs` 覆盖 Reddit 的社区与个人资料、Stack Overflow 自动保存。复现场景包含旧稿延迟恢复、账号变化、编辑区替换、代码缩进变化和重启后核对。
- `writerTimeout.test.mjs` 在 Chromium 中暂停公众号或阿里云已提交的页面，重启浏览器后用原任务再查，断言没有再次建稿。另在公众号首页和掘金重开页暂停只读检查，验证账号恢复和已存编号复用。
- 每个用例使用临时浏览器资料目录和独立本机 HTTPS 服务。仅测试进程将指定域名映射到回环地址，其他域名不解析。不会连接个人浏览器，也不读取个人账号。

测试能复现浏览器节流、编辑器选区和本地草稿恢复问题。第三方页面改版、线上传输、账号权限和平台限流仍需在获准的测试账号上单独验收。
