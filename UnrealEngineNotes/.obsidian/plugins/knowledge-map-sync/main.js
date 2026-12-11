"use strict";
const { Plugin, Modal, Notice, Setting, PluginSettingTab, TFile, normalizePath } = require('obsidian');
const { createHash } = require('crypto');
// core.js is bundled below. Obsidian loads only main.js and cannot resolve a
// sibling file via require('./core'), so the plugin must stay self-contained.
const C = (() => {
const MAP_DIR = 'Excalidraw/知识地图';
const basename = p => p.split('/').pop().replace(/\.md$/i, '');
const eligible = p => p.endsWith('.md') && !p.endsWith('.excalidraw.md') && !p.startsWith('Excalidraw/') && !p.split('/').some(s => s.startsWith('.')) && (!p.endsWith('/AGENTS.md') || p === 'AGENTS.md');
function parseDrawing(raw, decompress) {
  const s = raw.replace(/\r\n/g, '\n');
  const match = /## Drawing\n```(json|compressed-json)\n([\s\S]*?)\n```/.exec(s);
  if (!match) throw Error('不支持的画图格式：找不到 Drawing 数据段');
  const scene = JSON.parse(match[1] === 'json' ? match[2] : decompress(match[2].replace(/\s/g, '')));
  const start = s.indexOf('## Text Elements\n'), stop = s.indexOf('## Element Links\n', start);
  if (start < 0 || stop < 0 || stop > match.index) throw Error('需要当前知识地图的 Text Elements / Element Links 结构');
  const text = s.slice(start + '## Text Elements\n'.length, stop), entries = new Map();
  let at = 0;
  for (const m of text.matchAll(/\s\^(.{8})\n+/g)) { entries.set(m[1], text.slice(at, m.index)); at = m.index + m[0].length; }
  for (const e of scene.elements.filter(e => !e.isDeleted && e.type === 'text')) {
    if (!entries.has(e.id)) throw Error('文本索引缺失：' + e.id);
    if (entries.get(e.id).startsWith('\n')) throw Error('画布有首行空白问题，请先修复：' + e.id);
  }
  return { s, scene, entries };
}
function serializeDrawing(doc) {
  let s = doc.s.replace(/## Text Elements\n[\s\S]*?(?=## Element Links\n)/,
    () => '## Text Elements\n' + [...doc.entries].map(([id, raw]) => raw + ' ^' + id).join('\n\n') + '\n\n');
  // Preserve Embedded Files and all other sections. Rebuild only Element Links.
  const links = doc.scene.elements.filter(e => !e.isDeleted && e.link).map(e => e.id + ': ' + e.link).join('\n\n');
  s = s.replace(/## Element Links\n[\s\S]*?(?=## Embedded Files\n|%%\n## Drawing\n|## Drawing\n)/, () => '## Element Links\n' + links + '\n\n');
  s = s.replace(/(## Drawing\n)```(?:json|compressed-json)\n[\s\S]*?\n```/, (_, h) => h + '```json\n' + JSON.stringify(doc.scene, null, 2) + '\n```');
  return s;
}
function linkPath(link) {
  const m = /^!?\[\[([^\]|#]+)(?:[^\]]*)\]\]$/.exec(link || '');
  return m ? m[1] : null;
}
function cardRefs(doc, map, resolve) {
  return doc.scene.elements.filter(e => !e.isDeleted && e.type === 'rectangle' && e.link).flatMap(e => {
    const p = linkPath(e.link); if (!p) return [];
    const resolved = resolve(p, map) || (p.endsWith('.md') ? p : p + '.md');
    return eligible(resolved) ? [{ path: resolved, map, id: e.id }] : [];
  });
}
const RULES = [
  ['Camera/', '04-'], ['GAS相关/', '05-'], ['ModularGamePlay/', '06-'],
  ['模块相关/', '07-'], ['Plugin&Editor/', '07-'], ['C++特性/', '08-'],
  ['Game AI相关/', '09-'], ['AI - WorkFlow/', '10-'], ['Test/', '11-']
];
function suggest(p, maps) {
  const rule = RULES.find(([prefix]) => p.startsWith(prefix));
  return rule ? maps.filter(m => basename(m).startsWith(rule[1])) : [];
}
function planChanges(notes, refs, previous, moves, maps) {
  const known = new Set(refs.map(r => r.path)), current = new Map(notes.map(n => [n.path, n]));
  const missing = [...known].filter(p => !current.has(p));
  const untracked = notes.filter(n => !known.has(n.path));
  const consumed = new Set(), changes = [];
  for (const p of known) if (current.has(p) && refs.some(r => r.path === p && r.missing)) changes.push({ type: 'restore', path: p, refs: refs.filter(r => r.path === p && r.missing), selected: true, reason: '原路径文件重新存在，恢复标记' });
  for (const old of missing) {
    let next = old; const seen = new Set();
    while (moves[next] && !seen.has(next)) { seen.add(next); next = moves[next]; }
    if (next === old || !current.has(next)) next = null;
    if (!next && previous[old]?.hash && previous[old]?.nonempty) {
      const candidates = untracked.filter(n => n.hash === previous[old].hash && !consumed.has(n.path));
      const sameOlds = missing.filter(p => previous[p]?.hash === previous[old].hash);
      if (candidates.length === 1 && sameOlds.length === 1) next = candidates[0].path;
    }
    const locations = refs.filter(r => r.path === old);
    if (next && !consumed.has(next)) {
      consumed.add(next); changes.push({ type: 'rename', old, path: next, refs: locations, selected: true, reason: moves[old] ? '运行期间记录的改名事件' : '正文指纹唯一匹配；请确认' });
    } else if (!locations.every(r => r.missing)) {
      changes.push({ type: 'missing', old, path: old, refs: locations, selected: false, replacement: '', reason: '来源缺失；也可能是离线改名并修改了正文' });
    }
  }
  for (const n of untracked.filter(n => !consumed.has(n.path))) {
    const targets = suggest(n.path, maps);
    changes.push({ type: 'add', path: n.path, selected: targets.length > 0, targets, reason: targets.length ? '明确目录规则，仍需确认' : '主题不明确，请选择；默认暂不收录' });
  }
  return changes;
}
function replaceWiki(raw, old, target, resolve, map) {
  return raw.replace(/\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g, (all, p, heading, alias) => {
    if (p !== old && resolve(p, map) !== old) return all;
    // Preserve visible caption even when the previous link had no explicit alias.
    return '[[' + target + (heading || '') + (alias || '|' + basename(old)) + ']]';
  });
}
function renameInDrawing(doc, old, target, resolve, map) {
  const edits = [];
  for (const e of doc.scene.elements) {
    let changed = false;
    if (e.link) { const next = replaceWiki(e.link, old, target, resolve, map); if (next !== e.link) { e.link = next; changed = true; } }
    if (e.type === 'text' && doc.entries.has(e.id)) {
      const before = doc.entries.get(e.id), after = replaceWiki(before, old, target, resolve, map);
      if (before !== after) { doc.entries.set(e.id, after); e.rawText = after; changed = true; }
    }
    if (changed) { e.version = (e.version || 0) + 1; e.versionNonce = (e.versionNonce || 0) + 1; e.updated = Date.now(); edits.push(e.id); }
    if (e.customData?.knowledgeMapSync?.source === old) e.customData.knowledgeMapSync.source = target;
  }
  // Also keep prose references outside Drawing data consistent; captions are preserved.
  const at = doc.s.indexOf('# Excalidraw Data');
  if (at >= 0) doc.s = replaceWiki(doc.s.slice(0, at), old, target, resolve, map) + doc.s.slice(at);
  return edits;
}
const clone = o => JSON.parse(JSON.stringify(o));
function appendElements(doc, elements) {
  const ids = new Set(doc.scene.elements.map(e => e.id));
  for (const e of elements) {
    if (ids.has(e.id)) throw Error('元素标识冲突：' + e.id);
    ids.add(e.id); doc.scene.elements.push(clone(e));
    if (e.type === 'text') doc.entries.set(e.id, e.rawText ?? e.originalText ?? e.text);
  }
}
function nextPosition(doc) {
  // Always below EVERY element, including manual drawings. Never move existing elements.
  const live = doc.scene.elements.filter(e => !e.isDeleted);
  const bottom = Math.max(0, ...live.map(e => e.y + (e.angle ? Math.hypot(e.width, e.height) : e.height)));
  return { x: 40, y: Math.ceil(bottom + 80) };
}
function intersects(a, b, gap = 0) {
  return Math.min(a.x + a.width, b.x + b.width) + gap > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) + gap > Math.max(a.y, b.y);
}
function validateAppend(before, doc, addedIds) {
  const existing = before.scene.elements, now = doc.scene.elements;
  const fresh = now.filter(e => addedIds.includes(e.id));
  for (const e of fresh) if (e.type === 'text') {
    if (!doc.entries.has(e.id) || doc.entries.get(e.id).startsWith('\n')) throw Error('新增文本索引不正确');
    for (const old of existing.filter(o => !o.isDeleted)) if (intersects(e, old, 12)) throw Error('新文字与原画布相交');
  }
  const ts = fresh.filter(e => e.type === 'text');
  for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) if (intersects(ts[i], ts[j], 12)) throw Error('新增文字互相重叠');
}
return { MAP_DIR, basename, eligible, parseDrawing, serializeDrawing, linkPath, cardRefs, suggest, planChanges, renameInDrawing, appendElements, nextPosition, validateAppend, clone };
})();
const hash = s => createHash('sha256').update(s).digest('hex');
function wrapMeasured(value, size, maxWidth = 400) {
  const ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (ctx) ctx.font = `${size}px Helvetica, Arial, sans-serif`;
  const width = s => ctx ? ctx.measureText(s).width : [...s].reduce((n, c) => n + (c.codePointAt(0) > 255 ? size : size * 0.65), 0);
  const lines = [];
  for (const paragraph of value.split('\n')) {
    let line = '';
    for (const ch of paragraph) { if (line && width(line + ch) > maxWidth) { lines.push(line); line = ''; } line += ch; }
    lines.push(line);
  }
  return lines.join('\n');
}
const TYPE = { add: '新增', rename: '改名 / 移动', missing: '来源缺失', restore: '来源恢复' };
class Preview extends Modal {
  constructor(plugin, scan) { super(plugin.app); this.plugin = plugin; this.scan = scan; this.applying = false; }
  onOpen() {
    this.titleEl.setText('知识地图同步 · 确认前不修改画布');
    this.contentEl.addClass('knowledge-map-sync');
    this.contentEl.createEl('p', { text: `扫描 ${this.scan.notes.length} 份文档、${this.scan.maps.length} 张图；发现 ${this.scan.changes.length} 项待处理。正文摘要不自动改写。` });
    this.contentEl.createEl('p', { text: '新卡片追加到画布下方的“新增文档区”；不移动旧卡片。未勾选或未选主题的文档下次仍会提示。' });
    const rows = this.contentEl.createDiv({ cls: 'kms-rows' });
    for (const item of this.scan.changes) {
      const row = rows.createDiv({ cls: 'kms-row' });
      new Setting(row).setName(`${TYPE[item.type]}：${item.old && item.old !== item.path ? item.old + ' → ' : ''}${item.path}`)
        .setDesc(item.reason).addToggle(t => t.setValue(item.selected).onChange(v => item.selected = v));
      if (item.type === 'add') {
        const select = row.createEl('select', { cls: 'kms-map-select' }); select.multiple = true; select.size = 4;
        select.setAttribute('aria-label', '目标主题图，可多选');
        for (const map of this.scan.maps) { const option = select.createEl('option', { text: C.basename(map).replace('.excalidraw', '') }); option.value = map; option.selected = item.targets.includes(map); }
        select.addEventListener('change', () => { item.targets = [...select.selectedOptions].map(o => o.value); });
        row.createEl('small', { text: '按住 Ctrl 可多选。主题不明确时请手动选择；仅勾选开关但不选主题不会收录。' });
      } else if (item.type === 'missing') {
        new Setting(row).setName('如果实际是改名，指定新文件').addDropdown(d => {
          d.addOption('', '仅标记缺失（不删除卡片）');
          for (const n of this.scan.notes) d.addOption(n.path, n.path);
          d.onChange(v => item.replacement = v);
        });
      }
    }
    if (!this.scan.changes.length) rows.createEl('p', { text: '没有需要同步的文档入口。可关闭窗口。' });
    this.message = this.contentEl.createEl('p', { cls: 'kms-message' });
    new Setting(this.contentEl).addButton(b => b.setButtonText('关闭').onClick(() => { if (!this.applying) this.close(); }))
      .addButton(b => b.setButtonText('确认同步已选项目').setCta().setDisabled(!this.scan.changes.length).onClick(async () => {
        if (this.applying) return; this.applying = true; b.setDisabled(true);
        try { const r = await this.plugin.apply(this.scan); this.message.setText(r); new Notice(r, 9000); }
        catch (e) { this.message.setText('未完成：' + e.message + '。请关闭窗口并重新扫描。'); console.error('[knowledge-map-sync]', e); }
        finally { this.applying = false; /* Keep disabled: preview is now stale even after a failure. */ }
      }));
  }
}
class Settings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    this.containerEl.empty(); this.containerEl.createEl('h2', { text: '知识地图同步（基础版）' });
    this.containerEl.createEl('p', { text: '只有点击预览并确认后才修改画布。无自动同步、无联网、无模型调用。请先关闭将被更新的画布标签页。' });
    new Setting(this.containerEl).setName('手动扫描').addButton(b => b.setButtonText('预览知识地图变化').onClick(() => this.plugin.preview()));
    new Setting(this.containerEl).setName('使用说明').addButton(b => b.setButtonText('打开说明').onClick(() => this.app.workspace.openLinkText('Excalidraw/知识地图/基础版同步使用说明.md', '', true)));
  }
}
module.exports = class KnowledgeMapSync extends Plugin {
  async onload() {
    this.data = Object.assign({ schema: 1, notes: {}, moves: {}, history: [] }, await this.loadData());
    this.busy = false; this.writeQueue = Promise.resolve();
    this.addRibbonIcon('network', '预览知识地图变化', () => this.preview());
    this.addCommand({ id: 'preview-sync', name: '预览并同步知识地图', callback: () => this.preview() });
    this.addSettingTab(new Settings(this.app, this));
    // Only remember rename events. This never edits a drawing or starts a scan.
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (!(file instanceof TFile) || !C.eligible(oldPath)) return;
      this.data.moves[oldPath] = file.path; this.persist().catch(e => console.error('[knowledge-map-sync] rename journal', e));
    }));
  }
  persist() { const snapshot = JSON.parse(JSON.stringify(this.data)); this.writeQueue = this.writeQueue.catch(() => {}).then(() => this.saveData(snapshot)); return this.writeQueue; }
  ea() {
    const plugin = this.app.plugins.getPlugin('obsidian-excalidraw-plugin');
    const api = plugin?.ea || window.ExcalidrawAutomate;
    if (!plugin || !api?.getAPI) throw Error('请先启用 Excalidraw，并等待它加载完成');
    return api.getAPI();
  }
  resolve(p, source) {
    const direct = this.app.vault.getAbstractFileByPath(p);
    if (direct instanceof TFile) return direct.path;
    return this.app.metadataCache.getFirstLinkpathDest(p, source)?.path || null;
  }
  openPaths() { const paths = new Set(); this.app.workspace.iterateAllLeaves(l => { if (l.view?.file?.path) paths.add(l.view.file.path); }); return paths; }
  async scan() {
    const ea = this.ea();
    try {
      const maps = this.app.vault.getMarkdownFiles().filter(f => f.path.startsWith(C.MAP_DIR + '/') && /^\d+-.+\.excalidraw\.md$/.test(f.name)).map(f => f.path).sort();
      if (!maps.length) throw Error('找不到现有知识地图');
      const docs = new Map(), refs = [];
      for (const map of maps) {
        const raw = await this.app.vault.read(this.app.vault.getAbstractFileByPath(map));
        const doc = C.parseDrawing(raw, s => ea.decompressFromBase64(s)); docs.set(map, { raw, doc });
        for (const r of C.cardRefs(doc, map, (p, m) => this.resolve(p, m))) {
          r.missing = !!doc.scene.elements.find(e => e.id === r.id)?.customData?.knowledgeMapSync?.missing;
          refs.push(r);
        }
      }
      const notes = [];
      for (const f of this.app.vault.getMarkdownFiles().filter(f => C.eligible(f.path))) {
        const raw = await this.app.vault.read(f); notes.push({ path: f.path, hash: hash(raw), nonempty: !!raw.trim() });
      }
      const changes = C.planChanges(notes, refs, this.data.notes, this.data.moves, maps);
      // Refresh fingerprints after planning. Keep missing paths for later rename matching.
      // This writes only plugin state, never source notes or drawings.
      this.data.notes = { ...this.data.notes, ...Object.fromEntries(notes.map(n => [n.path, { hash: n.hash, nonempty: n.nonempty }])) };
      await this.persist();
      return { maps, docs, refs, notes, changes };
    } finally { ea.destroy(); }
  }
  async preview() {
    if (this.busy) return new Notice('正在处理，请稍候');
    this.busy = true;
    try { const scan = await this.scan(); new Preview(this, scan).open(); }
    catch (e) { new Notice('知识地图扫描失败：' + e.message, 10000); console.error(e); }
    finally { this.busy = false; }
  }
  buildCard(ea, doc, source, title, detail, status = false) {
    ea.reset(); ea.style.fontFamily = 2; ea.style.fontSize = 22; ea.style.roughness = 0; ea.style.fillStyle = 'solid';
    const { x, y } = C.nextPosition(doc);
    // Plugin 2.30.0 does not recalculate wrapped height when width is provided.
    // Insert measured line breaks BEFORE addText so its own measurement sees every line.
    const textId = ea.addText(x + 24, y + 24, wrapMeasured(title, 22), { width: 452, autoResize: false });
    const text = ea.getElement(textId); text.link = status ? null : '[[' + source + ']]';
    ea.style.fontSize = 17;
    const descId = ea.addText(x + 24, text.y + text.height + 24, wrapMeasured(detail, 17), { width: 452, autoResize: false });
    const desc = ea.getElement(descId);
    ea.style.backgroundColor = status ? '#fff4e6' : '#eff6ff'; ea.style.strokeColor = status ? '#c27b19' : '#8da9c4';
    const rectId = ea.addRect(x, y, 500, Math.max(150, desc.y + desc.height + 26 - y));
    const rect = ea.getElement(rectId); rect.link = status ? null : '[[' + source + ']]';
    ea.addToGroup([rectId, textId, descId]);
    const elements = [rect, text, desc];
    for (const e of elements) {
      e.customData = { ...(e.customData || {}), knowledgeMapSync: { source, kind: status ? 'status' : 'card', version: 1 } };
      if (e.type === 'text') { e.rawText = e.text; e.originalText = e.text; }
    }
    C.appendElements(doc, elements); return elements.map(e => e.id);
  }
  markMissing(doc, item) {
    for (const ref of item.refs) {
      const e = doc.scene.elements.find(e => e.id === ref.id); if (!e) continue;
      e.customData = { ...(e.customData || {}), knowledgeMapSync: { ...(e.customData?.knowledgeMapSync || {}), source: item.old, missing: true, originalStroke: e.strokeColor, originalStyle: e.strokeStyle } };
      e.strokeColor = '#c27b19'; e.strokeStyle = 'dashed'; e.version++; e.versionNonce++; e.updated = Date.now();
    }
  }
  restore(doc, source) {
    for (const e of doc.scene.elements) {
      const meta = e.customData?.knowledgeMapSync; if (meta?.source !== source) continue;
      if (meta.missing) { e.strokeColor = meta.originalStroke; e.strokeStyle = meta.originalStyle; delete meta.missing; e.version++; e.versionNonce++; }
      if (meta.kind === 'status') { e.isDeleted = true; e.version++; e.versionNonce++; }
    }
  }
  async apply(scan) {
    if (this.busy) throw Error('另一项同步正在执行'); this.busy = true;
    let ea; const previousData = C.clone(this.data); let backup = '', committed = [], plans = new Map();
    try {
      ea = this.ea();
      if (typeof document !== 'undefined' && document.fonts) await document.fonts.ready;
      const items = scan.changes.filter(i => i.selected && (i.type !== 'add' || i.targets.length)).map(C.clone);
      if (!items.length) return '没有选中可同步项目，未修改画布。';
      for (const i of items) if (i.type === 'missing' && i.replacement) { i.type = 'rename'; i.path = i.replacement; }
      const renamedTargets = new Set(items.filter(i => i.type === 'rename').map(i => i.path));
      const work = items.filter(i => !(i.type === 'add' && renamedTargets.has(i.path)));
      for (const i of work) if (/[\[\]|\r\n]/.test(i.path)) throw Error('文件名含有不安全的链接字符，请先在 Obsidian 中调整文件名：' + i.path);
      const affected = new Set(work.flatMap(i => i.type === 'add' ? i.targets : i.refs.map(r => r.map)));
      const opened = [...affected].filter(p => this.openPaths().has(p));
      if (opened.length) throw Error('请先关闭这些画布的所有标签页，再重新预览：' + opened.join('、'));
      // Abort stale previews: compare all source contents and all drawings before applying.
      const paths = this.app.vault.getMarkdownFiles().filter(f => C.eligible(f.path)).map(f => f.path).sort();
      if (JSON.stringify(paths) !== JSON.stringify(scan.notes.map(n => n.path).sort())) throw Error('预览后文件列表发生变化');
      for (const n of scan.notes) if (hash(await this.app.vault.read(this.app.vault.getAbstractFileByPath(n.path))) !== n.hash) throw Error('预览后文档已更新：' + n.path);
      for (const p of affected) {
        const saved = scan.docs.get(p); if (!saved) throw Error('未知目标画布');
        if (await this.app.vault.read(this.app.vault.getAbstractFileByPath(p)) !== saved.raw) throw Error('预览后画布已更新：' + p);
        plans.set(p, { original: saved.raw, doc: C.parseDrawing(saved.raw, s => ea.decompressFromBase64(s)), added: [] });
      }
      for (const item of work) {
        for (const p of new Set(item.type === 'add' ? item.targets : item.refs.map(r => r.map))) {
          const plan = plans.get(p), doc = plan.doc;
          if (item.type === 'add') {
            const refs = C.cardRefs(doc, p, (a, b) => this.resolve(a, b));
            if (!refs.some(r => r.path === item.path)) {
              plan.added.push(...this.buildCard(ea, doc, item.path, C.basename(item.path), '新增文档区 · 手动确认收录\n' + (scan.notes.find(n => n.path === item.path)?.nonempty ? '打开原文阅读；摘要尚未填写。' : '空白笔记，待补充正文。')));
            }
          } else if (item.type === 'rename') {
            C.renameInDrawing(doc, item.old, item.path, (a, b) => this.resolve(a, b), p); this.restore(doc, item.path);
          } else if (item.type === 'missing') {
            this.markMissing(doc, { ...item, refs: item.refs.filter(r => r.map === p) });
            plan.added.push(...this.buildCard(ea, doc, item.old, '来源缺失 · 保留原卡片', item.old + '\n请确认是否改名；本工具没有删除原卡片或批注。', true));
          } else if (item.type === 'restore') this.restore(doc, item.path);
        }
      }
      for (const [p, plan] of plans) {
        C.validateAppend(scan.docs.get(p).doc, plan.doc, plan.added);
        plan.result = C.serializeDrawing(plan.doc);
        const again = C.parseDrawing(plan.result, s => ea.decompressFromBase64(s));
        for (const e of again.scene.elements.filter(e => !e.isDeleted && e.type === 'text')) if (!again.entries.has(e.id)) throw Error('输出文本索引不完整');
      }
      const adapter = this.app.vault.adapter, base = normalizePath(this.manifest.dir + '/backups');
      if (!await adapter.exists(base)) await adapter.mkdir(base);
      backup = normalizePath(base + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.json');
      await adapter.write(backup, JSON.stringify({ created: new Date().toISOString(), state: this.data, files: [...plans].map(([path, p]) => ({ path, content: p.original, afterHash: hash(p.result) })) }, null, 2));
      for (const [p, plan] of plans) {
        if (this.openPaths().has(p)) throw Error('画布被打开，停止后续写入：' + p);
        const file = this.app.vault.getAbstractFileByPath(p);
        if (!(file instanceof TFile)) throw Error('画布已移动：' + p);
        await this.app.vault.process(file, current => { if (current !== plan.original) throw Error('画布发生并发修改：' + p); return plan.result; });
        committed.push(p);
        if (await this.app.vault.read(file) !== plan.result) throw Error('写入后内容不一致：' + p);
      }
      const missingOld = Object.fromEntries(Object.entries(this.data.notes).filter(([p]) => !scan.notes.some(n => n.path === p)));
      this.data.notes = { ...missingOld, ...Object.fromEntries(scan.notes.map(n => [n.path, { hash: n.hash, nonempty: n.nonempty }])) };
      for (const i of work.filter(i => i.type === 'rename')) delete this.data.moves[i.old];
      this.data.history = [{ time: new Date().toISOString(), backup, maps: [...affected], operations: work.map(i => ({ type: i.type, path: i.path, old: i.old })) }, ...this.data.history].slice(0, 30);
      await this.persist();
      return `已同步 ${work.length} 项，更新 ${plans.size} 张图；原布局保留。备份：${backup}`;
    } catch (e) {
      this.data = { ...previousData, moves: { ...previousData.moves, ...this.data.moves } };
      // Restore only our exact writes. Never overwrite a subsequent user edit.
      const conflicts = [];
      for (const p of committed.reverse()) {
        const plan = plans.get(p), file = this.app.vault.getAbstractFileByPath(p);
        try { if (!file || this.openPaths().has(p)) throw Error('无法安全回退'); await this.app.vault.process(file, current => { if (current !== plan.result) throw Error('内容已改变'); return plan.original; }); }
        catch (_) { conflicts.push(p); }
      }
      throw Error(e.message + (conflicts.length ? '；以下文件需检查备份手动恢复：' + conflicts.join('、') : committed.length ? '；本次已写入的画布已回退' : '') + (backup ? '；备份 ' + backup : ''));
    } finally { ea?.destroy(); this.busy = false; }
  }
};
