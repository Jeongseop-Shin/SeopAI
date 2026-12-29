'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const paths = require('./paths');
const { makeDate } = require('../shared/when');
const timeoff = require('../shared/timeoff');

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

const MEET_MODELS = ['accurate', 'light'];
const DEFAULTS = {
  practice: true, daouUrl: '', model: '', seal: '확인', workStart: '09:00', workEnd: '18:00',
  lunchStart: '12:00', lunchEnd: '13:00', halfAt: '', look: 'auto', leaveSubmit: 'auto', openAtLogin: false,
  remind: 10, msTenant: '', msClient: '', msWatch: true, meetModel: 'accurate',
  genUrl: '', llmUrl: '', portainerUrl: '',
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Entra의 ID. 테넌트는 회사 도메인(예: company.com)으로 적어도 된다. */
function cleanId(value, name, domain = false) {
  const text = String(value || '').trim().toLowerCase();
  if (!text || GUID.test(text) || (domain && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(text))) return text;
  throw new Error(`${name}가 이상해요. Entra 앱 등록의 개요 화면에서 그대로 복사해 주세요.`);
}

/** 사내 AI 생성 서버 주소. 회사 안에서만 쓰는 서버라 http도 받고, 안 적으면 http로 본다. */
function cleanGenUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url = null;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`); } catch { /* 아래에서 알린다 */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('AI 생성 서버 주소를 다시 확인하세요.');
  return url.origin;
}

/** 이 PC나 사설망(사내) 주소인지 */
const isPrivate = (host) => host === 'localhost' || /^(?:127|10)(?:\.\d+){3}$/.test(host)
  || /^192\.168(?:\.\d+){2}$/.test(host) || /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}$/.test(host);

/** 사내 LLM 서버 주소. 메시지와 메시지와 회의 내용이 회사 밖으로 나가지 않게 사설망 주소만 받는다. */
function cleanLlmUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url = null;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`); } catch { /* 아래에서 알린다 */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('LLM 서버 주소를 다시 확인하세요.');
  if (!isPrivate(url.hostname)) throw new Error('LLM 서버는 사내 IP 주소만 쓸 수 있어요. 메시지와 회의 내용이 회사 밖으로 나가지 않게 막아 뒀어요.');
  return url.origin;
}

/** 포테이너 주소. 토큰이 그대로 실려 가므로 https만 받고, http는 사내 IP 주소일 때만 받는다. */
function cleanPortainerUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url = null;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { /* 아래에서 알린다 */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('포테이너 주소를 다시 확인하세요.');
  if (url.protocol === 'http:' && !isPrivate(url.hostname)) throw new Error('포테이너 주소는 https로 시작해야 해요. 토큰이 새지 않게 막아 뒀어요.');
  return url.origin + url.pathname.replace(/\/+$/, ''); // 화면 주소를 복사하면 뒤에 붙는 #!/home은 버린다
}

function cleanUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  if (url.protocol !== 'https:') throw new Error('다우오피스 주소는 https로 시작해야 해요.');
  return url.origin;
}

