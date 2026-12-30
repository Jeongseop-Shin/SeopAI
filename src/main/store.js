'use strict';
/**
 * 이 PC의 자료를 읽고 쓰는 곳. 모두 seopai.db 하나에 있다(db.js).
 * 화면과 다른 코드는 표를 모르고, 여기서 주는 모양만 쓴다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const paths = require('./paths');
const { makeDate } = require('../shared/when');
const timeoff = require('../shared/timeoff');
const { company, missing, ADDRESSES } = require('./company');
const { open, copy } = require('./db');

const DAY = 24 * 60 * 60 * 1000;
let db = null;
let me = ''; // users.id. 지금은 이 PC를 쓰는 한 사람

/**
 * 파일을 연다. 맨 처음이면 예전 JSON 파일의 자료를 옮긴다(move.js). 원래 파일은 그대로 둔다.
 * @returns { restored, moved } restored: 파일이 깨져서 사본이나 빈 파일로 열었는지, moved: 이번에 옮겼으면 { problems }
 */
function start() {
  if (db) return { restored: '', moved: null };
  let moved = null;
  const first = (fresh) => {
    db = fresh;
    me = randomUUID();
    db.add('users', { id: me, email: null, name: '나', created_at: Date.now() });
    moved = require('./move').move(module.exports);
  };
  let out;
  try { out = open(paths.dbFile(), { backup: paths.backupFile(), first }); } catch (err) { db = null; throw err; }
  db = out.db;
  me = db.one('SELECT id FROM users ORDER BY created_at LIMIT 1').id;
  tidy();
  return { restored: out.restored, moved };
}
function stop() {
  db?.close();
  db = null;
}
/** 처음 쓸 때 연다. */
const sql = () => { if (!db) start(); return db; };

/** 하루가 지났으면 사본을 새로 뜬다. */
function backup(now = false) {
  let at = 0;
  try { at = fs.statSync(paths.backupFile()).mtimeMs; } catch { /* 아직 없다 */ }
  if (now || Date.now() - at > DAY) copy(sql(), paths.backupFile());
}
/** 지우기로 한 말이 남지 않게 밀린 쓰기 기록을 비우고 사본도 다시 뜬다. */
function scrub() {
  try {
    sql().all('PRAGMA wal_checkpoint(TRUNCATE)');
    backup(true);
  } catch { fs.rmSync(paths.backupFile(), { force: true }); }
}

const pack = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const unpack = (v) => (v ? JSON.parse(v) : null);
const iso = (ms) => new Date(ms).toISOString();
const msOf = (v) => { const n = Date.parse(v); return Number.isNaN(n) ? Date.now() : n; };

/** 켤 때 한 번: 오래된 것을 치운다. */
function tidy() {
  const old = Date.now() - 30 * DAY;
  db.run('DELETE FROM llm_runs WHERE at < ?', Date.now() - 365 * DAY);
  db.run("DELETE FROM slips WHERE status = 'draft' AND updated_at < ?", old); // 한 달 동안 안 건드린 쓰다 만 신청서
  db.run('DELETE FROM notices WHERE sent_at < ?', old);
}

// ---------------------------------------------------------------- 설정과 작은 값들

const state = {
  get: (key) => unpack(sql().one('SELECT value FROM app_state WHERE user_id = ? AND key = ?', me, key)?.value),
  set(key, value) {
    if (value === null || value === undefined || value === '') { sql().run('DELETE FROM app_state WHERE user_id = ? AND key = ?', me, key); return; }
    sql().add('app_state', { user_id: me, key, value: JSON.stringify(value), updated_at: Date.now() }, 'ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
  },
};

const MEET_MODELS = ['accurate', 'light'];
const DEFAULTS = {
  practice: true, model: '', seal: '확인', workStart: '09:00', workEnd: '18:00',
  lunchStart: '12:00', lunchEnd: '13:00', halfAt: '', look: 'auto', leaveSubmit: 'auto', openAtLogin: false,
  remind: 10, msWatch: true, devWatch: true, meetModel: 'accurate',
  ...Object.fromEntries(Object.keys(ADDRESSES).map((key) => [key, ''])),
};

const validDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') && makeDate(...d.split('-').map(Number))) || null;
const validTime = (t) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(t || '') ? t : null);

/** 이 PC에 저장된 그대로 */
function savedSettings() {
  const now = { ...DEFAULTS, ...state.get('settings') };
  if (!MEET_MODELS.includes(now.meetModel)) now.meetModel = DEFAULTS.meetModel; // 예전 모델을 골라 둔 설정
  return now;
}
/**
 * 주소는 .env 것만 쓴다. 저장된 주소는 설정 화면에 칸이 있던 때에 적은 것이라,
 * 아직 .env가 없는 PC에서만 쓴다. 섞어 쓰면 .env에서 비운 주소가 되살아나는데 지울 곳이 없다.
 */
