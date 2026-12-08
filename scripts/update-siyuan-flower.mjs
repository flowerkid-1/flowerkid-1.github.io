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
const LOCK = path.join(ROOT, '.qa/siyuan-sync.lock');
const PENDING = path.join(ROOT, '.qa/siyuan-auto-pending.json');
const LAST_PUBLICATION = path.join(ROOT, '.qa/siyuan-last-publication.json');
const DAILY_COMPLETION = path.join(ROOT, '.qa/siyuan-daily-completion.json');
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
    const timer = setTimeout(() => { child.kill(); }, 180000);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', () => reject(new Error(`无法启动 ${path.basename(command)}，请检查 Node.js / Git 是否可用。`)));
    child.once('close', code => {
      clearTimeout(timer);
      if (!quiet && stdout.trim()) console.log(safeText(stdout.trimEnd()));
      if (!quiet && stderr.trim()) console.error(safeText(stderr.trimEnd()));
      if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(command)} 执行失败（退出码 ${code ?? '未知'}）。${quiet && stderr.trim() ? ` ${safeText(stderr.trim())}` : ''}`));
    });
  });
}

async function acquireLock() {
  await fs.mkdir(path.dirname(LOCK), { recursive: true });
  let handle;
  try { handle = await fs.open(LOCK, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('更新锁已存在，可能有另一次更新或上次异常中断。请确认没有发布进程后手动检查 .qa/siyuan-sync.lock；自动模式不会抢锁。');
  }
  await handle.writeFile(JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  return async () => { await handle.close(); await fs.unlink(LOCK).catch(() => {}); };
}

async function pendingUpdate() {
  try {
    const pending = JSON.parse(await fs.readFile(PENDING, 'utf8'));
    if (pending.repository !== REPOSITORY || ![pending.commit, pending.parent].every(value => /^[a-f0-9]{40}$/.test(value)) || !Array.isArray(pending.files)) {
      throw new Error('自动发布待传记录无效，请先检查本地 Git 状态。');
    }
    return pending;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function remoteHead() {
  const value = (await git(['ls-remote', '--exit-code', 'origin', 'refs/heads/main'])).trim().split(/\s+/)[0];
  if (!/^[a-f0-9]{40}$/.test(value)) throw new Error('未能确认 flower 远程 main 的位置。');
  return value;
}

async function savePending(value) {
  const temp = `${PENDING}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value));
  await fs.rename(temp, PENDING);
}

async function recordPublication(commit, articleCount) {
  const temporary = `${LAST_PUBLICATION}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify({ commit, pushedAt: new Date().toISOString(), articleCount }));
  await fs.rename(temporary, LAST_PUBLICATION);
}

async function recordDailyCompletion() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = type => parts.find(item => item.type === type).value;
  const temporary = `${DAILY_COMPLETION}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify({ date: `${part('year')}-${part('month')}-${part('day')}`, completedAt: now.toISOString(), revision: (await git(['rev-parse', 'HEAD'])).trim() }));
  await fs.rename(temporary, DAILY_COMPLETION);
}

