'use strict';
/**
 * 실제 다우오피스와 연결한다.
 *
 * 로그인은 사람이 앱이 띄운 다우오피스 창에서 직접 한다. 앱은 비밀번호를 보지 않고,
 * 로그인된 상태(쿠키)만 전용 공간(persist:daou)에 남는다. 껐다 켜도 남게 하는 일은 keep.js가 한다.
 *
 * 읽기는 다우오피스 화면이 쓰는 주소를 그대로 부르고, 예약, 취소, 휴가 신청은 보이지 않는 창에서
 * 실제 화면을 조작한다. 그래야 다우오피스의 자체 검사(중복, 예약 불가 요일)를 그대로 거친다.
 */
const { BrowserWindow, session, shell } = require('electron');
const { iso, toRooms, clashes, usedText, listRooms, closedReason } = require('./rooms');
const { missing } = require('../company');
const page = require('./page');
const savedLogin = require('./keep');
const leavePage = require('./leavepage');
const { lineOf, lineKey, monthsOf, planLeave, stateOf, noteOf, durationText } = require('./leave');

const PARTITION = 'persist:daou';
const LIST = (assetId) => `/gw/app/asset/${assetId}/list/reservation`;
const MINE = '/gw/api/asset/my/reservation/remnant';
const LEAVE = '/ehr/app/leave/my-leave-status';
const AWAY = '/gw/app/calendar'; // 메뉴 이름은 휴가현황
const DOC = (id) => `/gw/app/approval/document/${id}/integration/popup`;

class NeedLogin extends Error {
  constructor(code = '') { super('다우오피스에 로그인해 주세요.'); this.needLogin = true; this.code = code; }
}

/**
 * 다우오피스에 밝히는 브라우저 이름. 앱 이름과 Electron을 빼고 크롬만 남긴다.
 * 그대로 두면 다우오피스가 PC 메신저로 여겨서, 30분마다 만료되는 인증을 갱신해 주지 않는다.
 */
const plainAgent = (full) => full.replace(/ (?!(?:AppleWebKit|Chrome|Safari)\/)[^\s()/]+\/\S+/g, '');

let view = null;
const own = () => {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_, __, allow) => allow(false));
  ses.setUserAgent(plainAgent(ses.getUserAgent()));
  return ses;
};
const hostOf = (base) => (base ? new URL(base).hostname : '');

let note = () => {}; // 로그인이 언제 왜 풀렸는지 적는 곳. 시각과 다우오피스의 오류 번호만 적고 쿠키나 계정은 적지 않는다
const codeOf = async (res) => String((await res?.json().catch(() => null))?.code || '').slice(0, 20);

/** 앱을 켤 때 한 번 부른다. 지난번 로그인을 되살리고, 앞으로 바뀌는 로그인을 저장한다. */
async function wake(baseNow, file, logFile) {
  if (logFile) note = savedLogin.noteTo(logFile);
  if (baseNow()) await savedLogin.restore(own(), file, hostOf(baseNow()));
  savedLogin.watch(own(), file, () => hostOf(baseNow()));
}

/** 이 PC에서 다우오피스 로그인을 지운다. 다우오피스에도 로그아웃했다고 알린다. */
async function logout(base, file) {
  if (view && !view.isDestroyed()) view.close();
  if (base) await own().fetch(`${base}/api/portal/common/auth/logout`, { method: 'POST', credentials: 'include', signal: AbortSignal.timeout(5000) }).catch(() => {});
  await own().clearStorageData();
  savedLogin.forget(file);
  keep.clear();
}

const needUrl = (base) => { if (!base) throw new Error(missing('daouUrl')); };

