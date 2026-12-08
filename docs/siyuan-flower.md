# 思源笔记与 flower 联动

思源保存完整的本地知识库，flower 展示明确选中的公开笔记。可以手动更新，也可以在 Windows 上启用每 5 分钟检查的自动更新。思源本身的本地自动保存与网页发布是两个独立步骤。

## 日常记录与公开内容

- 在思源中创建文档、插入图片、编辑公式和图表，内容先保存在本地工作空间。
- 用文档树组织层级，用标签和块引用连接知识点。
- 准备分享时，把整篇文档加入本地发布清单，并在文档自定义属性中设置 `flower-publish` 为 `true`。两项同时满足才能发布；未列入的文档不会被自动扫描、导出或发布。
- 草稿继续保存在思源中。新建文档默认没有公开属性，也不会自动加入清单。
- 基础导出脚本只生成公开副本；更新脚本带 `--publish` 才会提交和推送。两者都不修改思源原稿。

完整工作空间不要放进 flower 的公开仓库。发布清单放在已被 Git 忽略的 `.qa/` 目录内；工作空间路径和 API Token 都不应提交到仓库。

## 配置发布清单

在项目中创建 `.qa/siyuan-publish.json`。示例中的文档 ID 和工作空间路径需要替换为自己的实际值：

```json
{
  "workspaceDir": "C:/Users/你的用户名/Documents/SiYuan/flower-notebook",
  "apiUrl": "http://127.0.0.1:6806",
  "documents": [
    {
      "id": "20261208120000-abcdefg",
      "slug": "siyuan-learning-demo",
      "title": "学习笔记体验",
      "description": "图片、公式、图表与笔记引用的示例。",
      "pubDate": "2026-12-08",
      "category": "知识库体验",
      "tags": ["思源笔记", "学习"],
      "featured": false
    }
  ]
}
```

文档 ID 可以在思源的文档菜单中复制块 ID，或从 `siyuan://blocks/` 开头的链接中取得。这里必须填写希望公开的整篇文档 ID，不要填写文件夹、笔记本或工作空间路径。`slug` 必须使用 `siyuan-` 开头的小写英文、数字和连字符，并且各篇不能重复。

通过 API 设置时，属性完整键名为 `custom-flower-publish`，值必须是字符串 `"true"`；思源界面会自动加 `custom-` 前缀，界面中只填 `flower-publish`。设置 `flower-status` 为 `draft` 或 `private` 也会暂停整批更新。移除公开属性同样暂停，避免误发。**停止更新不会撤回此前已公开的网页或 Git 历史。**

清单中的标题、摘要、日期、分类和标签用于 flower；正文来自对应思源文档。以后修改思源文档标题时，也可以同步调整清单中的公开标题。

## 导出、预览与发布

### 便捷更新

Windows 思源右侧的花朵图标可打开 **flower 发布** 侧栏：

- **检查变化**：预检查清单和公开权限，显示各篇变化，不上传。
- **立即更新**：检查并构建选定公开笔记，上传后等待 GitHub 部署。
- **自动更新开关**：暂停或恢复每 5 分钟后台检查；关闭侧栏不会暂停自动更新。
- **状态**：分别显示后台检查、上传和网页更新时间，不把无变化检查当作新发布。

桌面的命令快捷方式已移除。首次启用插件时，思源会要求在「设置 → 集市」手动阅读并确认信任；插件仅在 Windows 桌面主窗口提供执行入口。本机网站路径保存在用户的 `%LOCALAPPDATA%/flower-sync/plugin.json`，不写入公开仓库，也不随笔记同步到手机。

已配置本机发布清单后，可使用统一的更新脚本。默认只检查思源中选定的笔记，不写文件，也不访问 GitHub：

```powershell
node scripts/update-siyuan-flower.mjs
```

确认准备公开后执行：

```powershell
node scripts/update-siyuan-flower.mjs --publish
```

**`--publish` 表示上传公开内容，不只是导出。** 它会依次预检查清单、显示选中的标题、导出公开副本、检查和构建网站，然后仅暂存本次文章及实际引用的附件，提交并推送到 flower 的公开 GitHub 仓库。推送后，GitHub Actions 会自动部署；以脚本给出的 Actions 页面显示成功为准。

脚本要求当前为 `main` 分支，暂存区没有已有更改，也没有正在进行的合并、变基或冲突。它不会自动切换分支、解决冲突或强制推送。没有内容变化时，不创建新提交；仍会尝试推送已有本地提交，方便重试先前因网络中断而失败的上传。

若运行中失败，终端会说明停在哪一步，以及是否已经生成本机副本、暂存或提交。思源原稿不会被这个脚本修改。

### 每 5 分钟自动更新