const settings = {
  get: () => {
    const now = { ...DEFAULTS, ...readJson(paths.settingsFile(), {}) };
    if (!MEET_MODELS.includes(now.meetModel)) now.meetModel = DEFAULTS.meetModel; // 예전 모델을 골라 둔 설정
    return now;
  },
  save(patch) {
    const next = settings.get();
    if ('practice' in patch) next.practice = Boolean(patch.practice);
    if ('daouUrl' in patch) {
      try { next.daouUrl = cleanUrl(patch.daouUrl); }
      catch (err) { throw new Error(err.code === 'ERR_INVALID_URL' ? '다우오피스 주소를 다시 확인하세요.' : err.message); }
    }
    if ('genUrl' in patch) next.genUrl = cleanGenUrl(patch.genUrl);
    if ('llmUrl' in patch) next.llmUrl = cleanLlmUrl(patch.llmUrl);
    if ('portainerUrl' in patch) next.portainerUrl = cleanPortainerUrl(patch.portainerUrl);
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
    if ('msTenant' in patch) next.msTenant = cleanId(patch.msTenant, '디렉터리(테넌트) ID', true);
    if ('msClient' in patch) next.msClient = cleanId(patch.msClient, '애플리케이션(클라이언트) ID');
    if ('msWatch' in patch) next.msWatch = Boolean(patch.msWatch);
    if ('meetModel' in patch) next.meetModel = MEET_MODELS.includes(patch.meetModel) ? patch.meetModel : DEFAULTS.meetModel;
    if ('remind' in patch) next.remind = [0, 5, 10, 15, 30].includes(Number(patch.remind)) ? Number(patch.remind) : DEFAULTS.remind;
    if ('look' in patch) next.look = ['auto', 'light', 'dark'].includes(patch.look) ? patch.look : 'auto';
    // auto: 도장을 찍으면 결재요청까지, me: 결재요청은 사람이
    if ('leaveSubmit' in patch) next.leaveSubmit = patch.leaveSubmit === 'me' ? 'me' : 'auto';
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

/**
 * 도장을 찍은 신청서 기록.
 * status: practice(연습), booked(예약됨), cancelled(취소함), unsure(눌렀지만 확인 못 함),
 *         handed(다우오피스로 넘김, 마무리는 사람이), done(마무리했다고 표시함),
 *         sent(결재 진행 중), approved(승인됨), returned(반려됨)
 * docId: 휴가 결재 문서 번호. 있으면 상태를 다우오피스에서 다시 읽는다.
 */
const slips = {
  list: () => readJson(paths.slipsFile(), []),
  add(slip) {
    const next = [{ id: randomUUID(), at: new Date().toISOString(), ...slip }, ...slips.list()].slice(0, 300);
    writeJson(paths.slipsFile(), next);
    return next;
  },
  setDone(id, done) {
    const next = slips.list().map((s) => (s.id === id && ['handed', 'unsure', 'done'].includes(s.status) ? { ...s, status: done ? 'done' : 'handed' } : s));
    writeJson(paths.slipsFile(), next);
    return next;
  },
  /** @param more { status, fields, reservationId, docId } 중에서 바뀐 것 */
  patch(id, more) {
    const next = slips.list().map((s) => (s.id === id ? { ...s, ...more } : s));
    writeJson(paths.slipsFile(), next);
    return next;
  },
  remove(id) {
    const next = slips.list().filter((s) => s.id !== id);
    writeJson(paths.slipsFile(), next);
    return next;
  },
};

/** 다우오피스에서 가져온 내 예약과 휴가. 주소가 바뀌면 옛 주소에서 가져온 것은 버린다. */
const outside = {
  get(base) {
    const { rooms = [], leaves = [], base: from } = readJson(paths.outsideFile(), {});
    return from === base ? { rooms, leaves } : { rooms: [], leaves: [] };
  },
  save: (base, part) => writeJson(paths.outsideFile(), { base, ...outside.get(base), ...part }),
  forget: () => fs.rmSync(paths.outsideFile(), { force: true }),
};

/** Teams와 메일을 어디까지 읽었는지. 채팅마다 마지막으로 읽은 시각과 읽은 메일 번호. */
const msSeen = {
  get: () => {
    const s = readJson(paths.msFile(), {});
    return { who: s.who || '', floor: s.floor || '', chats: s.chats && typeof s.chats === 'object' ? s.chats : {}, mail: s.mail || '', mailIds: Array.isArray(s.mailIds) ? s.mailIds : [] };
  },
  save: (state) => writeJson(paths.msFile(), state),
  forget: () => fs.rmSync(paths.msFile(), { force: true }),
};

/**
 * 받은함: 자동으로 읽어 정리한 Teams와 메일. 새것이 앞에 온다.
 * status: new(아직 안 봄), done(다 봤음). replied: 답장을 보냈는지
 */
const inbox = {
  list: () => readJson(paths.inboxFile(), []),
  get: (id) => inbox.list().find((i) => i.id === id) || null,
  put(item) {
    const rest = inbox.list().filter((i) => i.id !== item.id);
    // 처리한 것은 오래된 것부터 버린다. 안 본 것은 남긴다.
    const next = [item, ...rest].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const keep = next.filter((i, n) => i.status === 'new' || n < 150);
    writeJson(paths.inboxFile(), keep.slice(0, 300));
    return keep;
  },
  patch(id, more) {
    const next = inbox.list().map((i) => (i.id === id ? { ...i, ...more } : i));
    writeJson(paths.inboxFile(), next);
    return next;
  },
  forget: () => fs.rmSync(paths.inboxFile(), { force: true }),
};

/** 이미 알린 것. 다시 시작해도 같은 알림이 두 번 가지 않게 파일에 둔다. */
const told = {
  list: () => readJson(paths.toldFile(), []),
  save: (keys) => writeJson(paths.toldFile(), keys),
};

module.exports = { settings, todos, slips, outside, told, msSeen, inbox, validDate, validTime };