function newWindow(options) {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: '다우오피스',
    autoHideMenuBar: true,
    ...options,
    webPreferences: { session: own(), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  return win;
}

const onLogin = (win, base) => new URL(win.webContents.getURL() || base).pathname.startsWith('/login');

async function ask(base, path) {
  needUrl(base);
  let res;
  try {
    res = await own().fetch(base + path, { credentials: 'include', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('다우오피스에 연결하지 못했어요. 인터넷이나 사내망을 확인하세요.');
  }
  const json = /json/.test(res.headers.get('content-type') || '');
  if (res.status === 401 || res.status === 403 || (res.ok && !json)) throw new NeedLogin(json ? await codeOf(res) : '');
  if (!res.ok) throw Object.assign(new Error(`다우오피스가 응답하지 않아요 (${res.status}).`), { status: res.status });
  return (await res.json()).data;
}

const REFRESH = '/api/portal/public/auth/refresh/login';
const alive = async (base) => { try { await ask(base, '/gw/api/asset'); return true; } catch (err) { if (err.needLogin) return false; throw err; } };

let renewing = null;
/**
 * 로그인은 남아 있는데 인증만 만료됐을 수 있다. 다우오피스 화면이 하는 것처럼 갱신을 부탁한다.
 * 바로 부탁해서 안 되면 첫 화면을 보이지 않게 열어 스스로 갱신하게 한다.
 * 그래도 안 되면 정말 로그아웃된 것이다.
 */
/** @param why 읽다가 받은 오류 번호 */
function renew(base, why = '') {
  renewing ??= (async () => {
    const asked = await own().fetch(base + REFRESH, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (asked?.ok && await alive(base)) return true;
    const said = asked ? `${asked.status} ${asked.ok ? '' : await codeOf(asked)}`.trim() : '연결 안 됨';
    const lost = (page) => { note(`로그인 풀림: 읽기 ${why || '-'}, 갱신 ${said}, 화면 ${page}`); return false; };

    const win = newWindow({ show: false });
    try {
      await win.loadURL(`${base}/home`).catch(() => {});
      for (let i = 0; i < 8 && !onLogin(win, base); i += 1) {
        if (await alive(base)) return true;
        await new Promise((done) => { setTimeout(done, 500); });
      }
      const at = new URL(win.webContents.getURL() || base);
      return lost(`${at.pathname} ${at.searchParams.get('errorType') || ''}`.trim().slice(0, 60));
    } catch {
      return lost('열지 못함');
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  })().finally(() => { renewing = null; }); // 어떻게 끝나든 비운다. 남겨 두면 다음 만료 때 갱신을 건너뛴다
  return renewing;
}

async function get(base, path) {
  try {
    return await ask(base, path);
  } catch (err) {
    if (!err.needLogin || !(await renew(base, err.code))) throw err;
    return ask(base, path);
  }
}

// --------------------------------------------------------------------- 창

/** 사람이 볼 다우오피스 창을 연다. */
function show(base, path = '/home') {
  needUrl(base);
  if (!view || view.isDestroyed()) {
    view = newWindow({});
    view.on('closed', () => { view = null; });
  }
  view.loadURL(base + path).catch(() => { /* 이동이 겹치면 취소된 쪽이 실패로 온다 */ });
  view.show();
  view.focus();
  return view;
}

let loginTurn = 0;
/** 로그인 창을 띄우고, 로그인되면 창을 닫고 알린다. 여러 번 불러도 마지막 것만 알린다. */
function login(base, onReady) {
  const my = ++loginTurn;
  const win = show(base);
  let done = false;
  const check = async () => {
    if (done || my !== loginTurn || win.isDestroyed() || onLogin(win, base)) return;
    try { await ask(base, '/gw/api/asset'); } catch { return; }
    if (done || my !== loginTurn) return;
    done = true;
    note('로그인함');
    if (!win.isDestroyed()) win.close();
    onReady();
  };
  win.webContents.on('did-navigate', check);
  win.webContents.on('did-navigate-in-page', check);
  win.webContents.on('did-finish-load', check);
}

/** 창에 열린 화면 안에서 코드를 실행한다. 화면이 멈춰도 앱이 같이 멈추지 않게 2분까지만 기다린다. */
function runIn(win, script, arg) {
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('다우오피스 화면이 너무 오래 걸려요.')), 120000); });
  const run = win.webContents.executeJavaScript(`(${script})(${JSON.stringify(arg ?? null)})`, true);
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}

/** 보이지 않는 창에서 화면 코드를 한 번 실행하고 닫는다. */
async function perform(base, path, script, arg) {
  const win = newWindow({ show: false, width: 1600, height: 1000 });
  try {
    await win.loadURL(base + path).catch(() => {});
    if (onLogin(win, base)) throw new NeedLogin();
    return await runIn(win, script, arg);
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

// ------------------------------------------------------------------- 회의실

let places = null; // { base, items, availability }
async function placesOf(base) {
  if (places?.base === base) return places;
  const assets = (await get(base, '/gw/api/asset')).filter((a) => !a.useRental && !a.otherCompany && a.hasItems !== false);
  const halls = assets.filter((a) => /회의|미팅|meeting|room/i.test(a.name));
  if (!halls.length) throw new Error('다우오피스 예약 메뉴에서 회의실을 찾지 못했어요.');
  const items = [];
  const availability = {};
  for (const { id } of halls) {
    const [detail, list] = await Promise.all([get(base, `/gw/api/asset/${id}`), get(base, `/gw/api/asset/${id}/item/?page=0&offset=100`)]);
    availability[id] = detail?.availabilityDate;
    items.push(...list.filter((i) => !i.useRental).map((i) => ({ id: String(i.id), assetId: String(i.assetId || id), name: i.name })));
  }
  places = { base, items, availability };
  return places;
}

const days = new Map(); // 날짜별 예약 목록. 글자를 칠 때마다 묻지 않도록 20초만 기억한다
async function reservations(base, date, fresh = false) {
  const { items } = await placesOf(base);
  const key = `${base} ${date}`;
  const kept = days.get(key);
  if (!fresh && kept && Date.now() - kept.at < 20000) return kept.list;
  const ids = [...new Set(items.map((i) => i.assetId))];
  const list = (await Promise.all(ids.map((id) => get(base, `/gw/api/asset/${id}/items/daily?fromDate=${encodeURIComponent(iso(date))}`)))).flat();
  days.set(key, { at: Date.now(), list });
  return list;
}

/** @param choose (방들, 글) => 글에서 말한 방들. 신청서를 채울 때만 준다 */
async function rooms(base, want, { fresh = false, work = null, choose = null } = {}) {
  const { items, availability } = await placesOf(base);
  const openAt = (slot) => items.filter((i) => !closedReason(availability[i.assetId], slot));
  const open = openAt(want);
  if (!open.length) throw new Error(closedReason(availability[items[0].assetId], want));
  const [list, named] = await Promise.all([reservations(base, want.date, fresh), choose?.(items, want.said)]);
  return work ? listRooms(list, { ...want, named }, { work, now: Date.now(), openAt }) : toRooms(open, list, want);
}

let busy = false;
async function alone(run) {
  if (busy) throw new Error('다른 신청을 처리하고 있어요. 잠시 뒤에 다시 눌러 주세요.');
  busy = true;
  try { return await run(); } finally { busy = false; days.clear(); }
}

/**
 * 예약한다. 확인을 누르기 전에 막히면 오류를 던지고(예약 안 됨),
 * 누른 뒤에는 예약 목록에서 실제로 잡혔는지 확인한다.
 * @returns { id } 잡힌 예약 번호. 눌렀는데 목록에서 못 찾으면 { unsure: true }
 */
const book = (base, want) => alone(async () => {
  const room = (await rooms(base, want, { fresh: true })).rooms.find((r) => r.id === want.roomId);
  if (!room) throw new Error('회의실을 골라 주세요.');
  if (!room.free) throw new Error(`방금 다른 예약이 들어왔어요. (${room.note})`);
  const [assetId, itemId] = want.roomId.split(':');
  const out = await perform(base, LIST(assetId), page.submitBooking, { ...want, itemId });
  if (out.before) throw new Error(`예약하지 못했어요. ${out.before}. 다우오피스 화면이 바뀌었을 수 있어요.`);

  // 다우오피스가 겹친 예약을 받아 주는 곳도 있다. 내 예약이 들어갔는지와 남과 겹쳤는지를 따로 본다.
  const isMine = (r) => Date.parse(r.startTime) === Date.parse(iso(want.date, want.start)) && Date.parse(r.endTime) === Date.parse(iso(want.date, want.end))
    && (r.properties || []).some((p) => p.content === want.title);
  let there = [];
  for (let i = 0; i < 4; i += 1) {
    there = clashes(await reservations(base, want.date, true).catch(() => []), itemId, want);
    const mine = there.find(isMine);
    if (mine) return { id: String(mine.id), room: room.name, clash: usedText(there.filter((r) => r !== mine)) };
    if (!out.closed && i > 0) break;
    await new Promise((done) => { setTimeout(done, 1000); });
  }
  // 새로 읽은 목록에 남의 예약만 있고 내 것은 끝내 없으면 안 된 것이다.
  if (there.length) throw new Error(`그 사이에 다른 예약이 들어왔어요. (${usedText(there)}) 내 예약은 안 됐어요.`);
  if (!out.closed) throw new Error('다우오피스가 예약을 받지 않았어요. 예약은 안 됐어요.');
  return { unsure: true, room: room.name, path: LIST(assetId) };
});

/** SeopAI로 잡은 예약 하나를 취소하고, 내 예약 목록에서 사라졌는지 확인한다. */
const cancel = (base, id) => alone(async () => {
  const mine = async () => (await get(base, MINE)).some((r) => String(r.id) === id);
  if (!(await mine())) return; // 다우오피스에서 이미 취소했다
  const out = await perform(base, '/gw/app/asset', page.cancelBooking, id);
  if (out.before) throw new Error(`취소하지 못했어요. ${out.before}.`);
  if (await mine()) throw new Error('취소를 눌렀지만 예약이 아직 남아 있어요. 다우오피스에서 확인해 주세요.');
});

// --------------------------------------------------------------------- 휴가

const keep = new Map(); // 신청서를 쓰는 동안 같은 것을 다시 묻지 않도록 잠깐 기억한다
async function once(base, key, ms, load) {
  const at = `${base} ${key}`;
  const kept = keep.get(at);
  if (kept && Date.now() - kept.at < ms) return kept.value;
  const value = await load();
  keep.set(at, { at: Date.now(), value });
  return value;
}
const MIN = 60 * 1000;
const docOf = (base, id) => get(base, `/gw/api/approval/document/${id}`);

/** 고를 수 있는 휴가 종류, 가장 최근 휴가 문서의 결재선, 이미 낸 휴가 */
const leaveBasics = (base) => once(base, 'leave', MIN, async () => {
  const [options, past, coming] = await Promise.all([
    get(base, '/api/attend/normal/approval/leave-application/default'),
    get(base, '/api/leave/normal/my/past'),
    get(base, '/api/leave/normal/my/upcoming'),
  ]);
  const taken = [...(coming?.elements || []), ...(past?.elements || [])];
  const ids = taken.map((l) => l.approvalDocsId).filter((id) => /^\d+$/.test(id || ''))
    .sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1)); // 번호가 클수록 나중에 쓴 문서다
  let line = null;
  for (const id of ids.slice(0, 3)) {
    line = lineOf(await docOf(base, id).catch((err) => { if (err.needLogin) throw err; return null; }));
    if (line) break;
  }
  const types = (options?.leaveCategoryList || []).map((c) => ({ id: String(c.id), name: String(c.name).trim() }));
  if (!types.length) throw new Error('다우오피스에서 고를 수 있는 휴가가 없어요.');
  return { types, line, taken };
});

const leaveType = (base, { id, name }) => once(base, `type ${id}`, MIN, async () => {
  const d = await get(base, `/api/attend/normal/approval/leave-application/${id}`);
  const left = d?.remainAnnualLeave?.remainDuration; // 결재 중인 휴가까지 이미 뺀 값이다
  const basis = left == null ? null : await get(base, '/api/leave/normal/my/annual/basis').catch(() => null);
  const next = basis?.outlook?.nextAccrual;
  const dayMin = (d?.regularWorkingHours || 28800) / 60;
  return { id, name, unit: d?.leaveUsageUnit, dayMin, remain: left == null ? null : left / 60, remainText: left == null ? '' : durationText(left / 60, dayMin),
    until: basis?.periodEndDate || '', next: next?.expectedQuantity?.formatted ? { date: next.expectedDate, text: next.expectedQuantity.formatted } : null };
});

/** 다우오피스 달력이 쉬는 날로 표시한 날 */
async function daysOff(base, typeId, from, to) {
  const months = await Promise.all(monthsOf(from, to).map(([y, m]) => once(base, `days ${typeId} ${y}-${m}`, 10 * MIN,
    () => get(base, `/api/attend/normal/approval/leave-application/calendar?year=${y}&month=${m}&leaveCategoryId=${typeId}`))));
  return new Set(months.flatMap((m) => m?.days || []).filter((d) => d.isHolidayNotHolidayReplacement).map((d) => d.date));
}

/**
 * 휴가 신청서에 보여 줄 것을 모은다. want가 있으면 실제로 신청될 내용(plan)까지 계산한다.
 * @returns { types, line, lineKey, type, plan }
 */
async function leave(base, want, { work, today, fresh = false }) {
  if (fresh) keep.clear();
  const { types, line, taken } = await leaveBasics(base);
  const out = { types, line, lineKey: lineKey(line), type: null, plan: null };
  const type = types.find((t) => t.name === want?.kind);
  if (!type) return out;
  out.type = await leaveType(base, type);
  if (want.date) out.plan = planLeave(want, work, { type: out.type, off: await daysOff(base, type.id, want.date, want.endDate), taken, today });
  return out;
}

/** 내 예약과 휴가, 관심 캘린더의 휴가를 따라갈 때 읽는 방법. 모두 읽기만 한다. */
const reader = (base) => ({
  rooms: () => get(base, MINE),
  room: (roomId, id) => { const [asset, item] = roomId.split(':'); return get(base, `/gw/api/asset/${asset}/item/${item}/reservation/${id}`); },
  leaves: async () => {
    const [coming, past] = await Promise.all([get(base, '/api/leave/normal/my/upcoming'), get(base, '/api/leave/normal/my/past')]);
    return { coming: coming?.elements || [], past: past?.elements || [] };
  },
  doc: async (id) => { const doc = await docOf(base, id); return { state: stateOf(doc), note: noteOf(doc) }; },
  follows: () => get(base, '/gw/api/calendar/feed?sort=sequence%20asc&page=0&offset=500'),
  events: (ids, from, to) => get(base, `/gw/api/calendar/event?${new URLSearchParams([
    ['timeMin', `${from}T00:00:00.000+09:00`], ['timeMax', `${to}T23:59:59.999+09:00`], ['includingAttendees', 'false'], ...ids.map((id) => ['calendarIds[]', id]),
  ])}`),
});

/**
 * 휴가를 낸다: 신청 창 채우기, 결재선 넣기, 결재요청.
 *
 * 결재 문서가 만들어지기 전에 막히면 오류를 던진다(낸 것 없음). 그 뒤에는 던지지 않는다.
 * 결재요청을 못 했으면 하던 창을 그대로 보여 줘서 사람이 이어서 할 수 있게 한다.
 * @param auto false면 결재요청 직전까지만 하고 창을 보여 준다
 * @param onClose 보여 준 창을 사람이 닫았을 때
 * @returns { docId, state: 'sent' | 'unsure' | 'handed', why }
 */
const applyLeave = (base, want, { auto, onClose, ...ctx }) => alone(async () => {
  const { type, plan, line, lineKey: key } = await leave(base, want, { ...ctx, fresh: true });
  if (!type || !plan) throw new Error('휴가 종류를 다시 골라 주세요.');
  if (key !== (want.lineKey || '')) throw new Error('결재선이 바뀌었어요. 다시 확인하고 도장을 찍어 주세요.');

  const job = { typeId: type.id, days: plan.days, unit: plan.unit, start: want.start, end: want.end, reason: want.reason, total: plan.total };
  const made = await perform(base, LEAVE, leavePage.writeLeave, job);
  if (made.before) throw new Error(`신청하지 못했어요. ${made.before.replace(/[.\s]+$/, '')}.`);
  keep.clear();
  const url = new URL(made.url, base);
  const docId = url.pathname.match(/^\/gw\/app\/approval\/document\/(\d+)(?:\/|$)/)?.[1];
  if (url.origin !== new URL(base).origin || !docId) {
    show(base, LEAVE);
    return { docId: '', state: 'handed', why: '결재 문서 주소를 알아보지 못했어요' };
  }

  const win = newWindow({ show: false, width: 1280, height: 900 });
  const handOver = (why) => {
    win.on('closed', () => { keep.clear(); onClose?.(); });
    win.show();
    win.focus();
    return { docId, state: 'handed', why };
  };
  try {
    await win.loadURL(url.href).catch(() => {});
    if (!line) return handOver('지난 휴가가 없어서 결재선을 몰라요');
    const ready = await runIn(win, leavePage.fillLine, { ...line, days: plan.days });
    if (!ready.ready) return handOver(ready.stop);
    if (!auto) return handOver('');
  } catch {
    return handOver('다우오피스 화면이 멈췄어요');
  }

  const done = await runIn(win, leavePage.requestLeave).catch(() => ({ pressed: true })); // 누른 뒤 화면이 넘어가면 답을 못 받는다
  if (!done.pressed) return handOver(done.stop);
  for (let i = 0; i < 6; i += 1) {
    const doc = await docOf(base, docId).catch(() => null);
    if (['sent', 'approved'].includes(stateOf(doc))) {
      win.destroy();
      keep.clear(); // 올리는 동안 읽어 둔 남은 연차는 이제 옛날 값이다
      return lineKey(lineOf(doc)) === key ? { docId, state: 'sent', why: '' } : { docId, state: 'unsure', why: '결재선이 보여 드린 것과 달라요' };
    }
    if (i === 4 && stateOf(doc) === 'handed') return handOver('다우오피스가 결재요청을 받지 않았어요');
    await new Promise((next) => { setTimeout(next, 1000); });
  }
  handOver('');
  return { docId, state: 'unsure', why: '결재요청을 눌렀지만 올라갔는지 확인하지 못했어요' };
});

module.exports = { plainAgent, isBusy: () => busy, wake, logout, show, login, rooms, book, cancel, leave, applyLeave, reader, DOC, AWAY };