function withCompany(now) {
  const { values, given } = company();
  return given ? { ...now, ...Object.fromEntries(Object.keys(ADDRESSES).map((key) => [key, values[key] || ''])) } : now;
}

const settings = {
  get: () => withCompany(savedSettings()),
  save(patch) {
    const next = savedSettings();
    if ('practice' in patch) next.practice = Boolean(patch.practice);
    for (const [key, { clean }] of Object.entries(ADDRESSES)) {
      if (key in patch) next[key] = clean(patch[key]); // 예전 설정 파일을 옮길 때만 온다(move.js)
    }
    if ('model' in patch) next.model = String(patch.model || '');
    if ('seal' in patch) next.seal = String(patch.seal || '').trim().slice(0, 4) || DEFAULTS.seal;
    if ('workStart' in patch) next.workStart = validTime(patch.workStart);
    if ('workEnd' in patch) next.workEnd = validTime(patch.workEnd);
    if (!next.workStart || !next.workEnd) throw new Error('출근과 퇴근 시간을 적어 주세요.');
    if (next.workEnd <= next.workStart) throw new Error('퇴근 시간이 출근 시간보다 늦어야 해요.');
    for (const key of ['lunchStart', 'lunchEnd', 'halfAt']) {
      if (key in patch) next[key] = validTime(patch[key]) || '';
    }
    if (Boolean(next.lunchStart) !== Boolean(next.lunchEnd)) throw new Error('점심은 시작과 끝을 둘 다 적거나 둘 다 비워 주세요.');
    if (next.lunchStart && next.lunchEnd <= next.lunchStart) throw new Error('점심 끝이 시작보다 늦어야 해요.');
    if (next.halfAt && (next.halfAt <= next.workStart || next.halfAt >= next.workEnd)) {
      throw new Error('반차 나누는 시간은 출근과 퇴근 사이여야 해요.');
    }
    if (!timeoff.fullDay(next)) throw new Error('점심을 빼면 일하는 시간이 없어요.');
    if ('openAtLogin' in patch) next.openAtLogin = Boolean(patch.openAtLogin);
    if ('msWatch' in patch) next.msWatch = Boolean(patch.msWatch);
    if ('meetModel' in patch) next.meetModel = MEET_MODELS.includes(patch.meetModel) ? patch.meetModel : DEFAULTS.meetModel;
    if ('devWatch' in patch) next.devWatch = Boolean(patch.devWatch);
    if ('remind' in patch) next.remind = [0, 5, 10, 15, 30].includes(Number(patch.remind)) ? Number(patch.remind) : DEFAULTS.remind;
    if ('look' in patch) next.look = ['auto', 'light', 'dark'].includes(patch.look) ? patch.look : 'auto';
    // auto: 도장을 찍으면 결재요청까지, me: 결재요청은 사람이
    if ('leaveSubmit' in patch) next.leaveSubmit = patch.leaveSubmit === 'me' ? 'me' : 'auto';
    if (!next.practice && !withCompany(next).daouUrl) throw new Error(`연습 모드를 끌 수 없어요. ${missing('daouUrl')}`);
    state.set('settings', next);
    return settings.get();
  },
};

/** 자료를 가져온 곳의 번호. 처음 보는 곳이면 적어 둔다. */
function source(kind, { url = '', account = '' } = {}) {
  const find = () => sql().one('SELECT id FROM connections WHERE user_id = ? AND kind = ? AND base_url = ? AND account = ?', me, kind, url, account)?.id;
  return find() || (sql().add('connections', { id: randomUUID(), user_id: me, kind, base_url: url, account, created_at: Date.now() }), find());
}

// ---------------------------------------------------------------- 할 일

const cleanTask = (t) => String(t || '').trim().slice(0, 200);
const todos = {
  list: () => sql().all('SELECT * FROM todos ORDER BY rowid').map((r) => ({ id: r.id, task: r.task, date: r.due_date, time: r.due_time, done: r.done_at !== null })),
  /** @returns 새로 생긴 번호들. 넣지 못한 것은 null */
  put: (items) => sql().tx(() => items.slice(0, 50).map((item) => {
    const task = cleanTask(item.task);
    if (!task) return null;
    const now = Date.now();
    const id = randomUUID();
    db.add('todos', { id, user_id: me, task, due_date: validDate(item.date), due_time: validTime(item.time), done_at: null, created_at: now, updated_at: now });
    return id;
  })),
  add(items) {
    todos.put(items);
    return todos.list();
  },
  setDone(id, done) {
    const now = Date.now();
    sql().run('UPDATE todos SET done_at = CASE WHEN ? THEN COALESCE(done_at, ?) END, updated_at = ? WHERE id = ?', done ? 1 : 0, now, now, String(id));
    return todos.list();
  },
  edit(id, patch) {
    const task = cleanTask(patch.task);
    if (!task) throw new Error('할 일을 적어 주세요.');
    sql().set('todos', String(id), { task, due_date: validDate(patch.date), due_time: validTime(patch.time), updated_at: Date.now() });
    return todos.list();
  },
  remove(ids) {
    sql().tx(() => ids.forEach((id) => db.run('DELETE FROM todos WHERE id = ?', String(id))));
    return todos.list();
  },
  /** 지운 것을 되돌린다. 이미 있는 것은 건너뛴다. */
  restore(items) {
    sql().tx(() => {
      for (const t of items) {
        const task = cleanTask(t?.task);
        if (!task || typeof t.id !== 'string') continue;
        const now = Date.now();
        db.add('todos', { id: t.id, user_id: me, task, due_date: validDate(t.date), due_time: validTime(t.time), done_at: t.done ? now : null, created_at: now, updated_at: now }, 'ON CONFLICT DO NOTHING');
      }
    });
    return todos.list();
  },
};

