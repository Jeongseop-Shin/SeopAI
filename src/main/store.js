'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const paths = require('./paths');
const { makeDate } = require('./when');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    // 깨진 파일을 덮어써서 잃어버리지 않도록 옆에 남겨 둔다.
    try { fs.renameSync(file, `${file}.broken-${Date.now()}`); } catch { /* 이미 없음 */ }
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const DEFAULTS = { practice: true, daouUrl: '', model: '', seal: '확인' };

function cleanUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  if (url.protocol !== 'https:') throw new Error('다우오피스 주소는 https로 시작해야 해요.');
  return url.origin;
}

const settings = {
  get: () => ({ ...DEFAULTS, ...readJson(paths.settingsFile(), {}) }),
  save(patch) {
    const next = settings.get();
    if ('practice' in patch) next.practice = Boolean(patch.practice);
    if ('daouUrl' in patch) {
      try { next.daouUrl = cleanUrl(patch.daouUrl); }
      catch (err) { throw new Error(err.code === 'ERR_INVALID_URL' ? '다우오피스 주소를 다시 확인하세요.' : err.message); }
    }
    if ('model' in patch) next.model = String(patch.model || '');
    if ('seal' in patch) next.seal = String(patch.seal || '').trim().slice(0, 4) || DEFAULTS.seal;
    if (!next.practice && !next.daouUrl) throw new Error('실제로 쓰려면 다우오피스 주소가 필요해요.');
    writeJson(paths.settingsFile(), next);
    return next;
  },
};

const validDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') && makeDate(...d.split('-').map(Number))) || null;
const validTime = (t) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(t || '') ? t : null);

const todos = {
  list: () => readJson(paths.todosFile(), []),
  add(items) {
    const next = todos.list();
    for (const item of items.slice(0, 50)) {
      const task = String(item.task || '').trim().slice(0, 200);
      if (!task) continue;
      next.push({ id: randomUUID(), task, date: validDate(item.date), time: validTime(item.time), done: false });
    }
    writeJson(paths.todosFile(), next);
    return next;
  },
  setDone(id, done) {
    const next = todos.list().map((t) => (t.id === id ? { ...t, done: Boolean(done) } : t));
    writeJson(paths.todosFile(), next);
    return next;
  },
  edit(id, patch) {
    const task = String(patch.task || '').trim().slice(0, 200);
    if (!task) throw new Error('할 일을 적어 주세요.');
    const next = todos.list().map((t) => (t.id === id
      ? { ...t, task, date: validDate(patch.date), time: validTime(patch.time) } : t));
    writeJson(paths.todosFile(), next);
    return next;
  },
  remove(ids) {
    const next = todos.list().filter((t) => !ids.includes(t.id));
    writeJson(paths.todosFile(), next);
    return next;
  },
  /** 지운 것을 되돌린다. 이미 있는 것은 건너뛴다. */
  restore(items) {
    const next = todos.list();
    for (const t of items) {
      const task = String(t?.task || '').trim().slice(0, 200);
      if (!task || typeof t.id !== 'string' || next.some((n) => n.id === t.id)) continue;
      next.push({ id: t.id, task, date: validDate(t.date), time: validTime(t.time), done: Boolean(t.done) });
    }
    writeJson(paths.todosFile(), next);
    return next;
  },
};

module.exports = { settings, todos, validDate, validTime };
