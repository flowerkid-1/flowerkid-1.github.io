#!/usr/bin/env node
/** Export an explicit list of SiYuan documents to flower. Never scans a vault. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_ID = /^\d{14}-[a-z0-9]{7}$/;
const NODE_ID_SOURCE = '\\d{14}-[a-z0-9]{7}';
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function escapeLabel(value) {
  return String(value).replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ');
}

function labelOf(node) {
  if (typeof node.value === 'string') return node.value;
  if (typeof node.alt === 'string') return node.alt;
  return (node.children || []).map(labelOf).join('');
}

function allNodes(tree) {
  const nodes = [];
  function walk(node) {
    nodes.push(node);
    for (const child of node.children || []) walk(child);
  }
  walk(tree);
  return nodes;
}

function replaceRanges(source, replacements) {
  const ordered = replacements.sort((a, b) => a.start - b.start || b.end - a.end);
  let previousEnd = -1;
  for (const edit of ordered) {
    if (edit.start < previousEnd) throw new Error('转换范围重叠，已停止导出。');
    previousEnd = edit.end;
  }
  for (const edit of ordered.reverse()) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end);
  return source;
}

/** Reject features whose Markdown export may pull in unselected documents. */
export function assertNoDynamicEmbeds(kramdown) {
  const tree = parser.parse(kramdown);
  const protectedRanges = allNodes(tree).filter(node => ['code', 'inlineCode', 'math', 'inlineMath'].includes(node.type))
    .map(node => [node.position.start.offset, node.position.end.offset]);
  let visible = kramdown;
  for (const [start, end] of protectedRanges.reverse()) {
    visible = visible.slice(0, start) + ' '.repeat(end - start) + visible.slice(end);
  }
  if (/(?<!\{)\{\{(?!\{)/.test(visible) || /data-type\s*=\s*["']Node(?:BlockQueryEmbed|AttributeView)["']/i.test(visible)) {
    throw new Error('文档含查询嵌入或数据库块，可能展开未选择的内容。请改成普通笔记引用后再发布。');
  }
  return { tree, protectedRanges };
}

function selectedBlockIds(kramdown, rootId) {
  const { protectedRanges } = assertNoDynamicEmbeds(kramdown);
  const ids = new Set([rootId]);
  for (const match of kramdown.matchAll(/^\s*\{:\s+id=["'](\d{14}-[a-z0-9]{7})["']/gm)) {
    if (!protectedRanges.some(([start, end]) => match.index >= start && match.index < end)) ids.add(match[1]);
  }
  return ids;
}

function assetReference(url) {
  let decoded;
  try { decoded = decodeURIComponent(url); } catch { throw new Error('附件链接含无效的百分号编码。'); }
  const match = /^(?:\.\/|\/)?assets\/([^?#]+)([?#].*)?$/.exec(decoded);
  if (!match) return null;
  const relative = match[1].replaceAll('\\', '/');
  if (relative.split('/').some(segment => !segment || segment === '.' || segment === '..') || relative.includes(':') || relative.includes('\0')) {
    throw new Error('附件路径越过 assets 目录，已停止。');
  }
  // Fragments such as PDF page numbers are retained; query strings are unnecessary for static copies.
  const fragment = (match[2] || '').includes('#') ? `#${match[2].split('#').slice(1).join('#')}` : '';
  return { relative, fragment };
}

function blockIdOf(url) {
  const match = new RegExp(`^siyuan://blocks/(${NODE_ID_SOURCE})(?:[/?#].*)?$`).exec(url);
  return match?.[1];
}

function localOnlyUrl(url) {
  if (/^file:/i.test(url)) return true;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  } catch { return false; }
}

/** Uses source offsets so code fences, tables, links and $$ display math stay intact. */
export async function transformMarkdown(markdown, { documentLinks, resolveAsset }) {
  const tree = parser.parse(markdown);
  const replacements = [];
  const definitions = new Map(allNodes(tree).filter(node => node.type === 'definition').map(node => [node.identifier, node]));
  let unpublishedReferences = 0;
  let convertedFormulas = 0;
  const edit = (node, value) => replacements.push({ start: node.position.start.offset, end: node.position.end.offset, value });
  const publicUrl = id => documentLinks.get(id);

  async function walk(node) {
    if (['code', 'inlineCode'].includes(node.type)) return;
    if (node.type === 'inlineMath') {
      edit(node, `\\(${node.value}\\)`);
      convertedFormulas++;
      return;
    }
    if (node.type === 'definition') {
      if (blockIdOf(node.url) || assetReference(node.url) || localOnlyUrl(node.url)) edit(node, '');
      return;
    }
    if (['link', 'image', 'linkReference', 'imageReference'].includes(node.type)) {
      const reference = node.type.endsWith('Reference') ? definitions.get(node.identifier) : node;
      const url = reference?.url;
      if (url) {
        const id = blockIdOf(url);
        if (id) {
          const target = publicUrl(id);
          if (target) edit(node, `[${escapeLabel(labelOf(node) || '相关笔记')}](${target})`);
          else { edit(node, '未公开笔记'); unpublishedReferences++; }
          return;
        }
        if (/^siyuan:/i.test(url) || localOnlyUrl(url)) {
          edit(node, '本地内容未公开'); unpublishedReferences++;
          return;
        }
        const asset = assetReference(url);
        if (asset) {
          const destination = await resolveAsset(asset);
          const image = node.type.startsWith('image');
          const title = reference.title ? ` ${JSON.stringify(reference.title)}` : '';
          edit(node, `${image ? '!' : ''}[${escapeLabel(labelOf(node))}](${destination}${title})`);
          return;
        }
      }
    }
    if (node.type === 'html') {
      if (/data-type\s*=\s*["'][^"']*block-ref/i.test(node.value)) throw new Error('原始 HTML 中仍有思源引用，请改成普通笔记引用。');
      const htmlEdits = [];
      for (const match of node.value.matchAll(/\b(?:src|href|poster)\s*=\s*(["'])(.*?)\1/gi)) {
        const url = match[2].replaceAll('&amp;', '&');
        const asset = assetReference(url);
        let destination;
        if (asset) destination = await resolveAsset(asset);
        else if (blockIdOf(url)) {
          destination = publicUrl(blockIdOf(url));
          if (!destination) throw new Error('HTML 中引用了未公开笔记，请先改成普通笔记引用。');
        } else if (/^siyuan:/i.test(url) || localOnlyUrl(url)) throw new Error('HTML 含本地链接，请先删除或改成公开资源。');
        if (destination) {
          const start = match.index + match[0].indexOf(match[1]) + 1;
          htmlEdits.push({ start, end: start + match[2].length, value: destination.replaceAll('&', '&amp;') });
        }
      }
      if (htmlEdits.length) edit(node, replaceRanges(node.value, htmlEdits));
      return;
    }
    if (node.type === 'text') {
      // Compatibility fallback if an older export retains raw SiYuan references.
      const pattern = new RegExp(`\\(\\((${NODE_ID_SOURCE})(?:\\s+["'][^\\n]*?["'])?\\)\\)|siyuan://blocks/(${NODE_ID_SOURCE})`, 'g');
      const text = markdown.slice(node.position.start.offset, node.position.end.offset);
      const rewritten = text.replace(pattern, (_whole, rawId, uriId) => {
        const destination = publicUrl(rawId || uriId);
        if (destination) return `[相关笔记](${destination})`;
        unpublishedReferences++;
        return '未公开笔记';
      });
      if (rewritten !== text) edit(node, rewritten);
      return;
    }
    for (const child of node.children || []) await walk(child);
  }
  await walk(tree);
  return { markdown: replaceRanges(markdown, replacements).trim(), unpublishedReferences, convertedFormulas };
}

function validateConfig(config) {
  if (!config || !path.isAbsolute(config.workspaceDir || '')) throw new Error('配置必须包含绝对路径 workspaceDir。');
  if (!Array.isArray(config.documents) || !config.documents.length) throw new Error('documents 必须明确列出至少一个文档；不会自动扫描知识库。');
  const api = new URL(config.apiUrl || 'http://127.0.0.1:6806');
  if (api.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname) || api.username || api.password || api.pathname !== '/') {
    throw new Error('apiUrl 只能是无用户名密码的本机 HTTP 地址。');
  }
  const ids = new Set();
  const slugs = new Set();
  for (const doc of config.documents) {
    if (!NODE_ID.test(doc.id || '')) throw new Error('每篇文档都必须提供有效的思源文档 ID。');
    if (!/^siyuan-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(doc.slug || '')) throw new Error('slug 必须使用 siyuan- 开头的英文小写字母、数字与连字符。');
    if (ids.has(doc.id) || slugs.has(doc.slug)) throw new Error('documents 中的 ID 和 slug 不能重复。');
    if (![doc.title, doc.description].every(value => typeof value === 'string' && value.trim())) throw new Error('每篇文档必须设置公开标题 title 和摘要 description。');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(doc.pubDate || '') || Number.isNaN(Date.parse(doc.pubDate))) throw new Error('pubDate 必须为 YYYY-MM-DD。');
    if (doc.tags !== undefined && (!Array.isArray(doc.tags) || !doc.tags.every(tag => typeof tag === 'string'))) throw new Error('tags 必须是字符串数组。');
    ids.add(doc.id); slugs.add(doc.slug);
  }
  return api;
}

async function apiCall(base, endpoint, body) {
  const token = process.env.SIYUAN_TOKEN;
  let response;
  try {
    response = await fetch(new URL(endpoint, base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Token ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch { throw new Error('无法连接本机思源，请打开思源笔记后重试。'); }
  if (!response.ok) throw new Error(`思源接口 ${endpoint} 返回 HTTP ${response.status}；如需认证，请设置 SIYUAN_TOKEN 环境变量。`);
  let result;
  try { result = await response.json(); } catch { throw new Error(`思源接口 ${endpoint} 未返回 JSON。`); }
  if (result.code !== 0) throw new Error(`思源接口 ${endpoint} 未成功（code=${result.code}），没有写出文章。`);
  return result.data;
}

function frontmatter(doc) {
  const quote = JSON.stringify;
  return [
    '---',
    `title: ${quote(doc.title)}`,
    `description: ${quote(doc.description)}`,
    `pubDate: ${doc.pubDate}`,
    `category: ${quote(doc.category || '知识库体验')}`,
    `tags: ${quote(doc.tags || ['思源笔记'])}`,
    `featured: ${doc.featured === true}`,
    'draft: false',
    `sySourceId: ${quote(doc.id)}`,
    '---',
  ].join('\n');
}

async function ownedOutput(file, id) {
  try {
    const content = await fs.readFile(file, 'utf8');
    const metadata = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1] || '';
    const marker = /^sySourceId:\s*["']?(\d{14}-[a-z0-9]{7})["']?\s*$/m.exec(metadata)?.[1];
    if (marker !== id) throw new Error(`不会覆盖非本桥接生成的文章：${path.basename(file)}`);
    return content;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function assertOutputInsideRepository(repoRoot, destination) {
  const realRoot = await fs.realpath(repoRoot);
  if (!within(path.resolve(repoRoot), destination)) throw new Error('输出路径超出网站项目。');
  let ancestor = destination;
  while (true) {
    try {
      const stat = await fs.lstat(ancestor);
      if (stat.isSymbolicLink()) throw new Error('输出路径包含符号链接，已停止。');
      const real = await fs.realpath(ancestor);
      if (!within(realRoot, real)) throw new Error('输出路径实际指向网站项目之外。');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw new Error('找不到有效的输出目录。');
      ancestor = parent;
    }
  }
}

export async function publish(config, { dryRun = false, repoRoot = REPO_ROOT } = {}) {
  const api = validateConfig(config);
  const workspace = await fs.realpath(config.workspaceDir);
  const checkWorkspace = async () => {
    const workspaceInfo = await apiCall(api, '/api/system/getWorkspaceInfo', {});
    const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
    if (!workspaceInfo?.workspaceDir || normalize(await fs.realpath(workspaceInfo.workspaceDir)) !== normalize(workspace)) {
      throw new Error('思源当前打开的工作空间与发布配置不一致，已停止。');
    }
  };
  await checkWorkspace();
  const assetsRoot = await fs.realpath(path.join(workspace, 'data', 'assets'));
  if (!within(workspace, assetsRoot)) throw new Error('工作空间的 assets 指向了工作空间之外。');
  const contentRoot = path.resolve(repoRoot, 'src/content/blog');
  const outputAssets = path.resolve(repoRoot, 'public/images/siyuan');
  const documents = [];
  const documentLinks = new Map();
  const snapshots = [];
  const readPublishAttrs = async id => {
    const attrs = await apiCall(api, '/api/attr/getBlockAttrs', { id });
    if (attrs?.['custom-flower-publish'] !== 'true' || ['draft', 'private'].includes(attrs?.['custom-flower-status'])) {
      throw new Error('清单中有文档未明确允许公开，或已标为草稿/私密，整批更新已暂停。停止更新不会撤回网站的历史版本。');
    }
    return JSON.stringify([attrs['custom-flower-publish'], attrs['custom-flower-status'] || '']);
  };
  for (const doc of config.documents) {
    const attrs = await readPublishAttrs(doc.id);
    const info = await apiCall(api, '/api/block/getBlockInfo', { id: doc.id });
    if (info?.rootID !== doc.id) throw new Error('发布清单必须使用整篇文档的根块 ID，不能使用正文段落 ID。');
    const destination = path.join(contentRoot, `${doc.slug}.md`);
    const previous = await ownedOutput(destination, doc.id);
    const raw = await apiCall(api, '/api/block/getBlockKramdown', { id: doc.id });
    if (typeof raw?.kramdown !== 'string') throw new Error('思源未返回有效的文档 Kramdown。');
    const blockIds = selectedBlockIds(raw.kramdown, doc.id);
    snapshots.push({ id: doc.id, kramdown: raw.kramdown, attrs });
    for (const id of blockIds) documentLinks.set(id, `/blog/${doc.slug}/`);
    documents.push({ doc, destination, previous });
  }

  const files = new Map();
  const reports = [];
  const maxAssetBytes = config.maxAssetBytes ?? 20 * 1024 * 1024;
  if (!Number.isSafeInteger(maxAssetBytes) || maxAssetBytes <= 0) throw new Error('maxAssetBytes 必须为正整数。');
  for (const { doc, destination, previous } of documents) {
    const exported = await apiCall(api, '/api/export/exportMdContent', {
      id: doc.id, refMode: 2, embedMode: 0, yfm: false, addTitle: false,
    });
    if (typeof exported?.content !== 'string') throw new Error('思源未返回有效的 Markdown 导出内容。');
    const resolveAsset = async ({ relative, fragment }) => {
      const candidate = path.resolve(assetsRoot, ...relative.split('/'));
      if (!within(assetsRoot, candidate)) throw new Error('附件超出 assets 目录。');
      const real = await fs.realpath(candidate);
      if (!within(assetsRoot, real)) throw new Error('附件符号链接指向了 assets 目录之外。');
      const stat = await fs.stat(real);
      if (!stat.isFile() || stat.size > maxAssetBytes) throw new Error('附件不是普通文件或超过单文件发布大小限制。');
      const data = await fs.readFile(real);
      const digest = createHash('sha256').update(data).digest('hex').slice(0, 12);
      const name = path.parse(path.basename(relative));
      const filename = `${name.name}-${digest}${name.ext}`;
      const output = path.join(outputAssets, doc.slug, filename);
      if (!within(outputAssets, output)) throw new Error('附件目标路径无效。');
      if (!files.has(output)) files.set(output, data);
      return `/images/siyuan/${doc.slug}/${encodeURIComponent(filename)}${fragment}`;
    };
    const transformed = await transformMarkdown(exported.content, { documentLinks, resolveAsset });
    const body = `${frontmatter(doc)}\n\n${transformed.markdown}\n`;
    files.set(destination, body);
    reports.push({
      title: doc.title, file: path.relative(repoRoot, destination).replaceAll('\\', '/'),
      action: previous === null ? '新增' : previous === body ? '无变化' : '更新',
      unpublishedReferences: transformed.unpublishedReferences, inlineFormulas: transformed.convertedFormulas,
    });
  }
  // Export APIs are not a transaction. Recheck the source and permission before
  // writing anything, so an edit or an inserted embed during export fails closed.
  for (const snapshot of snapshots) {
    const raw = await apiCall(api, '/api/block/getBlockKramdown', { id: snapshot.id });
    if (raw?.kramdown !== snapshot.kramdown || await readPublishAttrs(snapshot.id) !== snapshot.attrs) {
      throw new Error('笔记或公开属性在导出期间发生变化，请稍后重试；本次没有写出文章。');
    }
  }
  await checkWorkspace();
  for (const file of files.keys()) await assertOutputInsideRepository(repoRoot, file);
  if (!dryRun) {
    // All documents and resources have passed preflight before any output is written.
    for (const [file, data] of files) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, data);
    }
  }
  return { dryRun, documents: reports, assets: files.size - documents.length, writtenFiles: dryRun ? 0 : files.size };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法：node scripts/publish-siyuan.mjs [--config .qa/siyuan-publish.json] [--dry-run]\n只将配置中明确列出的文档导出到 flower；不会提交或推送 Git。');
    return;
  }
  let configPath = path.join(REPO_ROOT, '.qa/siyuan-publish.json');
  let dryRun = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--dry-run') dryRun = true;
    else if (args[index] === '--config' && args[index + 1]) configPath = path.resolve(args[++index]);
    else throw new Error(`无法识别的参数：${args[index]}`);
  }
  let config;
  try { config = JSON.parse((await fs.readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw new Error('未能读取发布清单。请先配置 .qa/siyuan-publish.json。'); }
  console.log(JSON.stringify(await publish(config, { dryRun }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`导出未完成：${error.message}`); process.exitCode = 1; });
}
