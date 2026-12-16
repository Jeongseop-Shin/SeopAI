'use strict';
/**
 * 실제 다우오피스와 연결한다.
 *
 * 로그인은 사람이 앱이 띄운 다우오피스 창에서 직접 한다. 앱은 비밀번호를 보지 않고,
 * 로그인된 상태(쿠키)만 전용 공간(persist:daou)에 남는다.
 *
 * 읽기는 예약 화면이 쓰는 주소를 그대로 부르고, 예약과 취소는 보이지 않는 창에서
 * 실제 화면을 조작한다. 그래야 다우오피스의 자체 검사(중복, 예약 불가 요일)를 그대로 거친다.
 */
const { BrowserWindow, session, shell } = require('electron');
const { iso, toRooms, closedReason } = require('./rooms');
const page = require('./page');

const PARTITION = 'persist:daou';
const LIST = (assetId) => `/gw/app/asset/${assetId}/list/reservation`;

class NeedLogin extends Error {
  constructor() { super('다우오피스에 로그인해 주세요.'); this.needLogin = true; }
}

let view = null;
const own = () => {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_, __, allow) => allow(false));
  return ses;
};
const needUrl = (base) => { if (!base) throw new Error('설정에서 다우오피스 주소를 먼저 넣어 주세요.'); };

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
  if (res.status === 401 || res.status === 403 || (res.ok && !json)) throw new NeedLogin();
  if (!res.ok) throw new Error(`다우오피스가 응답하지 않아요 (${res.status}).`);
  return (await res.json()).data;
}

let renewing = null;
/**
 * 로그인은 남아 있는데 인증만 만료됐을 수 있다. 첫 화면을 보이지 않게 한 번 열어
 * 다우오피스가 스스로 갱신하게 한다. 로그인 화면으로 넘어가면 정말 로그아웃된 것이다.
 */
function renew(base) {
  renewing ??= (async () => {
    const win = newWindow({ show: false });
    try {
      await win.loadURL(`${base}/home`).catch(() => {});
      for (let i = 0; i < 8; i += 1) {
        if (onLogin(win, base)) return false;
        try { await ask(base, '/gw/api/asset'); return true; } catch (err) { if (!err.needLogin) return false; }
        await new Promise((done) => { setTimeout(done, 500); });
      }
      return false;
    } finally {
      if (!win.isDestroyed()) win.destroy();
      renewing = null;
    }
  })();
  return renewing;
}

async function get(base, path) {
  try {
    return await ask(base, path);
  } catch (err) {
    if (!err.needLogin || !(await renew(base))) throw err;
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
    if (!win.isDestroyed()) win.close();
    onReady();
  };
  win.webContents.on('did-navigate', check);
  win.webContents.on('did-navigate-in-page', check);
  win.webContents.on('did-finish-load', check);
}

/** 보이지 않는 창에서 화면 코드를 한 번 실행하고 닫는다. */
async function perform(base, path, script, arg) {
  const win = newWindow({ show: false, width: 1600, height: 1000 });
  try {
    await win.loadURL(base + path).catch(() => {});
    if (onLogin(win, base)) throw new NeedLogin();
    return await win.webContents.executeJavaScript(`(${script})(${JSON.stringify(arg)})`, true);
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

async function rooms(base, want, fresh) {
  const { items, availability } = await placesOf(base);
  const open = items.filter((i) => !closedReason(availability[i.assetId], want));
  if (!open.length) throw new Error(closedReason(availability[items[0].assetId], want));
  return toRooms(open, await reservations(base, want.date, fresh), want);
}

let busy = false;
async function alone(run) {
  if (busy) throw new Error('다른 예약을 처리하고 있어요. 잠시 뒤에 다시 눌러 주세요.');
  busy = true;
  try { return await run(); } finally { busy = false; days.clear(); }
}

/**
 * 예약한다. 확인을 누르기 전에 막히면 오류를 던지고(예약 안 됨),
 * 누른 뒤에는 예약 목록에서 실제로 잡혔는지 확인한다.
 * @returns { id } 잡힌 예약 번호. 눌렀는데 목록에서 못 찾으면 { unsure: true }
 */
const book = (base, want) => alone(async () => {
  const room = (await rooms(base, want, true)).rooms.find((r) => r.id === want.roomId);
  if (!room) throw new Error('회의실을 골라 주세요.');
  if (!room.free) throw new Error(`방금 다른 예약이 들어왔어요. (${room.note})`);
  const [assetId, itemId] = want.roomId.split(':');
  const out = await perform(base, LIST(assetId), page.submitBooking, { ...want, itemId });
  if (out.before) throw new Error(`예약하지 못했어요. ${out.before}. 다우오피스 화면이 바뀌었을 수 있어요.`);

  const same = (r) => String(r.itemId) === itemId
    && Date.parse(r.startTime) === Date.parse(iso(want.date, want.start)) && Date.parse(r.endTime) === Date.parse(iso(want.date, want.end));
  for (let i = 0; i < 4; i += 1) {
    const found = (await reservations(base, want.date, true).catch(() => [])).find(same);
    if (found) {
      if ((found.properties || []).some((p) => p.content === want.title)) return { id: String(found.id), room: room.name };
      throw new Error('그 사이에 다른 사람이 먼저 예약했어요.');
    }
    if (!out.closed && i > 0) throw new Error('다우오피스가 예약을 받지 않았어요. 예약은 안 됐어요.');
    await new Promise((done) => { setTimeout(done, 1000); });
  }
  return { unsure: true, room: room.name, path: LIST(assetId) };
});

/** SeopAI로 잡은 예약 하나를 취소하고, 내 예약 목록에서 사라졌는지 확인한다. */
const cancel = (base, id) => alone(async () => {
  const mine = async () => (await get(base, '/gw/api/asset/my/reservation/remnant')).some((r) => String(r.id) === id);
  if (!(await mine())) return; // 다우오피스에서 이미 취소했다
  const out = await perform(base, '/gw/app/asset', page.cancelBooking, id);
  if (out.before) throw new Error(`취소하지 못했어요. ${out.before}.`);
  if (await mine()) throw new Error('취소를 눌렀지만 예약이 아직 남아 있어요. 다우오피스에서 확인해 주세요.');
});

module.exports = { show, login, rooms, book, cancel };
