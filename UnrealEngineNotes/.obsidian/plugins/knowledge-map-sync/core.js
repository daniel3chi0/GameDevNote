// 本文件仅供 test.cjs 离线测试使用。Obsidian 只加载 main.js，运行时逻辑已内联到 main.js；
// 修改核心逻辑时需同时更新 main.js 中的内联副本。
"use strict";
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
module.exports = { MAP_DIR, basename, eligible, parseDrawing, serializeDrawing, linkPath, cardRefs, suggest, planChanges, renameInDrawing, appendElements, nextPosition, validateAppend, clone };