/** 메시지나 회의에서 뽑은 할 일. col: 'inbox_id' 또는 'meeting_id' */
const found = {
  /** 목록을 바꿔 적는다. 이미 할 일에 넣은 것은 새 목록에서 빠져도 넣었다는 기록을 남긴다. */
  put(col, owner, list, added = []) {
    const had = new Map(sql().all(`SELECT * FROM suggestions WHERE ${col} = ? AND added_at IS NOT NULL`, owner).map((r) => [r.task, r]));
    db.run(`DELETE FROM suggestions WHERE ${col} = ?`, owner);
    const add = (t, seq) => {
      const old = had.get(t.task);
      const at = old?.added_at ?? (added.includes(t.task) ? Date.now() : null);
      db.add('suggestions', {
        id: randomUUID(), [col]: owner, seq, task: String(t.task || ''), who: String(t.who || ''), due_text: String(t.dueText || ''),
        due_date: validDate(t.date), due_time: validTime(t.time), added_at: at, todo_id: old?.todo_id ?? null,
      });
    };
    list.forEach(add);
    for (const task of new Set([...had.keys(), ...added])) if (!list.some((t) => t.task === task)) add({ task }, null);
  },
  /** 할 일에 넣은 것을 표시하고 서로 잇는다. links: [[뽑은 할 일, 할 일 번호]] */
  mark: (col, owner, links) => sql().tx(() => links.forEach(([task, todo]) => {
    const hit = db.run(`UPDATE suggestions SET added_at = COALESCE(added_at, ?), todo_id = COALESCE(?, todo_id) WHERE ${col} = ? AND task = ?`, Date.now(), todo ?? null, owner, task);
    if (!hit) db.add('suggestions', { id: randomUUID(), [col]: owner, seq: null, task, added_at: Date.now(), todo_id: todo ?? null });
  })),
  /** @returns Map(주인 번호 -> { todos, added }) */
  of(col, owners) {
    const out = new Map(owners.map((id) => [id, { todos: [], added: [] }]));
    const rows = owners.length > 400 ? sql().all(`SELECT * FROM suggestions WHERE ${col} IS NOT NULL ORDER BY seq`)
      : sql().all(`SELECT * FROM suggestions WHERE ${col} IN (SELECT value FROM json_each(?)) ORDER BY seq`, JSON.stringify(owners));
    for (const r of rows) {
      const one = out.get(r[col]);
      if (!one) continue;
      if (r.seq !== null) one.todos.push({ task: r.task, who: r.who, dueText: r.due_text, date: r.due_date, time: r.due_time });
      if (r.added_at !== null && !one.added.includes(r.task)) one.added.push(r.task);
    }
    return out;
  },
};

// ---------------------------------------------------------------- 신청서

/**
 * 신청서는 쓰기 시작할 때부터 한 줄로 남는다. draft(쓰는 중) -> 도장 -> sending(하는 중) -> 결과.
 * 도장을 찍고 하는 중에 앱이 꺼졌으면 다시 켤 때 "됐는지 확인 필요"가 된다.
 *
 * 결과: practice(연습), booked(예약됨), cancelled(취소함), unsure(눌렀지만 확인 못 함),
 *       handed(다우오피스로 넘김, 마무리는 사람이), done(마무리했다고 표시함),
 *       sent(결재 진행 중), approved(승인됨), returned(반려됨), posted(보냄)
 * reservationId: 회의실 예약 번호. docId: 휴가 결재 문서 번호. 있으면 상태를 다우오피스에서 다시 읽는다.
 */
