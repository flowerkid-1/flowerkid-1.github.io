# flower

flowerkid 的个人博客，用于积累学习笔记、项目作品和日常随笔。网站采用 Astro 构建，文章保存在 Markdown 文件中，由 GitHub Actions 自动发布到 GitHub Pages。

- 网站地址：[flower](https://flowerkid-1.github.io/)
- GitHub 仓库：[flowerkid-1.github.io](https://github.com/flowerkid-1/flowerkid-1.github.io)
- 栏目：首页、文章、作品、关于。

已配置思源笔记的选定发布体验：完整知识库保存在本地，网站只接收发布清单中的文章及其引用附件。使用方法见 [思源笔记与 flower 联动](docs/siyuan-flower.md)。

## 文件存在哪里

电脑上的这份项目用于编辑；GitHub 仓库保存上传的源文件和修改记录；GitHub Pages 托管构建后的网页。上线后，访客通过网站地址阅读内容，电脑关机也不影响访问。

这是公开的个人博客。公开仓库里的文章、草稿、图片和其他文件也可以被别人查看；不要把私人资料或账号密钥放进仓库。文章的草稿标记只控制是否出现在网站上，不提供访问权限保护。

## 本地预览

先安装 Node.js 24，安装时一并安装 npm。在项目目录打开终端，首次运行：

```sh
npm ci
npm run dev
```

打开终端显示的本地网址。编辑内容后，浏览器会自动更新。结束预览时在终端按 `Ctrl+C`。

发布前可检查正式构建：

```sh
npm run check
npm run build
npm run preview
```

`npm run check` 检查 Astro 与 TypeScript，`npm run build` 生成 `dist/`，`npm run preview` 用于查看生成的网页。依赖未变化时不必重复运行 `npm ci`。

## 修改个人信息与页面

| 内容 | 修改位置 |
| --- | --- |
| 博客名称、署名、简介等基础信息 | `src/config.ts` |
| 文章 | `src/content/blog/` |
| 首页 | `src/pages/index.astro` |
| 作品列表 | `src/data/projects.ts` |
| 作品页布局 | `src/pages/projects.astro` |
| 关于页 | `src/pages/about.astro` |
| 图片等可由 Astro 处理的素材 | `src/assets/` |
| 原样发布的附件等文件 | `public/` |
| 网站地址、基础路径与 Markdown 配置 | `astro.config.mjs` |
| 自动发布流程 | `.github/workflows/deploy.yml` |

`public/` 中的内容会按原样复制到网站，适合放公开附件；例如 `public/files/note.pdf` 在本个人站发布后对应网站路径 `/files/note.pdf`。大视频、大型压缩包等资源适合另外存放，再在文章里添加分享链接。

## 写一篇文章

在 `src/content/blog/` 下新建 Markdown 文件，例如 `my-first-post.md`。文件名建议使用简短的英文和连字符；本例发布后的文章路径为 `/blog/my-first-post/`。

可以从以下示例开始：

```md
---
title: "我的第一篇文章"
description: "记录今天学到的一件事。"
pubDate: 2026-12-08
category: "随笔"
tags: ["记录", "学习"]
draft: false
featured: false
---

## 今天的记录

这里写正文，可以使用标题、列表、链接和图片。

行内公式示例：速度 \(v\) 与时间 \(t\) 的关系。

独立公式示例：

$$
s = vt
$$
```

- `title`：文章标题。
- `description`：文章摘要，用于列表和页面描述。
- `pubDate`：发布日期，格式为年、月、日。
- `updatedDate`：可选，文章更新时可补充更新日期。
- `category`：分类，默认“随笔”。
- `tags`：标签列表。
- `draft`：设为 `true` 时不生成这篇文章的页面，也不出现在文章列表与 RSS 中；准备公开后改成 `false`。公开仓库里的原稿仍可被查看。
- `featured`：是否作为精选内容展示，默认 `false`；设为 `true` 时会优先展示在首页。

行内数学使用 `\(...\)`，独立公式使用 `$$`，并让两侧的 `$$` 各占一行。正文、图注和列表中的单个变量也应使用数学格式。发布前请在本地网站预览实际公式显示。

文章图片可以放到 `src/assets/`，再通过相对路径引用。例如，文章 `src/content/blog/my-first-post.md` 可以这样引用 `src/assets/photo.jpg`：

```md
![图片说明](../../assets/photo.jpg)
```

## 更新并发布

修改文件并完成本地预览后，将更改提交并推送到 `main` 分支：

```sh
git add .
git commit -m "更新博客内容"
git push
```

GitHub Actions 会自动安装依赖、检查代码、构建网站并发布。可以在仓库的 **Actions → Deploy to GitHub Pages** 中查看进度；发布完成后打开 [flower](https://flowerkid-1.github.io/) 检查。

也可以通过 GitHub 网页编辑或上传文章，提交到 `main` 后同样会触发发布。

## 首次配置 GitHub Pages

本项目对应个人站仓库 `flowerkid-1/flowerkid-1.github.io`，默认发布在网站根路径，不需要额外添加仓库名。

1. 将完整项目上传到这个 GitHub 仓库的 `main` 分支，包含 `package-lock.json` 和 `.github/workflows/deploy.yml`。
2. 打开仓库 **Settings → Pages → Build and deployment**，将 **Source** 设为 **GitHub Actions**。
3. 打开 **Actions → Deploy to GitHub Pages**。如果首次推送发生在 Pages 启用之前，点击 **Run workflow** 手动运行一次。
4. 等待构建和部署成功，在 **Settings → Pages** 查看正式网站地址。

工作流使用 GitHub 自动提供的令牌，不需要另外填写个人访问令牌。若发布受分支或环境保护规则限制，请检查仓库的 `github-pages` 环境是否允许 `main` 分支部署。

## 网站地址与自定义域名

`astro.config.mjs` 默认使用 [flower 的 GitHub Pages 地址](https://flowerkid-1.github.io/)，基础路径为 `/`。构建也支持通过环境变量 `SITE_URL` 与 `BASE_PATH` 指定网站域名和基础路径。

自动发布时，工作流从 GitHub Pages 设置读取域名与基础路径，再传给 Astro。因此将来使用项目站路径或绑定独立域名时，不必把地址写死在工作流里。

以后购买独立域名时：

1. 按 GitHub 官方说明验证域名所有权，并在仓库 **Settings → Pages → Custom domain** 设置域名。
2. 按域名类型配置 DNS 记录，将域名指向 GitHub Pages。
3. DNS 生效后启用 **Enforce HTTPS**，重新运行发布工作流。
4. 将 `astro.config.mjs` 中 `site` 的默认网站地址同步改成新域名，方便本地正式构建预览。域名直接指向此网站时，基础路径使用 `/`。

使用 GitHub Actions 发布时，自定义域名由 Pages 设置管理，不依赖构建产物中的 `CNAME` 文件。域名需要按注册商规则续费；目前使用平台提供的地址不需要购买域名。

## 官方资料

- [Astro：发布到 GitHub Pages](https://docs.astro.build/en/guides/deploy/github/)
- [GitHub：使用自定义工作流发布 Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [GitHub：管理自定义域名](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site)
