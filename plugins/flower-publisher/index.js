/* CommonJS is required by SiYuan's plugin loader. No shell or HTTP command bridge. */
const { Plugin, getFrontend, openTab } = require('siyuan');
const WEBSITE = 'https://flowerkid-1.github.io/';
const ACTIONS = 'https://github.com/flowerkid-1/flowerkid-1.github.io/actions';
const DOCK = 'flower-publisher';
const ICON = '<symbol id="iconFlowerPublisher" viewBox="0 0 24 24"><path d="M12 10c-5-8-10 0-4 3-8 2-3 10 2 4 0 8 9 5 5 0 7 4 10-5 2-5 6-5-2-10-5-2Z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="13" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/></symbol>';

module.exports = class FlowerPublisher extends Plugin {
  onload() {
    this.views = new Set();
    this.busy = false;
    this.lastLog = '';
    this.status = null;
    this.webStatus = null;
    this.active = true;
    this.layoutReady = false;
    this.dailyStarted = false;
    if (getFrontend() !== 'desktop' || typeof process === 'undefined' || process.platform !== 'win32' || window.siyuan?.config?.readonly || window.siyuan?.isPublish) return;
    try {
      this.fs = require('fs');
      this.path = require('path');
      this.spawn = require('child_process').spawn;
      this.https = require('https');
      this.store = this.path.join(process.env.LOCALAPPDATA, 'flower-sync');
    } catch { return; }
    this.addIcons(ICON);
  }

  onLayoutReady() {
    if (!this.spawn || this.layoutReady) return;
    this.layoutReady = true;
    this.addDock({
      config: { position: 'RightTop', size: { width: 320, height: 0 }, icon: 'iconFlowerPublisher', title: 'flower 发布', show: true },
      data: {}, type: DOCK,
      init: dock => this.mount(dock.element),
      destroy: () => { this.views.clear(); },
    });
    this.dailyStartupPromise = this.runDailyOnOpen();
  }

  onunload() {
    this.active = false;
    this.views?.clear();
    // A publication already started is allowed to finish. Automatic publication
    // only starts at layout readiness. Status is refreshed by explicit actions.
  }

  async runDailyOnOpen() {
    if (this.dailyStarted || !this.spawn) return;
    this.dailyStarted = true;
    this.busy = true;
    this.message = '正在检查今天是否已经完成更新…';
    this.render();
    try {
      await this.control('run');
    } catch (error) {
      this.operationMessage = '今天的自动更新未完成，下次打开思源时重试。也可点击“立即更新”查看原因。';
      this.message = this.operationMessage;
      this.lastLog = this.lastLog || error.message;
    } finally {
      this.busy = false;
      await this.refresh(true);
    }
  }

  mount(element) {
    element.classList.add('flower-publisher');
    element.innerHTML = `<div class="flower-publisher__header"><span class="flower-publisher__eyebrow">FLOWER</span><h2>让笔记慢慢生长</h2><p>选定笔记发布到网站，草稿留在本地。</p></div>
      <div class="flower-publisher__body">
        <div class="flower-publisher__auto"><span><strong>每日自动更新</strong><small>打开思源时检查，每天最多一次</small></span><button type="button" data-action="toggle" class="flower-publisher__switch">读取中…</button></div>
        <div class="flower-publisher__buttons"><button type="button" data-action="check">检查变化</button><button type="button" data-action="publish" class="flower-publisher__primary">立即更新</button></div>
        <p data-field="message" class="flower-publisher__message" role="status" aria-live="polite">正在读取本机状态…</p>
        <dl class="flower-publisher__status"><div><dt>今日自动更新</dt><dd data-field="daily">—</dd></div><div><dt>上次自动检查</dt><dd data-field="checked">—</dd></div><div><dt>上次上传</dt><dd data-field="uploaded">—</dd></div><div><dt>网页更新时间</dt><dd data-field="web">—</dd></div><div><dt>部署状态</dt><dd data-field="deployment">尚未确认</dd></div></dl>
        <div class="flower-publisher__section"><strong data-field="count">公开清单</strong><button type="button" data-action="refresh" class="flower-publisher__text-button">刷新状态</button></div>
        <ul data-field="documents" class="flower-publisher__documents"></ul>
        <p class="flower-publisher__hint">新笔记默认不发布。已公开文章要暂存修改，请先暂停自动更新；暂停不会撤下网站旧版本。</p>
        <div class="flower-publisher__links"><a href="${WEBSITE}" target="_blank" rel="noopener noreferrer">打开 flower ↗</a><a href="${ACTIONS}" target="_blank" rel="noopener noreferrer">查看部署 ↗</a></div>
        <details class="flower-publisher__details"><summary>本次操作详情</summary><pre data-field="log">尚未执行操作。</pre></details>
      </div>`;
    this.views.add(element);
    element.addEventListener('click', event => {
      const button = event.target.closest('button[data-action]');
      if (!button || this.busy) return;
      const action = button.dataset.action;
      if (action === 'toggle') this.manage(!this.status?.Installed ? 'install' : this.status.AutoEnabled ? 'disable' : 'enable');
      else if (action === 'refresh') this.refresh(true);
      else if (action === 'check' || action === 'publish') this.update(action === 'publish');
      else if (action === 'open-note' && /^\d{14}-[a-z0-9]{7}$/.test(button.dataset.id || '')) openTab({ app: this.app, doc: { id: button.dataset.id } });
    });
    this.refresh(true);
  }

  localSettings() {
    const settings = JSON.parse(this.fs.readFileSync(this.path.join(this.store, 'plugin.json'), 'utf8').replace(/^\uFEFF/, ''));
    const repository = settings.repositoryPath;
    if (typeof repository !== 'string' || !this.path.isAbsolute(repository)) throw new Error('本机尚未配置 flower 网站目录。');
    const control = this.path.join(repository, 'scripts', 'manage-siyuan-sync.ps1');
    const updater = this.path.join(repository, 'scripts', 'update-siyuan-flower.mjs');
    if (!this.fs.statSync(control).isFile() || !this.fs.statSync(updater).isFile()) throw new Error('没有找到 flower 的本机发布程序。');
    return { repository, control, updater };
  }

  execute(program, args, { timeoutMs = 0, ...options } = {}) {
    return new Promise((resolve, reject) => {
      const child = this.spawn(program, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
      const timer = timeoutMs ? setTimeout(() => { child.kill(); reject(new Error('读取本机状态超时，请稍后刷新。')); }, timeoutMs) : null;
      let output = '';
      const append = chunk => { output = (output + chunk.toString('utf8')).slice(-14000); };
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      child.once('error', () => { clearTimeout(timer); reject(new Error('无法启动本机发布程序，请刷新状态检查运行环境。')); });
      child.once('close', code => { clearTimeout(timer); resolve({ code, output }); });
    });
  }

  async control(action) {
    if (!['status', 'enable', 'disable', 'install', 'run'].includes(action)) throw new Error('不支持的管理动作。');
    const { repository, control } = this.localSettings();
    const result = await this.execute(this.path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', control, '-Action', action], { cwd: repository, timeoutMs: action === 'run' ? 0 : 30000 });
    if (result.code !== 0) { this.lastLog = result.output.trim(); throw new Error(action === 'run' ? '今日自动更新未完成，请在侧栏点击立即更新查看详细原因。' : '自动更新设置未完成，请查看本次操作详情。'); }
    return result.output;
  }

  readJson(file) {
    try { return JSON.parse(this.fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  }

  async fetchWebStatus() {
    return new Promise(resolve => {
      const request = this.https.get(`${WEBSITE}site-status.json?t=${Date.now()}`, response => {
        if (response.statusCode !== 200) { response.resume(); resolve(null); return; }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; if (body.length > 4096) request.destroy(); });
        response.on('end', () => {
          try {
            const value = JSON.parse(body);
            resolve(!Number.isNaN(Date.parse(value.updatedAt)) && /^[a-f0-9]{40}$/.test(value.revision || '') ? value : null);
          } catch { resolve(null); }
        });
        response.on('error', () => resolve(null));
      });
      request.setTimeout(6000, () => { request.destroy(); resolve(null); });
      request.on('error', () => resolve(null));
    });
  }

  async refresh(withWebsite) {
    if (this.refreshing || !this.active) return;
    this.refreshing = true;
    try {
      this.status = JSON.parse((await this.control('status')).replace(/^\uFEFF/, ''));
      const { repository } = this.localSettings();
      this.manifest = this.readJson(this.path.join(repository, '.qa', 'siyuan-publish.json'));
      this.publication = this.readJson(this.path.join(repository, '.qa', 'siyuan-last-publication.json'));
      if (withWebsite) {
        this.lastWebCheck = Date.now();
        const current = await this.fetchWebStatus();
        this.webUnavailable = !current;
        if (current) this.webStatus = current;
      }
      this.deploymentCurrent = !this.publication || this.webStatus?.revision === this.publication.commit;
      if (!this.deploymentCurrent && this.webStatus && /^[a-f0-9]{40}$/.test(this.publication?.commit || '') && this.status.GitDirectory) {
        const ancestry = await this.execute(this.path.join(this.status.GitDirectory, 'git.exe'), ['merge-base', '--is-ancestor', this.publication.commit, this.webStatus.revision], { cwd: repository, timeoutMs: 8000 });
        this.deploymentCurrent = ancestry.code === 0;
      }
      if (!this.busy && !this.operationMessage) this.message = !this.status.Installed ? '每日自动更新尚未配置，可以点击右侧开关启用。' : !this.status.AutoEnabled ? '自动更新已暂停，笔记仍会保存到本地。' : this.status.CompletedToday ? '今天已完成检查，自动更新会等到明天再次打开思源时执行。' : this.status.SyncState?.lastOutcome === 'failed' ? '今天的自动更新未完成，下次打开思源时重试；也可立即更新。' : '每日自动更新已开启，打开思源时检查当天是否需要更新。';
    } catch (error) { this.message = error.message; }
    finally { this.refreshing = false; this.render(); }
  }

  async manage(action) {
    this.busy = true;
    this.message = '正在调整自动更新…';
    this.render();
    try {
      await this.control(action);
      this.operationMessage = action === 'disable' ? '已暂停后续自动更新；正在进行的更新会完成。' : '已开启每日自动更新，下次打开思源时检查；也可点击“立即更新”。';
      this.lastLog = this.operationMessage;
    } catch (error) { this.operationMessage = error.message; }
    finally { this.busy = false; this.message = this.operationMessage; await this.refresh(false); }
  }

  async update(publish) {
    this.busy = true;
    this.operationMessage = null;
    this.message = publish ? '正在检查并更新公开笔记，完成前可以继续阅读…' : '正在检查选定笔记，不会上传…';
    this.render();
    try {
      if (!this.status?.NodePath || !this.status?.GitDirectory) await this.refresh(false);
      if (!this.status?.NodePath || !this.status?.GitDirectory) throw new Error('未找到 Node.js 或 Git，无法执行本机发布。');
      const { repository, updater } = this.localSettings();
      const env = { ...process.env, PATH: `${this.status.GitDirectory};${process.env.PATH || ''}`, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
      const result = await this.execute(this.status.NodePath, [updater, ...(publish ? ['--publish', '--auto'] : [])], { cwd: repository, env });
      this.lastLog = result.output.trim();
      if (result.code !== 0) this.operationMessage = '本次操作已暂停，原稿保留在本地。展开详情查看原因。';
      else if (!publish) this.operationMessage = '检查完成，未导出或上传。展开详情查看各篇变化。';
      else if (result.output.includes('跳过构建') || result.output.includes('跳过推送')) this.operationMessage = '公开内容没有变化，无需上传。';
      else this.operationMessage = '公开笔记已上传，网站正在等待部署。';
    } catch (error) { this.operationMessage = error.message; this.lastLog = error.message; }
    finally { this.busy = false; this.message = this.operationMessage; await this.refresh(true); }
  }

  time(value) {
    if (!value || Number.isNaN(Date.parse(value))) return '尚无记录';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));
  }

  render() {
    if (!this.active) return;
    for (const element of this.views) {
      const field = (name, value) => { element.querySelector(`[data-field="${name}"]`).textContent = value; };
      const enabled = this.status?.Installed && this.status.AutoEnabled;
      const toggle = element.querySelector('[data-action="toggle"]');
      toggle.textContent = !this.status ? '未连接' : enabled ? '已开启 · 暂停' : '已暂停 · 开启';
      toggle.dataset.enabled = String(Boolean(enabled));
      element.querySelectorAll('button').forEach(button => { button.disabled = this.busy; });
      toggle.disabled = this.busy || !this.status;
      field('message', this.message || '正在读取状态…');
      field('daily', !this.status ? '读取中' : this.status.CompletedToday ? '已完成（北京时间）' : !this.status.AutoEnabled ? '已暂停' : '尚未完成');
      field('checked', this.time(this.status?.SyncState?.lastAttemptUtc));
      field('uploaded', this.time(this.publication?.pushedAt));
      field('web', this.webStatus ? `${this.time(this.webStatus.updatedAt)}${this.webUnavailable ? '（缓存）' : ''}` : '暂未获取');
      field('deployment', this.webUnavailable ? '离线或暂时无法确认' : !this.webStatus ? '尚未确认' : !this.deploymentCurrent ? '有新版本待部署 / 待确认' : '网站版本已确认');
      field('log', this.lastLog || '尚未执行操作。');
      const docs = Array.isArray(this.manifest?.documents) ? this.manifest.documents : [];
      field('count', `公开清单 · ${docs.length} 篇`);
      const list = element.querySelector('[data-field="documents"]');
      list.replaceChildren();
      for (const doc of docs) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button'; button.dataset.action = 'open-note'; button.dataset.id = doc.id;
        button.textContent = doc.title; button.disabled = this.busy;
        item.append(button); list.append(item);
      }
    }
  }
};