const OPEN = "('draft', 'sending')";
const NUMBER = { room: 'reservationId', leave: 'docId' };
const toSlip = (r) => ({
  id: r.id, at: iso(r.stamped_at ?? r.created_at), type: r.type, fields: unpack(r.fields), status: r.status,
  ...(NUMBER[r.type] && { [NUMBER[r.type]]: r.external_id }), ...(r.note && { note: r.note }),
});
const WITH_NOTE = "SELECT s.*, (SELECT note FROM slip_events e WHERE e.slip_id = s.id AND e.status = s.status ORDER BY e.at DESC, e.rowid DESC LIMIT 1) AS note FROM slips s";
/** 바뀐 것을 적는다. 상태가 바뀌었으면 언제 왜 바뀌었는지도 남긴다. */
function changeSlip(id, { status, fields, note = '', reservationId, docId }) {
  const now = Date.now();
  const number = reservationId ?? docId;
  sql().tx(() => {
    const was = db.one('SELECT status FROM slips WHERE id = ?', id);
    if (!was) return;
    db.set('slips', id, { ...(status && { status }), ...(fields && { fields: pack(fields) }), ...(number !== undefined && { external_id: String(number) }), updated_at: now });
    if (status && status !== was.status) db.add('slip_events', { id: randomUUID(), slip_id: id, status, note, at: now });
  });
}
const slips = {
  /** 도장을 찍은 것만. 새것이 앞에 온다. */
  list: () => sql().all(`${WITH_NOTE} WHERE s.status NOT IN ${OPEN} ORDER BY s.stamped_at DESC, s.rowid DESC`).map(toSlip),
  /** 이미 끝난 신청을 바로 적는다. 예전 자료를 옮길 때 쓴다. */
  put: (slip) => sql().tx(() => {
    const at = slip.at ? msOf(slip.at) : Date.now();
    const id = slip.id || randomUUID();
    db.add('slips', { id, user_id: me, type: slip.type, status: slip.status, fields: pack(slip.fields || {}), external_id: String(slip[NUMBER[slip.type]] || ''), created_at: at, stamped_at: at, updated_at: at });
    db.add('slip_events', { id: randomUUID(), slip_id: id, status: slip.status, note: '', at });
  }),
  setDone(id, done) {
    const now = sql().one('SELECT status FROM slips WHERE id = ?', id)?.status;
    if (['handed', 'unsure', 'done'].includes(now)) changeSlip(id, { status: done ? 'done' : 'handed' });
    return slips.list();
  },
  /** @param more { status, fields, note, reservationId, docId } 중에서 바뀐 것 */
  patch(id, more) {
    changeSlip(id, more);
    return slips.list();
  },
  remove(id) {
    sql().run(`DELETE FROM slips WHERE id = ? AND status <> 'sending'`, id);
    return slips.list();
  },

  /** 새 신청서를 쓰기 시작한다. target: 화면이 바꿀 수 없는 것 { notes, pull } @returns 번호 */
  draft({ type, fields, inbox: from = '', target = {} }) {
    const id = randomUUID();
    const now = Date.now();
    const known = from && sql().one('SELECT id FROM inbox_items WHERE id = ?', from);
    sql().add('slips', { id, user_id: me, type, status: 'draft', fields: pack(fields), target: pack(target), created_at: now, updated_at: now, inbox_id: known ? from : null });
    return id;
  },
  /** 아직 도장을 안 찍은 신청서. 없거나 이미 찍었으면 null */
  draftOf(id) {
    const r = sql().one("SELECT * FROM slips WHERE id = ? AND status = 'draft'", id);
    return r ? { id, type: r.type, fields: unpack(r.fields), inbox: r.inbox_id || '', target: unpack(r.target) || {} } : null;
  },
  /** 쓰는 중인 내용을 적어 둔다. */
  write: (id, fields) => { sql().run("UPDATE slips SET fields = ?, updated_at = ? WHERE id = ? AND status = 'draft'", pack(fields), Date.now(), id); },
  /** 쓰던 것을 버린다. */
  drop: (id) => sql().run("DELETE FROM slips WHERE id = ? AND status = 'draft'", id) > 0,
  /** 도장을 찍었다. 실제로 하기 전에 먼저 적어서, 두 번 누르거나 도중에 꺼져도 한 번만 하게 한다. @returns 처음 찍은 것인지 */
  stamp(id, fields, connection = null) {
    const now = Date.now();
    return sql().run("UPDATE slips SET status = 'sending', fields = ?, stamped_at = ?, updated_at = ?, connection_id = ? WHERE id = ? AND status = 'draft'", pack(fields), now, now, connection, id) > 0;
  },
  /** 확실히 안 됐다. 쓰던 그대로 돌려놓아 고쳐서 다시 찍을 수 있게 한다. */
  unstamp: (id, fields) => { sql().run("UPDATE slips SET status = 'draft', stamped_at = NULL, fields = ? WHERE id = ? AND status = 'sending'", pack(fields), id); },
  busy: () => Boolean(sql().one("SELECT 1 FROM slips WHERE status = 'sending'")),
  /** 지난번에 하는 중에 꺼진 신청. 됐는지 모르니 사람이 확인하게 한다. */
  recover() {
    const cut = sql().all("SELECT id FROM slips WHERE status = 'sending'");
    cut.forEach(({ id }) => changeSlip(id, { status: 'unsure', note: '처리하는 중에 앱이 꺼졌어요.' }));
    return cut.length;
  },
};

