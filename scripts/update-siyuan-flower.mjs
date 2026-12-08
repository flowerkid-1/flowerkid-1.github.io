#!/usr/bin/env node
/** Preview locally by default; --publish explicitly uploads selected public notes. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { publish } from './publish-siyuan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY = 'flowerkid-1/flowerkid-1.github.io';
const WEBSITE = 'https://flowerkid-1.github.io/';
const ACTIONS = `https://github.com/${REPOSITORY}/actions`;
const ASTRO = path.join(ROOT, 'node_modules/astro/bin/astro.mjs');
const markdownParser = unified().use(remarkParse).use(remarkGfm);
const state = { step: '读取发布清单', exported: false, staged: false, committed: false, pushed: false };

function safeText(value) {
  let text = String(value);
  const token = process.env.SIYUAN_TOKEN;
  if (token) text = text.replaceAll(token, '[Token 已隐藏]');
  return text
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[认证信息已隐藏]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]+)\b/g, '[GitHub Token 已隐藏]');
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function announce(step) {
  state.step = step;
  console.log(`\n${step}`);
}

function run(command, args, { quiet = false } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
  // Only this process needs SiYuan credentials; never pass them to Git or build tools.
  delete env.SIYUAN_TOKEN;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', () => reject(new Error(`无法启动 ${path.basename(command)}，请检查 Node.js / Git 是否可用。`)));
    child.once('close', code => {
      if (!quiet && stdout.trim()) console.log(safeText(stdout.trimEnd()));
      if (!quiet && stderr.trim()) console.error(safeText(stderr.trimEnd()));
      if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(command)} 执行失败（退出码 ${code ?? '未知'}）。${quiet && stderr.trim() ? ` ${safeText(stderr.trim())}` : ''}`));
    });
  });
}

const git = (args, options = { quiet: true }) => run('git', args, options);
const splitPaths = value => value.split('\0').filter(Boolean);

function referencedResourceUrls(content) {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const urls = new Set();
  function walk(node) {
    if (['code', 'inlineCode'].includes(node.type)) return;
    if (typeof node.url === 'string') urls.add(node.url);
    if (node.type === 'html') {
      for (const match of node.value.matchAll(/\b(?:src|href|poster)\s*=\s*(["'])(.*?)\1/gi)) urls.add(match[2].replaceAll('&amp;', '&'));
    }
    for (const child of node.children || []) walk(child);
  }
  walk(markdownParser.parse(body));
  return urls;
}

async function assertMainAndNoOperation() {
  if ((await git(['branch', '--show-current'])).trim() !== 'main') {
    throw new Error('当前分支不是 main。请先切回 main；脚本不会自动切换或合并分支。');
  }
  if ((await git(['ls-files', '--unmerged', '-z'])).length) throw new Error('项目有尚未解决的 Git 冲突，请先处理。');
  for (const item of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    const gitPath = (await git(['rev-parse', '--git-path', item])).trim();
    try {
      await fs.access(path.resolve(ROOT, gitPath));
      throw new Error('项目正在合并、变基或挑选提交，请完成当前操作后再发布。');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function preflightGit() {
  await assertMainAndNoOperation();
  if (splitPaths(await git(['diff', '--cached', '--name-only', '-z'])).length) {
    throw new Error('暂存区已经有更改。请先自行提交或取消暂存；脚本不会改动现有暂存内容。');
  }
  const remote = (await git(['remote', 'get-url', 'origin'])).trim();
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)flowerkid-1\/flowerkid-1\.github\.io(?:\.git)?\/?$/i.test(remote)) {
    throw new Error('origin 不是 flower 的 GitHub 仓库，已停止上传。');
  }
  return (await git(['rev-parse', 'HEAD'])).trim();
}

async function collectPublicFiles(report, config, configPath) {
  const allowed = new Set();
  const workspace = await fs.realpath(config.workspaceDir);
  const realRoot = await fs.realpath(ROOT);
  const realConfig = await fs.realpath(configPath);
  const assertAllowed = async (relative, kind, slug) => {
    const absolute = path.resolve(ROOT, relative);
    if (!inside(ROOT, absolute)) throw new Error('公开文件路径超出网站项目。');
    const real = await fs.realpath(absolute);
    if (!inside(realRoot, real) || real === realConfig || inside(workspace, real)) {
      throw new Error('准备上传的路径属于本地配置、私人工作空间，或指向项目之外，已停止。');
    }
    const normalized = path.relative(ROOT, absolute).replaceAll('\\', '/');
    if (kind === 'article' && normalized !== `src/content/blog/${slug}.md`) throw new Error('文章路径不在允许范围内。');
    if (kind === 'asset' && !normalized.startsWith(`public/images/siyuan/${slug}/`)) throw new Error('附件路径不在这篇公开笔记的资源目录中。');
    allowed.add(normalized);
  };
  for (const item of report.documents) {
    const configured = config.documents.find(doc => item.file === `src/content/blog/${doc.slug}.md`);
    if (!configured) throw new Error('导出报告包含清单之外的文档，已停止。');
    await assertAllowed(item.file, 'article', configured.slug);
    const content = await fs.readFile(path.join(ROOT, item.file), 'utf8');
    // The bridge writes flat, content-hashed resource names. Only names actually
    // referenced in this generated article enter Git; unrelated files stay untouched.
    const publicPrefix = `/images/siyuan/${configured.slug}/`;
    for (const url of referencedResourceUrls(content)) {
      if (!url.startsWith(publicPrefix)) continue;
      let filename;
      try { filename = decodeURIComponent(url.slice(publicPrefix.length).split(/[?#]/)[0]); } catch { throw new Error('公开附件链接编码无效。'); }
      if (!filename || filename !== path.basename(filename) || filename.includes('\\') || filename.includes(':')) {
        throw new Error('公开附件文件名含目录或不允许的字符。');
      }
      await assertAllowed(`public/images/siyuan/${configured.slug}/${filename}`, 'asset', configured.slug);
    }
  }
  return [...allowed].sort();
}

function printPreview(report) {
  console.log(`本次清单包含 ${report.documents.length} 篇准备公开的笔记：`);
  for (const item of report.documents) {
    console.log(`  · ${safeText(item.title)}（${item.action}）`);
    if (item.unpublishedReferences) console.log(`    ${item.unpublishedReferences} 处未公开引用将显示为“未公开笔记”。`);
  }
  console.log(`本次引用附件 ${report.assets} 个。`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法：node scripts/update-siyuan-flower.mjs [--config .qa/siyuan-publish.json] [--publish]\n默认只读取本机思源做预检查，不写出文章、不访问 GitHub。\n--publish 会导出清单中的内容，检查构建，提交并上传到公开的 flower 仓库。');
    return;
  }
  let configPath = path.join(ROOT, '.qa/siyuan-publish.json');
  let shouldPublish = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--publish') shouldPublish = true;
    else if (args[index] === '--config' && args[index + 1]) configPath = path.resolve(args[++index]);
    else throw new Error(`无法识别的参数：${args[index]}`);
  }
  let config;
  try { config = JSON.parse((await fs.readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw new Error('未能读取 .qa/siyuan-publish.json，请先配置本机发布清单。'); }

  announce('预检查本机思源中的选定笔记');
  const preview = await publish(config, { dryRun: true });
  printPreview(preview);
  if (!shouldPublish) {
    console.log('\n预检查完成：没有写出文章，没有暂存、提交或上传。');
    console.log('准备公开时使用 --publish，或双击桌面的“更新 flower 公开示例”快捷方式。');
    return;
  }
  console.log('\n已指定 --publish：下面会把清单中的笔记与引用附件上传到公开网站。');
  announce('检查 main 分支、暂存区和上传目标');
  const initialHead = await preflightGit();

  announce('导出选定笔记到本机公开副本');
  const report = await publish(config);
  state.exported = true;
  const publicFiles = await collectPublicFiles(report, config, configPath);

  announce('检查 Astro 与 TypeScript');
  await run(process.execPath, [ASTRO, 'check']);
  announce('构建公开网站');
  await run(process.execPath, [ASTRO, 'build']);

  announce('仅暂存本次选定文章与实际引用的附件');
  await assertMainAndNoOperation();
  if ((await git(['rev-parse', 'HEAD'])).trim() !== initialHead) throw new Error('检查期间 HEAD 已变化，请先查看 Git 状态后重试。');
  if (splitPaths(await git(['diff', '--cached', '--name-only', '-z'])).length) {
    throw new Error('检查期间出现了其他暂存内容，已停止，尚未暂存本次更新。');
  }
  await git(['--literal-pathspecs', 'add', '--', ...publicFiles], { quiet: false });
  state.staged = true;
  const staged = splitPaths(await git(['diff', '--cached', '--name-only', '-z']));
  state.staged = staged.length > 0;
  const allowed = new Set(publicFiles);
  if (staged.some(file => !allowed.has(file))) throw new Error('暂存区出现了本次清单之外的内容，已停止，请自行检查暂存区。');
  await git(['diff', '--cached', '--check'], { quiet: false });
  if (staged.length) {
    announce('提交本次公开笔记更新');
    await assertMainAndNoOperation();
    await git(['commit', '-m', 'Update selected SiYuan notes'], { quiet: false });
    state.committed = true;
  } else {
    console.log('公开副本没有变化，不创建新提交；仍检查推送已有本地提交，以便重试先前失败的上传。');
  }
  announce('推送到 flower 的公开 GitHub 仓库');
  await git(['push', 'origin', 'main'], { quiet: false });
  state.pushed = true;
  console.log(`\n上传完成。GitHub 会自动运行部署，网站更新以 Actions 成功为准。\n部署进度：${ACTIONS}\n网站：${WEBSITE}`);
}

main().catch(error => {
  console.error(`\n更新停止在：${state.step}\n原因：${safeText(error.message)}`);
  if (state.committed && !state.pushed) console.error('公开笔记已保存为本地 Git 提交，尚未成功上传。请检查网络或远程更新；脚本不会强推或自动合并。');
  else if (state.step === '推送到 flower 的公开 GitHub 仓库') console.error('Git 推送没有完成，已有本地提交保持不变。请检查网络或远程更新；脚本不会强推或自动合并。');
  else if (state.staged) console.error('可能保留本次暂存内容，尚未完成上传。请查看 Git 状态；脚本没有自动撤销或改动其他暂存内容。');
  else if (state.exported) console.error('本机公开副本已更新，但尚未暂存、提交或上传。思源原稿保持不变。');
  else console.error('尚未写出或上传本次公开副本。');
  process.exitCode = 1;
});