Windows 本机可安装当前用户的计划任务，无需购买服务器，不保存账号密码：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manage-siyuan-sync.ps1 install
```

任务登录后及每 5 分钟检查一次，只有思源桌面程序运行且本机接口可用才执行。它检查清单、工作空间和公开属性；内容没有变化时跳过构建、提交和网络推送。有变化时生成公开副本、检查构建并推送，由 GitHub Actions 更新网页。最多需要约 5 分钟检查等待，再加 GitHub 构建时间，并非逐字实时协作。

自动模式仅允许当前 `main` 与远程相同，或重试自己明确记录的待传提交；不会顺带推送人工创建的其他本地提交。推送失败可在下次重试，但若待传后笔记已修改、取消公开、远程有新提交或项目有未提交修改，会暂停，交由手动核对，避免把被删除的旧内容补传到公开历史。网络在提交前不可用时不写出或上传本次副本。

电脑休眠、关机或思源退出时不会更新。已上线的 flower 仍可访问。安卓端的修改须先同步到这台 Windows 思源，发布器才能看见；本功能不负责多设备笔记同步。

暂停、恢复和查看状态：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manage-siyuan-sync.ps1 disable
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manage-siyuan-sync.ps1 enable
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manage-siyuan-sync.ps1 status
```

暂停只停止后续检查，正在进行的发布允许完成；暂停后再编辑公开示例，可以保留未发布的修改。后台只记录时间、状态和退出码，日志位于当前用户的 `%LOCALAPPDATA%/flower-sync/`，不记录笔记正文或认证信息。需要查看详细错误时，可在侧栏点击「检查变化」或「立即更新」，展开「本次操作详情」。

flower 网页右上角显示当前网站版本的更新时间，统一使用北京时间。该时间在构建时固定，刷新网页不会变成访问时间。插件通过只读的 `site-status.json` 确认网页版本；上传成功与网页部署完成分别显示。

手工测试一次与后台相同的检查：

```powershell
node scripts/update-siyuan-flower.mjs --publish --auto
```

### 分步操作

先打开思源，保持它运行。在网站项目目录的终端中先进行只读预检查：

```powershell
node scripts/publish-siyuan.mjs --dry-run
```

确认清单和结果正确后，导出到本机网站项目：

```powershell
node scripts/publish-siyuan.mjs
```

输出的 Markdown 位于 `src/content/blog/siyuan-*.md`，只有文章实际引用的附件会复制到 `public/images/siyuan/`。每个附件文件名带内容摘要，避免覆盖同名但内容不同的文件。默认单文件上限为 20 MiB，大视频等资源适合放到单独的存储服务后添加链接。

本机已安装依赖时，可以直接启动网站预览：

```powershell
node node_modules/astro/bin/astro.mjs dev --host 127.0.0.1 --port 4321
```

打开终端显示的本地网址，检查文章、图片、公式和跳转。确认后再提交网站更新：

```powershell
git add src/content/blog public/images/siyuan
git commit -m "更新思源公开笔记"
git push
```

GitHub Actions 成功后，[flower](https://flowerkid-1.github.io/) 就会更新。导出脚本会覆盖自己之前生成的相同文档副本，所以后续正文应在思源里修改。

## 数学、图表与引用

思源原稿可以使用它的公式编辑功能。发布脚本会把 Markdown 导出中的行内数学转换为 flower 支持的 `\(...\)`，保留独立公式和代码块。网站正文中的变量应呈现为数学排版，例如圆的半径 \(r\) 与面积 \(A\)：

$$
A = \pi r^2
$$

Mermaid 等图表代码会保留到公开副本中；网站是否直接渲染相应图表，由 flower 的图表组件决定。复杂挂件和数据库不是通用 Markdown，不能假设所有思源功能都能原样发布。

普通笔记引用会按以下规则转换：

- 引用目标也在发布清单内：转换为 flower 中对应文章的链接。
- 引用目标是已选文章中的段落：目前跳转到该文章，思源内部的精准块定位仍保留在原稿中。
- 引用目标没有公开：替换为“未公开笔记”，不会自动导出目标正文。

查询嵌入或数据库块可能在思源导出时展开其他笔记，所以脚本会停止导出这类文档。要发布时，先把相关内容整理成普通文本、表格、图表或笔记引用。

## 认证与常见问题

如果思源启用了 API Token，通过当前终端的 `SIYUAN_TOKEN` 环境变量提供。不要把 Token 写进脚本、发布清单、文章或 Git 提交中。脚本只允许连接本机 HTTP 地址，不会把 Token 发给远程服务。

“无法连接本机思源”通常表示思源未启动，或者端口与清单中的 `apiUrl` 不一致。

“不会覆盖非本桥接生成的文章”表示目标文件名已被其他文章使用。请为清单选择另一个 `siyuan-` 开头的 `slug`；脚本只会覆盖 `sySourceId` 与当前文档一致的副本。

从清单中移除文档，只影响以后导出的选择范围，不会自动撤下已经公开的内容。撤回分享时，需要删除网站中的对应文章及不再需要的公开附件，再提交并等待重新发布。

## 本地与在线

思源中的编辑和本地网站预览可以在依赖已经安装后离线使用。导出需要思源在本机运行，不需要调用云端笔记服务。推送 GitHub、在线分享和访问云端大文件需要网络。

## 官方资料

- [思源 API 文档](https://github.com/siyuan-note/siyuan/blob/master/docs/API.zh-CN.md)
- [思源 v3.8.12 导出接口](https://github.com/siyuan-note/siyuan/blob/v3.8.12/kernel/api/export.go)
- [思源 v3.8.12 导出模式](https://github.com/siyuan-note/siyuan/blob/v3.8.12/kernel/conf/export.go)