// ---------------------------------------------------------------- 다우오피스에서 가져온 것

const daouAt = (base) => sql().one("SELECT id FROM connections WHERE user_id = ? AND kind = 'daou' AND base_url = ?", me, base)?.id || '';
const PLAIN = {
  rooms: (r) => ({ title: r.title || r.room || '회의실', place: r.room || '', start_date: r.date, end_date: r.endDate || r.date, start_time: r.start || '', end_time: r.end || '', status: 'booked', number: r.id }),
  leaves: (l) => ({ title: l.kind || '휴가', place: '', start_date: l.date, end_date: l.endDate || l.date, start_time: '', end_time: '', status: l.status || 'unknown', number: l.docId }),
};
/** 내 예약과 휴가. 다른 주소에서 가져온 것은 보이지 않는다. */
const outside = {
  get(base) {
    const rows = sql().all('SELECT kind, detail FROM events WHERE connection_id = ? ORDER BY rowid', daouAt(base));
    const of = (kind) => rows.filter((r) => r.kind === kind).map((r) => unpack(r.detail));
    return { rooms: of('room'), leaves: of('leave') };
  },
  /** @param part { rooms } 또는 { leaves }. 적은 종류만 통째로 바꾼다 */
  save: (base, part) => sql().tx(() => {
    const from = source('daou', { url: base });
    const now = Date.now();
    for (const name of ['rooms', 'leaves'].filter((n) => part[n])) {
      const kind = name === 'rooms' ? 'room' : 'leave';
      for (const one of part[name]) {
        const { number, ...plain } = PLAIN[name](one);
        const slip = number ? db.one('SELECT id FROM slips WHERE user_id = ? AND type = ? AND external_id = ?', me, kind, String(number))?.id : null;
        // 번호를 지키면서 고친다. 회의록이 이 번호로 이어져 있다
        db.add('events', { id: randomUUID(), user_id: me, kind, connection_id: from, external_id: String(one.id), slip_id: slip ?? null, ...plain, detail: pack(one), updated_at: now },
          `ON CONFLICT (connection_id, kind, external_id) DO UPDATE SET ${['slip_id', 'title', 'place', 'start_date', 'end_date', 'start_time', 'end_time', 'status', 'detail', 'updated_at'].map((k) => `${k} = excluded.${k}`).join(', ')}`);
      }
      db.run('DELETE FROM events WHERE connection_id = ? AND kind = ? AND external_id NOT IN (SELECT value FROM json_each(?))', from, kind, JSON.stringify(part[name].map((o) => String(o.id))));
    }
  }),
  forget() {
    sql().run("DELETE FROM events WHERE connection_id IN (SELECT id FROM connections WHERE kind = 'daou')");
    fs.rmSync(paths.outsideFile(), { force: true }); // 옮기기 전의 파일
  },
};

/** 이미 알린 것. 같은 알림이 두 번 가지 않게 한다. */
const told = {
  list: () => sql().all('SELECT key FROM notices WHERE user_id = ? AND sent_at > ?', me, Date.now() - 3 * DAY).map((r) => r.key),
  add: (items) => sql().tx(() => items.forEach(({ key, title = '', body = '' }) => db.add('notices', { user_id: me, key, title, body, sent_at: Date.now() }, 'ON CONFLICT DO NOTHING'))),
};

// ---------------------------------------------------------------- 받은 메시지