async function verifyCommit(commit, parent, files, blobs) {
  if ((await git(['rev-parse', `${commit}^`])).trim() !== parent) throw new Error('生成的提交父版本发生变化，已停止上传。');
  const changed = splitPaths(await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', commit]));
  if (changed.length !== files.length || changed.some(file => !files.includes(file))) throw new Error('生成的提交混入了其他文件，已停止上传。');
  for (const file of files) {
    if ((await git(['rev-parse', `${commit}:${file}`])).trim() !== blobs[file]) throw new Error('生成的提交内容与已检查的公开副本不一致，已停止上传。');
  }
}

async function retryPending(pending, initialHead, config, configPath) {
  if (initialHead !== pending.commit || (await git(['rev-parse', `${pending.commit}^`])).trim() !== pending.parent) {
    throw new Error('待传提交与当前 main 不一致，自动更新暂停，请手动检查 Git 状态。');
  }
  const preview = await publish(config, { dryRun: true }); // Recheck opt-in, including a newly private/draft document.
  if (preview.documents.some(item => item.action !== '无变化')) {
    throw new Error('待传版本之后笔记又有修改，自动补传已暂停，避免把已删改的旧内容写入公开历史；请手动核对。');
  }
  const allowed = new Set(await collectPublicFiles(preview, config, configPath));
  const changed = splitPaths(await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', pending.commit]));
  if (!changed.length || changed.some(file => !allowed.has(file) || !pending.files.includes(file))) {
    throw new Error('待传提交含当前公开清单之外的文件，自动更新暂停。');
  }
  if ((await git(['log', '-1', '--format=%s', pending.commit])).trim() !== 'Update selected SiYuan notes') {
    throw new Error('待传提交不是公开笔记更新，自动更新暂停。');
  }
  const remote = await remoteHead();
  if (remote !== pending.parent && remote !== pending.commit) throw new Error('远程 main 有其他更新，请先手动同步，脚本不会合并或强推。');
  if (remote !== pending.commit) await git(['push', '--no-follow-tags', 'origin', `${pending.commit}:refs/heads/main`], { quiet: false });
  await recordPublication(pending.commit, config.documents.length);
  await fs.unlink(PENDING);
  state.pushed = true;
  console.log('上次明确记录的公开笔记提交已上传；新的笔记变化会在下一次检查时处理。');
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
  const remotes = [...(await git(['remote', 'get-url', 'origin'])).trim().split(/\r?\n/), ...(await git(['remote', 'get-url', '--push', '--all', 'origin'])).trim().split(/\r?\n/)];
  if (remotes.length !== 2 || remotes.some(remote => !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)flowerkid-1\/flowerkid-1\.github\.io(?:\.git)?\/?$/i.test(remote))) {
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
    console.log('用法：node scripts/update-siyuan-flower.mjs [--config .qa/siyuan-publish.json] [--publish] [--auto]\n默认只读取本机思源做预检查，不写出文章、不访问 GitHub。\n--publish 上传明确选中的公开内容。--auto 仅上传本次生成或明确记录的待传提交，没有变化时跳过构建。');
    return;
  }
  let configPath = path.join(ROOT, '.qa/siyuan-publish.json');
  let shouldPublish = false;
  let automatic = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--publish') shouldPublish = true;
    else if (args[index] === '--auto') automatic = true;
    else if (args[index] === '--config' && args[index + 1]) configPath = path.resolve(args[++index]);
    else throw new Error(`无法识别的参数：${args[index]}`);
  }
  if (automatic && !shouldPublish) throw new Error('--auto 必须和 --publish 一起使用。');
  let config;
  try { config = JSON.parse((await fs.readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw new Error('未能读取 .qa/siyuan-publish.json，请先配置本机发布清单。'); }

  const release = await acquireLock();
  try {
  announce('预检查本机思源中的选定笔记');
  const preview = await publish(config, { dryRun: true });
  printPreview(preview);
  if (!shouldPublish) {
    console.log('\n预检查完成：没有写出文章，没有暂存、提交或上传。');
    console.log('准备公开时使用 --publish，或在思源的“flower 发布”侧栏点击“立即更新”。');
    return;
  }
  const pending = await pendingUpdate();
  let initialHead;
  if (automatic) {
    initialHead = await preflightGit();
    if ((await git(['status', '--porcelain', '-z'])).length) {
      throw new Error('网站项目有未提交或未跟踪的修改，自动更新暂停，避免覆盖手工改动或忽略上次失败的导出；请先手动检查 Git 状态。');
    }
    if (!pending && (await git(['rev-parse', 'refs/remotes/origin/main'])).trim() !== initialHead) {
      throw new Error('本地 main 与上次记录的远程不一致，自动更新暂停；请先手动检查尚未同步的提交。');
    }
  }
  if (automatic && !pending && preview.documents.every(item => item.action === '无变化')) {
    console.log('公开内容没有变化：跳过构建、提交和联网推送。');
    state.dailyCompleted = true;
    return;
  }
  console.log('\n已指定 --publish：下面会把清单中的笔记与引用附件上传到公开网站。');
  announce('检查 main 分支、暂存区和上传目标');
  initialHead ??= await preflightGit();
  if (pending) {
    announce('重试明确记录的公开笔记提交');
    await retryPending(pending, initialHead, config, configPath);
    state.dailyCompleted = automatic;
    return;
  }
  if (automatic && await remoteHead() !== initialHead) {
    throw new Error('本地 main 与远程不一致，自动更新暂停，避免上传其他本地提交；请先手动同步。');
  }

  announce('导出选定笔记到本机公开副本');
  const report = await publish(config);
  state.exported = true;
  const publicFiles = await collectPublicFiles(report, config, configPath);

  announce('检查 Astro 与 TypeScript');
  await run(process.execPath, [ASTRO, 'check']);
  announce('构建公开网站');
  await run(process.execPath, [ASTRO, 'build']);

  const finalPreview = await publish(config, { dryRun: true });
  if (finalPreview.documents.some(item => item.action !== '无变化')) throw new Error('构建期间笔记又有编辑，本次暂缓上传，等待下次检查。');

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
    const blobs = Object.fromEntries(await Promise.all(staged.map(async file => [file, (await git(['hash-object', '--', file])).trim()])));
    announce('提交本次公开笔记更新');
    await assertMainAndNoOperation();
    await git(['commit', '-m', 'Update selected SiYuan notes'], { quiet: false });
    state.committed = true;
    state.commitSha = (await git(['rev-parse', 'HEAD'])).trim();
    await verifyCommit(state.commitSha, initialHead, staged, blobs);
    if (automatic) await savePending({ repository: REPOSITORY, parent: initialHead, commit: state.commitSha, files: staged });
  } else {
    console.log('公开副本没有变化，不创建新提交；仍检查推送已有本地提交，以便重试先前失败的上传。');
  }
  if (automatic && !state.committed) {
    console.log('本次没有生成公开内容提交，跳过推送。');
    state.dailyCompleted = true;
    return;
  }
  announce('推送到 flower 的公开 GitHub 仓库');
  const target = state.commitSha || initialHead;
  await git(['push', '--no-follow-tags', 'origin', `${target}:refs/heads/main`], { quiet: false });
  state.pushed = true;
  if (state.committed) await recordPublication(target, config.documents.length);
  if (automatic) await fs.unlink(PENDING).catch(error => { if (error.code !== 'ENOENT') throw error; });
  console.log(`\n上传完成。GitHub 会自动运行部署，网站更新以 Actions 成功为准。\n部署进度：${ACTIONS}\n网站：${WEBSITE}`);
  state.dailyCompleted = automatic;
  } finally {
    try { if (state.dailyCompleted) await recordDailyCompletion(); }
    finally { await release(); }
  }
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