/** Teams와 메일을 어디까지 읽었는지. 채팅마다 마지막으로 읽은 시각과 읽은 메일 번호. */
const msSeen = {
  get() {
    const rows = sql().all("SELECT m.key, m.value, c.account FROM sync_marks m JOIN connections c ON c.id = m.connection_id WHERE c.kind = 'ms' ORDER BY m.rowid");
    const out = { who: rows[0]?.account || '', floor: '', chats: {}, mail: '', mailIds: [] };
    for (const { key, value } of rows) {
      if (key.startsWith('chat:')) out.chats[key.slice(5)] = value;
      else if (key.startsWith('mail:')) out.mailIds.push(key.slice(5));
      else out[key] = value;
    }
    return out;
  },
  save: (s) => sql().tx(() => {
    const id = source('ms', { account: s.who });
    db.run("DELETE FROM sync_marks WHERE connection_id IN (SELECT id FROM connections WHERE kind = 'ms' AND id <> ?)", id);
    const next = new Map([['floor', s.floor], ['mail', s.mail], ...Object.entries(s.chats).map(([k, v]) => [`chat:${k}`, v]), ...s.mailIds.map((m) => [`mail:${m}`, '1'])]);
    const had = new Map(db.all('SELECT key, value FROM sync_marks WHERE connection_id = ?', id).map((r) => [r.key, r.value]));
    for (const [key, value] of next) {
      if (had.get(key) !== value) db.add('sync_marks', { connection_id: id, key, value: String(value || ''), updated_at: Date.now() }, 'ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
    }
    for (const key of had.keys()) if (!next.has(key)) db.run('DELETE FROM sync_marks WHERE connection_id = ? AND key = ?', id, key);
  }),
  forget() {
    sql().run("DELETE FROM sync_marks WHERE connection_id IN (SELECT id FROM connections WHERE kind = 'ms')");
    fs.rmSync(paths.msFile(), { force: true });
  },
};

const TEXT = 6000; // 카드 하나에서 모델이 읽는 글자 수(ms/read.js와 같다)
const RECENT = 300; // 화면에 보내는 다 본 카드 수. 더 오래된 것은 비서에게 물으면 찾는다
/**
 * 받은함: 자동으로 읽어 정리한 Teams와 메일. 새것이 앞에 온다.
 * status: new(아직 안 봄), done(다 봤음). replied: 답장을 보냈는지
 */
function toItems(rows) {
  const ids = rows.map((r) => r.id);
  const picked = found.of('inbox_id', ids);
  const texts = new Map();
  const bodies = ids.length > 400 ? sql().all('SELECT item_id, body FROM inbox_messages ORDER BY sent_at, rowid')
    : sql().all('SELECT item_id, body FROM inbox_messages WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY sent_at, rowid', JSON.stringify(ids));
  for (const { item_id: id, body } of bodies) texts.set(id, texts.has(id) ? `${texts.get(id)}\n${body}` : body);
  return rows.map((r) => ({
    id: r.id, key: `${r.kind}:${r.thread_key}`, kind: r.kind, who: r.who, title: r.title, address: r.address, link: r.link,
    chatId: r.kind === 'teams' ? r.thread_key : '', mailId: r.kind === 'mail' ? r.thread_key : '',
    at: iso(r.last_at), date: r.day, text: (texts.get(r.id) || '').slice(-TEXT), count: r.count, summary: r.summary, ...picked.get(r.id),
    meeting: unpack(r.meeting), reply: r.reply_draft, engine: r.engine, status: r.read_at === null ? 'new' : 'done', replied: r.replied_at !== null,
  }));
}
const inbox = {
  /** 안 본 것 모두와 최근에 본 것 */
  list: () => toItems(sql().all(`SELECT * FROM inbox_items WHERE read_at IS NULL OR id IN (SELECT id FROM inbox_items WHERE read_at IS NOT NULL ORDER BY last_at DESC LIMIT ${RECENT}) ORDER BY last_at DESC, rowid DESC`)),
  /** 지금까지 받은 것 모두 */
  all: () => toItems(sql().all('SELECT * FROM inbox_items ORDER BY last_at DESC, rowid DESC')),
  get: (id) => toItems(sql().all('SELECT * FROM inbox_items WHERE id = ?', String(id)))[0] || null,
  /** 카드를 넣거나 고친다. messages: 새로 온 원문 [{ id, who, key, at, text }]. 처음 보는 원문이 하나도 없는 새 카드는 넣지 않는다. */
  put: (item) => sql().tx(() => {
    const had = db.one('SELECT read_at, replied_at, connection_id FROM inbox_items WHERE id = ?', item.id);
    const messages = item.messages || (had ? [] : [{ id: null, who: item.who, key: '', at: item.at, text: item.text }]);
    const fresh = messages.filter((m) => !m.id || !db.one('SELECT 1 FROM inbox_messages WHERE user_id = ? AND external_id = ?', me, m.id));
    if (!had && !fresh.length) return;
    const account = msSeen.get().who;
    const row = {
      kind: item.kind, thread_key: item.chatId || item.mailId || '', who: item.who, address: item.address || '', title: item.title || '', link: item.link || '',
      summary: item.summary || '', reply_draft: item.reply || '', meeting: pack(item.meeting), engine: item.engine, day: item.date, count: item.count || 1, last_at: msOf(item.at),
      read_at: item.status === 'done' ? had?.read_at ?? Date.now() : null, replied_at: item.replied ? had?.replied_at ?? Date.now() : null,
    };
    if (had) db.set('inbox_items', item.id, row);
    else db.add('inbox_items', { id: item.id, user_id: me, connection_id: account ? source('ms', { account }) : null, ...row });
    for (const m of fresh) db.add('inbox_messages', { id: randomUUID(), user_id: me, item_id: item.id, external_id: m.id ?? null, sender: m.who || '', sender_key: m.key || '', body: String(m.text || ''), sent_at: msOf(m.at) });
    found.put('inbox_id', item.id, item.todos || [], item.added || []);
  }),
  /** @param more { status, replied } 중에서 바뀐 것 */
  patch(id, { status, replied }) {
    const now = Date.now();
    sql().set('inbox_items', String(id), { ...(status && { read_at: status === 'done' ? now : null }), ...(replied && { replied_at: now }) });
    return inbox.list();
  },
  /** 뽑은 할 일을 넣었다고 적는다. links: [[뽑은 할 일, 할 일 번호]] */
  added: (id, links) => found.mark('inbox_id', id, links),
  forget() {
    sql().run('DELETE FROM inbox_items');
    fs.rmSync(paths.inboxFile(), { force: true });
    scrub();
  },
};

// ---------------------------------------------------------------- 비서와 나눈 대화

const KINDS = ['text', 'answer', 'digest', 'slip', 'server', 'git'];
const MOST = 100; // 다시 켰을 때 보여 주는 말 수
function cleanTalk({ kind, body, card, slip }) {
  const out = {};
  if (kind !== undefined) out.kind = KINDS.includes(kind) ? kind : 'text';
  if (body !== undefined) out.body = String(body || '').slice(0, 20000);
  if (card !== undefined) { const text = pack(card); out.card = text && text.length < 300000 ? text : null; }
  if (slip !== undefined) out.slip_id = slip && sql().one('SELECT id FROM slips WHERE id = ?', String(slip)) ? String(slip) : null;
  return out;
}
const chats = {
  /** 지금 보고 있는 대화의 번호. 새 대화면 빈 글자 */
  current: () => state.get('chat') || '',
  /** @param id 화면이 정한 번호. 나중에 같은 말을 고칠 때(edit) 쓴다 */
  add({ role, id = randomUUID(), ...rest }) {
    const now = Date.now();
    sql().tx(() => {
      let chat = chats.current();
      if (!db.one('SELECT 1 FROM chats WHERE id = ?', chat)) {
        chat = randomUUID();
        db.add('chats', { id: chat, user_id: me, created_at: now, updated_at: now });
        state.set('chat', chat);
      }
      const said = cleanTalk({ kind: 'text', body: '', ...rest });
      db.add('chat_messages', { id: String(id), chat_id: chat, role: role === 'user' ? 'user' : 'assistant', ...said, created_at: now });
      if (role === 'user') db.run("UPDATE chats SET title = ? WHERE id = ? AND title = ''", said.body.replace(/\s+/g, ' ').trim().slice(0, 60), chat);
      db.set('chats', chat, { updated_at: now });
    });
    return id;
  },
  edit: (id, patch) => { sql().set('chat_messages', String(id), cleanTalk(patch)); },
  /** 대화 하나의 마지막 말들. 신청서는 지금 상태로 준다. */
  read(id = chats.current()) {
    const rows = sql().all('SELECT * FROM (SELECT rowid AS n, * FROM chat_messages WHERE chat_id = ? ORDER BY rowid DESC LIMIT ?) ORDER BY n', id, MOST);
    return rows.map((r) => ({ id: r.id, role: r.role, kind: r.kind, body: r.body, card: unpack(r.card), at: r.created_at, slip: r.slip_id && slips.any(r.slip_id) }));
  },
  list: () => sql().all('SELECT id, title, updated_at AS at FROM chats ORDER BY updated_at DESC LIMIT 200').map((r) => ({ ...r })),
  open(id) {
    if (sql().one('SELECT 1 FROM chats WHERE id = ?', String(id))) state.set('chat', String(id));
    return chats.read();
  },
  fresh: () => { state.set('chat', ''); },
  remove(id) {
    sql().tx(() => {
      db.run("DELETE FROM slips WHERE status = 'draft' AND id IN (SELECT slip_id FROM chat_messages WHERE chat_id = ?)", String(id)); // 쓰다 만 신청서는 대화에서만 볼 수 있다
      db.run('DELETE FROM chats WHERE id = ?', String(id));
    });
    if (chats.current() === id) chats.fresh();
    scrub();
  },
  /** 찾아보고 답한 것들을 물은 말과 짝지어 준다. 새것이 앞에 온다. where: 어느 대화만 볼지, since: 언제부터 */
  pairs({ where = '', since = 0, most = 1000 } = {}) {
    return sql().all(`SELECT a.body AS a, a.created_at AS at, (SELECT body FROM chat_messages q WHERE q.chat_id = a.chat_id AND q.role = 'user' AND q.rowid < a.rowid ORDER BY q.rowid DESC LIMIT 1) AS q
      FROM chat_messages a WHERE a.kind = 'answer' AND a.created_at >= ? AND (? = '' OR a.chat_id = ?) ORDER BY a.rowid DESC LIMIT ?`, since, where, where, most)
      .map((r) => ({ q: r.q || '', a: r.a, at: r.at }));
  },
};
/** 상태에 상관없이 신청서 하나. 쓰는 중이면 status가 draft다. */
slips.any = (id) => { const r = sql().one(`${WITH_NOTE} WHERE s.id = ?`, id); return r ? { ...toSlip(r), notes: unpack(r.target)?.notes || [] } : null; };

// ---------------------------------------------------------------- 회의록

const toMeeting = (r, more) => ({
  id: r.id, title: r.title, date: r.date, startedAt: r.started_at, endedAt: r.ended_at, seconds: r.seconds, status: r.status, model: r.model,
  notes: r.notes ? { ...unpack(r.notes), ...more } : null,
});
/** 지금 하고 있는 예약 */
function eventNow(at) {
  const d = new Date(at + 10 * 60 * 1000); // 조금 일찍 시작해도 잇는다
  const two = (n) => String(n).padStart(2, '0');
  const [date, time] = [`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, `${two(d.getHours())}:${two(d.getMinutes())}`];
  return sql().one("SELECT id FROM events WHERE user_id = ? AND kind = 'room' AND start_date = ? AND start_time <> '' AND start_time <= ? AND end_time > ? ORDER BY start_time DESC LIMIT 1", me, date, time, time)?.id ?? null;
}
const meets = {
  /** 지난 회의 목록. 받아 적은 문장은 빼고 수만 준다. */
  list() {
    const rows = sql().all('SELECT m.*, (SELECT COUNT(*) FROM meeting_lines l WHERE l.meeting_id = m.id) AS count FROM meetings m ORDER BY m.started_at DESC, m.rowid DESC');
    const picked = found.of('meeting_id', rows.map((r) => r.id));
    return rows.map((r) => ({ ...toMeeting(r, picked.get(r.id)), count: r.count }));
  },
  get(id) {
    const r = sql().one('SELECT * FROM meetings WHERE id = ?', String(id));
    if (!r) return null;
    const lines = sql().all('SELECT at_sec, text FROM meeting_lines WHERE meeting_id = ? ORDER BY seq', r.id).map((l) => ({ t: l.at_sec, text: l.text }));
    return { ...toMeeting(r, found.of('meeting_id', [r.id]).get(r.id)), lines };
  },
  /** 문장을 뺀 나머지를 적는다. */
  put: (m) => sql().tx(() => {
    const { todos: list = [], added = [], ...notes } = m.notes || {};
    const row = { title: m.title, date: m.date, started_at: m.startedAt, ended_at: m.endedAt ?? null, seconds: m.seconds || 0, status: m.status, model: m.model || '', notes: m.notes ? pack(notes) : null };
    if (db.one('SELECT 1 FROM meetings WHERE id = ?', m.id)) db.set('meetings', m.id, row);
    else db.add('meetings', { id: m.id, user_id: me, event_id: m.status === 'live' ? eventNow(m.startedAt) : null, ...row });
    found.put('meeting_id', m.id, list, added);
  }),
  addLine: (id, line) => { sql().run('INSERT INTO meeting_lines (meeting_id, seq, at_sec, text) SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ? FROM meeting_lines WHERE meeting_id = ?', id, line.t, line.text, id); },
  /** 몇 번째 문장을 지운다. 지운 말이 사본과 옮기기 전 파일에도 남지 않게 한다. */
  removeLine(id, index) {
    sql().run('DELETE FROM meeting_lines WHERE meeting_id = ? AND seq = (SELECT seq FROM meeting_lines WHERE meeting_id = ? ORDER BY seq LIMIT 1 OFFSET ?)', id, id, index);
    meets.clean(id);
  },
  remove(id) {
    sql().run('DELETE FROM meetings WHERE id = ?', String(id));
    meets.clean(id);
  },
  clean(id) {
    fs.rmSync(path.join(paths.meetingsDir(), `${String(id).replace(/[^\w-]/g, '')}.json`), { force: true });
    scrub();
  },
  added: (id, links) => found.mark('meeting_id', id, links),
};

/** 모델을 얼마나 썼는지. 서버리스로 옮길 때 비용을 어림하는 데 쓴다. 무엇을 물었는지는 적지 않는다. */
const runs = {
  add: ({ task, place, model, read = null, wrote = null, ms, ok }) => { sql().add('llm_runs', { user_id: me, task, place, model, tokens_in: read, tokens_out: wrote, ms: Math.round(ms), ok: ok ? 1 : 0, at: Date.now() }); },
};

module.exports = { start, stop, backup, state, settings, source, todos, slips, outside, told, msSeen, inbox, chats, meets, runs, validDate, validTime, tx: (run) => sql().tx(run) };
