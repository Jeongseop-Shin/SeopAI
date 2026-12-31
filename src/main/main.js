'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  app, BrowserWindow, Tray, Menu, Notification, globalShortcut, ipcMain, clipboard, nativeImage, shell, safeStorage, powerMonitor, powerSaveBlocker, session, net,
  systemPreferences, utilityProcess, dialog,
} = require('electron');

const paths = require('./paths');
const when = require('../shared/when');
const timeoff = require('../shared/timeoff');
const ollama = require('./ollama');
const store = require('./store');
const { company, missing, ADDRESSES } = require('./company');
const { due } = require('./remind');
const { readCommand, readMessage, readTodo, readIncoming, readMeeting, askMeeting, pickRooms, kindOf, withoutAsk } = require('./interpret');
const practice = require('./daou/practice');
const live = require('./daou/live');
const mine = require('./daou/mine');
const { away: readAway } = require('./daou/away');
const { createLoginPrompt } = require('./daou/loginprompt');
const { createGen } = require('./gen');
const { createPortainer } = require('./portainer');
const { createGitea } = require('./gitea');
const { createDesk } = require('./desk');
const { createDevWatch } = require('./devwatch');
const { help } = require('./helper');
const update = require('./update');
const { createLogin } = require('./ms/login');
const { createGraph } = require('./ms/graph');
const { createWatch } = require('./ms/watch');
const { createEngine } = require('./meet/engine');
const { createEar } = require('./meet/ear');
const { createMeetings } = require('./meet/meetings');
const { createAutostart } = require('./autostart');

const { settings, todos, slips, outside, told, msSeen, inbox, chats, meets, validDate, validTime } = store;

app.setPath('userData', paths.home());
app.commandLine.appendSwitch('lang', 'ko'); // 날짜와 시간 칸을 한국식으로 보여 준다
if (!app.requestSingleInstanceLock()) {
  // 이미 켜져 있으면 그쪽이 창을 연다. 준비를 시작하기 전에 바로 끝내야 같은 캐시 폴더를 두고 다투지 않는다.
  // 한글은 Windows 터미널에서 깨질 수 있어서 영어로 적는다.
  console.log('SeopAI is already running.');
  app.exit(0);
}

const APP_ID = 'SeopAI';
const TOAST_ID = '{6B0E5C1D-3C0B-4E0A-9B57-5E0A1D7C2F41}'; // 알림을 눌렀을 때 Windows가 이 앱을 찾는 번호
const MAC = process.platform === 'darwin';
const HOTKEY = 'CommandOrControl+Shift+Space'; // Windows는 Ctrl, Mac은 Cmd
const ICON = path.join(__dirname, '../../assets/icon.png');
const TITLE_BAR = {
  light: { color: '#ffffff', symbolColor: '#1c2046' },
  dark: { color: '#1b1e42', symbolColor: '#eceefb' },
};
let win = null;
let tray = null;
let quitting = false;
const arg = (name) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

// ------------------------------------------------------------------ 창

function createWindow() {
  win = new BrowserWindow({
    show: arg('hidden') === null, // 켜질 때부터 트레이에만 있을 수도 있다
    width: 1280,
    height: 860,
    minWidth: 1000,
    minHeight: 640,
    title: 'SeopAI',
    icon: ICON,
    backgroundColor: '#171a38',
    autoHideMenuBar: true,
    // 하늘이 창 꼭대기까지 이어지도록 제목 줄을 없애고, 창 버튼만 남긴다.
    titleBarStyle: 'hidden',
    // Windows는 오른쪽 위에 창 버튼을 그려 주고, Mac은 왼쪽 위 신호등 버튼을 메뉴 위에 둔다
    ...(MAC ? { trafficLightPosition: { x: 13, y: 15 } } : { titleBarOverlay: { ...TITLE_BAR.light, height: 44 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // 마이크는 회의록 화면에만 준다. 카메라나 화면 녹화는 주지 않는다.
  const ours = (wc) => wc === win?.webContents;
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
    done(permission === 'media' && ours(wc) && (details.mediaTypes || []).length > 0 && details.mediaTypes.every((t) => t === 'audio'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && ours(wc));
  // 앱 화면은 우리 파일만 보여 준다. 붙여넣은 글의 링크로 화면이 바뀌지 않게 한다.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function show() {
  if (!win) return;
  if (MAC) app.show(); // 앱째 숨겨 뒀으면 앱부터 꺼내야 창이 보인다
  win.show();
  win.focus();
  if (MAC) app.focus({ steal: true }); // 다른 앱을 쓰다가 불러도 맨 앞으로 나온다
  win.webContents.send('focus-input');
}
/** 창을 숨기고 쓰던 앱으로 돌아간다. Mac은 앱째 숨겨야 돌아가는데, 다우오피스나 AI 생성 창이 떠 있으면 같이 사라지니 이 창만 숨긴다. */
function hide() {
  win.hide();
  if (MAC && !BrowserWindow.getAllWindows().some((w) => w.isVisible())) app.hide();
}
const toggle = () => (win.isVisible() && win.isFocused() ? hide() : show());

app.whenReady().then(async () => {
  let opened;
  try { opened = store.start(); } catch (err) {
    dialog.showErrorBox('SeopAI를 켜지 못했어요', `이 PC의 자료를 열지 못했어요. 자료는 그대로 있어요.\n${paths.dbFile()}\n\n${err.message}`);
    app.exit(1);
    return;
  }
  slips.recover(); // 지난번에 처리하는 중에 꺼진 신청
  if (process.platform === 'win32') {
    try { signIn(); } catch { /* 알림 이름표를 못 붙여도 앱은 켜져야 한다 */ }
  }
  await live.wake(() => settings.get().daouUrl, paths.loginFile(), paths.loginLogFile()).catch(() => {}); // 안 되면 다시 로그인하면 된다
  if (MAC && !app.isPackaged) app.dock.setIcon(path.join(__dirname, '../../assets/icon-mac.png')); // npm start로 켜면 Electron 아이콘이 뜬다
  createWindow();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('SeopAI');
  trayMenu();
  tray.on('click', toggle);
  globalShortcut.register(HOTKEY, toggle);
  if (settings.get().openAtLogin) startWithPc(true); // 폴더를 옮겼어도 맞는 곳을 가리키게 한다
  meetings.recover(); // 지난번에 꺼지면서 끝내지 못한 회의
  win.webContents.once('did-finish-load', async () => { await lookForUpdate({ starting: true }); followDaou(); syncWatch(); });
  // 자리로 돌아오면 1분을 기다리지 않고 바로 확인한다
  for (const e of ['unlock-screen', 'resume', 'user-did-become-active']) powerMonitor.on(e, () => watch.wake());
  tellOpened(opened);
  setInterval(lookForUpdate, 10 * 60 * 1000);
  const keepCopy = () => { try { store.backup(); } catch (err) { console.error('backup failed:', err.message); } }; // 다음에 다시 뜬다
  setTimeout(keepCopy, 30 * 1000);
  setInterval(keepCopy, 60 * 60 * 1000);
  win.on('show', () => {
    if (Date.now() - lookedAt > 60 * 1000) lookForUpdate();
    watch.wake();
    setImmediate(loginPrompt.shown); // 앱 창이 앞으로 나온 뒤에 띄워야 로그인 창이 뒤에 깔리지 않는다
  });
  setInterval(remindSoon, 15 * 1000);
  setTimeout(watchDev, 60 * 1000); // 켜고 1분 뒤에 본 것을 기준으로 삼는다
  setInterval(watchDev, 5 * 60 * 1000);
  // 로그인이 풀렸으면 자주 물어봐야 소용없다
  setInterval(() => { if (Date.now() - daou.tried >= (daou.login ? 30 : 5) * 60 * 1000) followDaou(); }, 60 * 1000);
});
app.on('second-instance', (_, argv) => { if (!argv.includes('--hidden')) show(); });
app.on('activate', () => show()); // Mac: Dock 아이콘을 누르면 창을 연다
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); ear.close(); store.stop(); });

// ---------------------------------------------------------------- 새 버전

/**
 * 이 앱을 켜는 방법. 자동 시작과 시작 메뉴 바로 가기가 같이 쓴다.
 * exe로 받은 앱은 켤 때마다 임시 폴더에 풀리므로 원래 exe 파일을 가리키고, 아이콘도 exe에 든 것을 쓴다.
 */
const LAUNCH = update.packaged
  ? (() => {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    return { path: exe, args: [], cwd: path.dirname(exe), icon: exe };
  })()
  : { path: process.execPath, args: [update.ROOT], cwd: update.ROOT, icon: path.join(update.ROOT, 'assets/icon.ico') };
const quoted = LAUNCH.args.map((a) => `"${a}"`); // Windows 바로 가기용. 바로 가기는 Electron이 따옴표를 붙여 주지 않는다

/** PC를 켜면 트레이(Mac은 메뉴 막대)에서 조용히 시작한다. */
const startWithPc = createAutostart({ app, launch: LAUNCH, name: APP_ID });

/**
 * Windows는 시작 메뉴에 바로 가기가 있는 앱의 알림만 보여 준다. 설치 프로그램 없이 쓰는 앱이라 직접 만든다.
 * 덤으로 시작 메뉴에서 SeopAI를 찾아 켤 수 있다.
 */
function signIn() {
  // 예전 이름으로 등록한 자동 시작이 남아 있으면 두 번 켜진다. 이름을 바꾸기 전에 지운다.
  if (settings.get().openAtLogin) app.setLoginItemSettings({ openAtLogin: false, path: LAUNCH.path, args: [...LAUNCH.args, '--hidden'] });
  app.setAppUserModelId(APP_ID);
  app.setToastActivatorCLSID(TOAST_ID);
  const file = path.join(app.getPath('appData'), 'Microsoft/Windows/Start Menu/Programs/SeopAI.lnk');
  const link = {
    target: LAUNCH.path, args: quoted.join(' '), cwd: LAUNCH.cwd, description: 'SeopAI',
    icon: LAUNCH.icon, iconIndex: 0, appUserModelId: APP_ID, toastActivatorClsid: TOAST_ID,
  };
  let now = {};
  try { now = shell.readShortcutLink(file); } catch { /* 아직 없음 */ }
  if (['target', 'args', 'icon', 'appUserModelId'].some((k) => now[k] !== link[k])) shell.writeShortcutLink(file, 'create', link);
}

// ------------------------------------------------------------------ 알림

const showing = new Set(); // 참조를 놓으면 알림을 눌러도 반응하지 않는다
/** PC 알림을 띄운다. Windows에서는 닫을 때까지 남아 있는다. @returns 'shown' | 'balloon' | 'off' */
function notify({ title, body, open }) {
  // 알림을 못 띄우면 트레이 풍선으로라도 알린다
  const balloon = () => {
    if (process.platform !== 'win32') return 'off';
    tray.displayBalloon({ title, content: body, iconType: 'custom', icon: nativeImage.createFromPath(ICON) });
    return 'balloon';
  };
  if (!Notification.isSupported()) return Promise.resolve(balloon());
  return new Promise((done) => {
    const note = new Notification({ title, body, icon: ICON, timeoutType: 'never' });
    showing.add(note);
    note.on('click', () => {
      show();
      if (open?.page) win.webContents.send('open-page', open.page);
      else if (open) win.webContents.send('open-inbox', open === 'inbox' ? '' : open);
    });
    note.on('close', () => showing.delete(note));
    note.on('show', () => done('shown'));
    note.on('failed', () => { showing.delete(note); done(balloon()); });
    note.show();
    setTimeout(() => done('off'), 3000);
  });
}
/** 자료를 여는 데 문제가 있었으면 알린다. */
function tellOpened({ restored, moved }) {
  if (restored) {
    notify({
      title: '자료 파일이 깨져 있었어요',
      body: `${restored === 'backup' ? '하루에 한 번 떠 두는 사본으로 열었어요. 그 뒤에 적은 것은 빠져 있을 수 있어요.' : '사본도 없어서 새로 시작했어요.'} 깨진 파일은 지우지 않았어요.`,
    });
  }
  if (moved?.problems.length) notify({ title: '옮기지 못한 자료가 있어요', body: `${moved.problems.join(', ')}. 원래 파일은 그대로 있어요.` });
}
const fetched = () => (settings.get().practice ? { rooms: [], leaves: [] } : mine.rest(outside.get(settings.get().daouUrl), slips.list()));
const dueNow = () => due({ todos: todos.list(), slips: slips.list(), rooms: fetched().rooms, lead: settings.get().remind, now: Date.now(), told: told.list() });
async function remindSoon() {
  let list = dueNow();
  if (!list.length) return;
  // 방금 취소하거나 옮긴 회의를 알리지 않게 한 번 더 맞춰 본다. 못 맞춰도 알림은 간다.
  if (list.some((i) => i.room) && !daou.login && Date.now() - daou.tried > 60 * 1000) {
    await Promise.race([followDaou(), new Promise((done) => { setTimeout(done, 8000); })]);
    list = dueNow();
    if (!list.length) return;
  }
  told.add(list); // 먼저 적어서 두 번 가지 않게 한다
  list.forEach(notify);
}

// -------------------------------------------------- 다우오피스 따라가기

const daou = { tried: 0, at: 0, login: false, problem: '' }; // login은 다시 로그인해야 하는지
let following = null;
/** 켰을 때 로그인이 풀려 있으면 로그인 창을 띄운다. 설정에서 직접 로그아웃했으면(signedOut) 띄우지 않는다. */
const loginPrompt = createLoginPrompt({ visible: () => win.isVisible(), open: () => openLogin() });
const NOBODY = { url: '', people: 0, from: '', to: '', list: [], problem: '' };
let away = NOBODY; // 다른 사람의 휴가. 남의 일정이라 저장하지 않고 켜져 있는 동안만 기억한다
const awayNow = () => (settings.get().practice || away.url !== settings.get().daouUrl ? NOBODY : away);
/**
 * 다우오피스에서 직접 잡거나 바꾼 예약과 휴가를 달력에 맞추고, 휴가가 승인되거나 반려됐으면 알린다.
 * 오류를 던지지 않는다. 안 되면 가진 것을 그대로 두고 다음에 다시 한다.
 */
function followDaou() {
  const cfg = settings.get();
  if (cfg.practice || !cfg.daouUrl) return Promise.resolve();
  following ??= follow(cfg).finally(() => { following = null; });
  return following;
}
async function follow(cfg) {
  const url = cfg.daouUrl;
  const shown = () => JSON.stringify([slips.list(), outside.get(url), away]);
  const before = shown();
  const news = [];
  let read = false;
  Object.assign(daou, { tried: Date.now(), login: false, problem: '' });
  for (const part of [mine.rooms, mine.leaves]) {
    try {
      const out = await part({ slips: slips.list(), before: outside.get(url), work: cfg, today: when.today(), now: Date.now(), read: live.reader(url) });
      const now = settings.get();
      if (now.practice || now.daouUrl !== url) return; // 읽는 사이에 설정을 바꿨다
      out.patches.forEach(([id, patch]) => slips.patch(id, patch));
      outside.save(url, out.kept);
      news.push(...out.news);
      read = true;
    } catch (err) {
      daou.problem = err.message;
      daou.login = Boolean(err.needLogin);
      if (daou.login) break;
    }
  }
  if (read && store.state.get('signedOut')) store.state.set('signedOut', '');
  if (!daou.login) {
    // 이것만 안 되는 것은 권한 문제일 수 있어서 내 일정을 맞춘 것과 따로 알린다
    const next = await readAway({ today: when.today(), read: live.reader(url) })
      .catch(() => ({ ...(away.url === url ? away : NOBODY), problem: '다른 사람의 휴가를 읽지 못했어요. 다우오피스에서 휴가현황이 열리는지 확인해 주세요.' }));
    const now = settings.get();
    if (now.practice || now.daouUrl !== url) return;
    away = { problem: '', ...next, url };
  }
  if (!daou.problem) daou.at = Date.now();
  for (const { state, fields, note } of news) {
    notify({
      title: state === 'approved' ? '휴가가 승인됐어요' : '휴가가 반려됐어요',
      body: [`${spanText(fields)} ${fields.type}`, state === 'returned' && (note ? `의견: ${note}` : '이유는 다우오피스에서 확인해 주세요.')].filter(Boolean).join('\n'),
    });
  }
  if (!win.isDestroyed()) win.webContents.send('followed', { ...daouState(), changed: shown() !== before });
  if (!quitting) loginPrompt.checked({ need: daou.login && !store.state.get('signedOut'), read });
}
/** 사내 AI 생성 서버 화면 */
const gen = createGen({ BrowserWindow, session, shell });

const daouState = () => ({ slips: slips.list(), outside: fetched(), away: awayNow(), daou });

let found = null; // 아직 바꾸지 않은 새 버전
let lookedAt = 0;
/** 지금 다시 시작해도 잃을 것이 없는지 */
const nothingToLose = async () => !slips.busy() && !following && !live.isBusy() && watch.idle() && !meetings.busy() && BrowserWindow.getAllWindows().length === 1
  && win.webContents.executeJavaScript('isIdle()').catch(() => false);

/** 새 버전을 찾아본다. 켜자마자거나 창을 숨겨 둔 동안에는 알아서 바꾸고, 쓰는 중이면 버튼만 보여 준다. */
async function lookForUpdate({ starting = false } = {}) {
  lookedAt = Date.now();
  try { found = await update.check(); } catch { return; } // 인터넷이 끊겼거나 깃이 없으면 다음에 다시 본다
  if (!found) return;
  if (!found.install && (starting || !win.isVisible()) && await nothingToLose()) {
    try { await switchOver(); return; } catch { /* 버튼을 누르면 이유를 보여 준다 */ }
  }
  win.webContents.send('update-ready', found);
}
/** 새 버전으로 바꾸고 다시 시작한다. 숨어 있었으면 숨은 채로 켜진다. */
async function switchOver() {
  if (found?.install) throw new Error('이번 버전은 설치할 게 더 있어요. 종료한 뒤 터미널에서 git pull, npm install, npm start를 해 주세요.');
  if (live.isBusy()) throw new Error('다우오피스 신청을 처리하고 있어요. 끝나면 다시 눌러 주세요.');
  const before = await update.apply();
  app.relaunch({ args: [update.ROOT, `--updated=${before}`, ...(win.isVisible() ? [] : ['--hidden'])] });
  app.quit();
}

// ---------------------------------------------------------------- Microsoft 365 (Teams, 메일)

// 다우오피스 로그인처럼 이 PC 계정에 묶인 암호(Windows는 DPAPI, Mac은 키체인)로 잠근다
const lock = {
  can: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};
const msLogin = createLogin({
  file: paths.msLoginFile(),
  lock,
  open: (url) => shell.openExternal(url),
});
/** 회사 앱 등록 ID. 없으면 오류 */
function msCfg() {
  const { msTenant: tenant, msClient: client } = settings.get();
  if (!tenant || !client) throw Object.assign(new Error(missing(tenant ? 'msClient' : 'msTenant')), { login: true });
  return { tenant, client };
}
const graph = createGraph((opts) => msLogin.token(msCfg(), opts));
async function msState() {
  const { msTenant, msClient } = settings.get();
  const ready = Boolean(msTenant && msClient);
  return { ready, account: ready ? await msLogin.account({ tenant: msTenant, client: msClient }) : null, waiting: msLogin.waiting() };
}
/** 로그인한 나. 예전 로그인이라 모르면 한 번 물어서 기억한다. */
async function msMe() {
  const cfg = msCfg();
  const known = await msLogin.account(cfg);
  if (known?.id) return known;
  const me = await graph.me();
  await msLogin.remember(cfg, me);
  return me;
}
async function msSignIn() {
  const cfg = msCfg();
  await msLogin.signIn(cfg);
  const me = await graph.me();
  await msLogin.remember(cfg, me);
  if (msSeen.get().who !== me.id) { // 다른 사람으로 바꿔 들어왔으면 처음부터 읽는다
    msSeen.forget();
    inbox.forget();
  }
  show();
  await syncWatch();
  return me;
}

let people = { at: 0, list: [] };
/** 보낼 수 있는 사람: 나와 1:1 채팅이 있는 사람. 최근에 얘기한 사람부터. */
async function msPeople(fresh = false) {
  if (!fresh && Date.now() - people.at < 10 * 60 * 1000) return people.list;
  const me = await msMe();
  const [list, recent] = await Promise.all([graph.people(me.id), graph.recent()]);
  const rank = new Map((recent || []).map((c, i) => [c.id, i]));
  list.sort((a, b) => (rank.get(a.chatId) ?? 1e9) - (rank.get(b.chatId) ?? 1e9) || a.name.localeCompare(b.name, 'ko'));
  people = { at: Date.now(), list };
  return list;
}

/** 새 Teams 1:1 채팅과 메일을 지켜보다가 모델로 정리해 받은함에 넣는다. */
const watch = createWatch({
  graph,
  me: msMe,
  seen: msSeen,
  inbox,
  analyze: async (src) => readIncoming(src.text, { base: src.date, ask: await asker('inbox'), who: src.who }),
  tell: (what) => {
    if (what.problem) return notify({ title: 'Microsoft 로그인이 풀렸어요', body: '설정 > Microsoft 365에서 다시 로그인해 주세요.', open: 'inbox' });
    if (what.many) return notify({ title: `받은 메시지 ${what.many}건을 정리했어요`, body: '받은함에서 확인해 주세요.', open: 'inbox' });
    const extras = [what.meeting && '회의 요청', what.reply && '답장 초안 있음', what.todos.length && `할 일 ${what.todos.length}개`].filter(Boolean);
    return notify({
      title: `${what.who} · ${what.kind === 'teams' ? 'Teams' : '메일'}`,
      body: [what.summary, extras.join(', ')].filter(Boolean).join('\n'),
      open: what.id,
    });
  },
  changed: (what) => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('inbox-changed', { what, watch: watch.state(), items: what === 'items' ? inbox.list() : null });
  },
  busy: () => {
    try { return powerMonitor.getSystemIdleState(120); } catch { return 'active'; }
  },
  newId: () => randomUUID(),
});
/** 설정과 로그인 상태에 맞춰 지켜보기를 켜거나 끈다. */
async function syncWatch() {
  const { ready, account } = await msState();
  if (ready && account && settings.get().msWatch) watch.start();
  else watch.stop();
}

/** 어느 Microsoft 계정에서 온 것인지 */
const msSource = () => { const account = msSeen.get().who; return account ? store.source('ms', { account }) : null; };
/** 받은함에서 연 신청서로 보냈으면 그 카드에 답장했다고 적는다. */
function replied(id) {
  if (!id || !inbox.get(id)) return;
  win.webContents.send('inbox-changed', { what: 'items', watch: watch.state(), items: inbox.patch(id, { replied: true }) });
}

/** Teams 1:1 채팅 보내기. 도장을 찍은 뒤에만 부른다. */
async function sendTeams(id, fields, job) {
  const text = String(fields.text || '').trim();
  if (!text) throw new Error('보낼 내용을 적어 주세요.');
  if (text.length > 4000) throw new Error('한 번에 4000자까지 보낼 수 있어요.');
  const who = (await msPeople()).find((p) => p.chatId === String(fields.chatId || ''));
  if (!who) throw new Error('받는 사람을 다시 골라 주세요.');
  return carryOut(id, job, { to: who.name, text, chatId: who.chatId }, msSource(), async () => {
    try { await graph.send(who.chatId, text); } catch (err) {
      if (!err.unsure) throw err;
      return { status: 'unsure', text: `보내다가 연결이 끊겨서 갔는지 모르겠어요. Teams에서 ${who.name}님과의 채팅을 확인해 주세요.` };
    }
    return { status: 'posted', text: `${who.name}님에게 Teams로 보냈어요.` };
  });
}

/** 메일을 보낼 수 있는 사람: Teams 1:1 상대, 메일을 보내온 사람, 전에 메일을 보낸 사람. 주소가 있는 사람만. */
async function msContacts() {
  const seen = new Map();
  const add = (name, email) => {
    const key = String(email || '').toLowerCase();
    if (key && !seen.has(key)) seen.set(key, { name: name || key, email: key });
  };
  for (const p of await msPeople().catch(() => [])) add(p.name, p.email);
  for (const i of inbox.all()) if (i.kind === 'mail') add(i.who, i.address);
  for (const s of slips.list()) if (s.type === 'mail' && !s.fields.reply) add(s.fields.to, s.fields.address);
  return [...seen.values()];
}

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
/** 메일 보내기와 답장. 도장을 찍은 뒤에만 부른다. 답장할 메일은 화면이 아니라 신청서를 열 때 기억해 둔 것을 쓴다. */
async function sendMail(id, fields, job) {
  const text = String(fields.text || '').trim();
  if (!text) throw new Error('보낼 내용을 적어 주세요.');
  if (text.length > 20000) throw new Error('너무 길어요. 2만 자까지 보낼 수 있어요.');
  let record;
  let send;
  if (job.target.reply) {
    const item = inbox.get(job.inbox);
    if (!item?.mailId) throw new Error('답장할 메일을 찾지 못했어요.');
    record = { to: item.who, address: item.address || '', subject: `RE: ${item.title}`, text, reply: true };
    send = () => graph.replyMail(item.mailId, text);
  } else {
    const raw = String(fields.to || '').trim();
    const address = (raw.match(/<([^>]+)>/)?.[1] || raw).trim().toLowerCase();
    if (!EMAIL.test(address)) throw new Error('받는 사람 메일 주소를 골라 주세요.');
    const subject = String(fields.subject || '').trim().slice(0, 200);
    if (!subject) throw new Error('메일 제목을 적어 주세요.');
    const known = (await msContacts()).find((c) => c.email === address);
    record = { to: known?.name || address, address, subject, text, reply: false };
    send = () => graph.sendMail({ to: address, subject, text });
  }
  return carryOut(id, job, record, msSource(), async () => {
    try { await send(); } catch (err) {
      if (!err.unsure) throw err;
      return { status: 'unsure', text: '보내다가 연결이 끊겨서 갔는지 모르겠어요. Outlook 보낸 편지함에서 확인해 주세요.' };
    }
    return { status: 'posted', text: `${record.to}님에게 메일을 ${record.reply ? '답장으로 ' : ''}보냈어요.` };
  });
}

// ---------------------------------------------------------------- 요청 처리

/** LLM 서버에서 쓸 모델 이름. 서버에는 보통 모델이 하나라 첫 번째 것을 쓴다. 주소를 안 적었거나 답하지 않으면 빈 글자. */
let missed = { url: '', at: 0 }; // 연결 안 되는 서버를 화면을 그릴 때마다 기다리지 않게 10초 동안은 다시 묻지 않는다
async function serverModel(url) {
  if (!url || (missed.url === url && Date.now() - missed.at < 10 * 1000)) return '';
  try {
    return (await ollama.connect(url, { server: true }).models())[0] || '';
  } catch {
    missed = { url, at: Date.now() };
    return '';
  }
}

/** 쓸 수 있는 모델 상태. server는 LLM 서버의 모델, 나머지는 이 PC의 모델. 고른 모델이 없으면 첫 번째 것을 쓴다. */
async function modelState() {
  const { llmUrl, model: saved } = settings.get();
  const [server, found] = await Promise.all([serverModel(llmUrl), ollama.models().catch(() => null)]);
  const list = found || [];
  return { running: Boolean(found), list, current: list.includes(saved) ? saved : list[0] || '', server };
}

/** 모델에 물은 양을 적어 둔다. 무엇을 물었는지는 적지 않는다. */
const counted = (task, place, model, ask) => async (job) => {
  const began = Date.now();
  let used = {};
  const note = (ok) => { try { store.runs.add({ task, place, model, read: used.read, wrote: used.wrote, ms: Date.now() - began, ok }); } catch { /* 못 적어도 답은 준다 */ } };
  try {
    const out = await ask({ ...job, model, onTiming: (t) => { used = t; job.onTiming?.(t); } });
    note(true);
    return out;
  } catch (err) {
    note(false);
    throw err;
  }
};
/** 앱 전체가 쓰는 모델. LLM 서버가 있으면 서버에 먼저 묻고, 답하지 않으면 이 PC 모델에 묻는다. @param task 무슨 일에 쓰는지 */
async function brain(task) {
  const { current, server } = await modelState();
  const far = ollama.connect(settings.get().llmUrl, { server: true });
  return ollama.serverFirst(
    server ? { model: server, ask: counted(task, 'server', server, far.askJson) } : null,
    current ? { model: current, ask: counted(task, 'pc', current, ollama.askJson) } : null,
  );
}

const asker = async (task) => (await brain(task))?.ask || null;

// ---------------------------------------------------------------- 서버 상태 (포테이너, 보기만)

const portainer = createPortainer({ file: paths.portainerFile(), lock });
const serverLook = async () => ({ servers: await portainer.look(settings.get().portainerUrl), at: Date.now() });

// ---------------------------------------------------------------- 깃 서버 (PR 머지와 리뷰는 도장을 찍었을 때만)

const gitea = createGitea({ file: paths.giteaFile(), lock });
const gitLook = async () => ({ repos: await gitea.look(settings.get().gitUrl), at: Date.now() });

// ---------------------------------------------------------------- 묻는 말에 스스로 찾아보고 답하기

const gitUrl = () => settings.get().gitUrl;
const boxUrl = () => settings.get().portainerUrl;
const git = {
  ready: () => gitea.ready(gitUrl()),
  names: () => gitea.names(gitUrl()),
  look: () => gitea.look(gitUrl(), 15), // 뒤에서 자주 보는 것이라 최근 것만 자세히
  commits: (o) => gitea.commits(gitUrl(), o),
  pulls: (id) => gitea.pulls(gitUrl(), id),
  pull: (id, number) => gitea.pull(gitUrl(), id, number),
  change: (id, what) => gitea.change(gitUrl(), id, what),
  file: (id, where) => gitea.file(gitUrl(), id, where),
};
const servers = {
  ready: () => portainer.ready(boxUrl()),
  look: () => portainer.look(boxUrl()),
  why: (server, id) => portainer.why(boxUrl(), server, id),
  usage: (server, id) => portainer.usage(boxUrl(), server, id),
  logs: (server, id, lines) => portainer.logs(boxUrl(), server, id, lines),
};
/** 앞으로의 예약과 휴가를 한 줄씩 */
function scheduleLines() {
  const { rooms, leaves } = fetched();
  const own = slips.list().filter((s) => ['booked', 'sent', 'approved', 'unsure', 'handed', 'done'].includes(s.status));
  const room = (f) => ({ date: f.date, line: `${f.date} ${f.start || '종일'}${f.end ? `~${f.end}` : ''} | 회의실 ${f.room || ''} | ${f.title || '제목 없음'}` });
  const leave = (f) => ({ date: f.endDate || f.date, line: `${f.date}${f.endDate && f.endDate !== f.date ? `~${f.endDate}` : ''} ${f.start ? `${f.start}~${f.end}` : ''} | 휴가 ${f.kind || ''} | ${{ approved: '승인됨', sent: '결재 중' }[f.status] || '확인 필요'}` });
  const all = [
    ...rooms.map(room), ...leaves.map(leave),
    ...own.filter((s) => s.type === 'room').map((s) => room(s.fields)), ...own.filter((s) => s.type === 'leave').map((s) => leave({ ...s.fields, status: s.status })),
  ];
  const from = when.addDays(when.today(), -14);
  return all.filter((x) => x.date >= from).sort((a, b) => a.line.localeCompare(b.line)).map((x) => x.line).slice(0, 100);
}
const PR_FIELDS = ['repo', 'number', 'title', 'who', 'from', 'into', 'files', 'add', 'del', 'mergeable', 'draft'];
/** PR 신청서. 어느 PR의 어느 커밋까지 봤는지는 앱이 기억하고, 화면이 보낸 값은 쓰지 않는다. */
const openPull = (p, action, note = '') => openSlip('pr', { ...Object.fromEntries(PR_FIELDS.map((k) => [k, p[k]])), action, note }, p.mergeable || action !== 'merge' ? [] : ['충돌이 있거나 아직 머지할 수 없는 PR이에요.'], '', { pull: { repo: p.repo, number: p.number, title: p.title, sha: p.sha } });
const PR_DONE = { merge: '머지했어요', approve: '승인했어요', comment: '댓글을 남겼어요', reject: '변경을 요청했어요' };
async function actPull(id, fields, job) {
  const { repo, number, title, sha } = job.target.pull;
  const action = String(fields.action || '');
  const note = String(fields.note || '').trim().slice(0, 4000);
  if (!Object.hasOwn(PR_DONE, action)) throw new Error('무엇을 할지 골라 주세요.');
  if (['comment', 'reject'].includes(action) && !note) throw new Error('남길 말을 적어 주세요.');
  const record = { repo, number, title, action, note: action === 'merge' ? '' : note };
  return carryOut(id, job, record, store.source('gitea', { url: gitUrl() }), async () => {
    try { await gitea.act(gitUrl(), { id: repo, number, action, note: record.note, sha }); } catch (err) {
      if (!err.unsure) throw err;
      return { status: 'unsure', text: err.message };
    }
    return { status: 'posted', text: `${repo} #${number} PR${action === 'merge' ? '을' : '에'} ${action === 'approve' ? '승인을 남겼어요' : PR_DONE[action]}.` };
  });
}

const desk = createDesk({
  git, servers, openPull,
  mine: { todos: () => todos.list(), inbox: () => inbox.all(), schedule: scheduleLines, meetings: () => meetings.list(), meeting: (id) => meetings.get(String(id || '')), chats: () => chats.pairs() },
});
/** 모델이 스스로 찾아보고 답한다. */
async function lookUp(text, model, more = {}) {
  // 앞선 대화. "그건 누가 고쳤어?"처럼 이어 묻는 말을 알아듣게 한다
  const here = chats.current();
  const past = here ? chats.pairs({ where: here, since: Date.now() - 30 * 60 * 1000, most: 3 }).reverse() : [];
  const out = await help(text, { ask: model, ...await desk(text), past, onStep: (label) => win.webContents.send('ask-step', label) });
  if (out.slip) return { kind: 'slip', slip: out.slip };
  return { kind: 'answer', text: out.answer, seen: out.seen, links: out.links, ...more };
}

const devWatch = createDevWatch({ git, servers, pulls: git.pulls, tell: ({ title, body, page }) => notify({ title, body, open: { page } }) });
const watchDev = () => (settings.get().devWatch ? devWatch.run().catch(() => {}) : devWatch.reset());

/** 전체 상태만 묻는 짧은 말. 모델에 묻지 않고 바로 카드로 보여 준다. */
const JUST_LOOK = /^(?:지금|현재)?\s*(?:전체\s*)?(서버|컨테이너|도커|포테이너|깃|저장소|레포)(?:들)?\s*(?:상태)?(?:는|은|가|를)?\s*(?:좀\s*)?(?:어때|괜찮아|보여\s?줘|봐\s?줘|확인(?:해\s?(?:줘|주세요))?|어떤지\s?봐줘)?[요?.!~\s]*$/;
/** 서버와 깃의 지금 상태 카드 */
async function statusCard(intent) {
  const [one, name, place] = intent === 'server' ? [servers, '서버', '서버 상태'] : [git, '깃', '깃'];
  if (!(await one.ready())) return { kind: 'text', text: `${name} 상태를 보려면 설정 > ${place}에서 먼저 연결해 주세요.`, openSettings: true };
  return intent === 'server' ? { kind: 'server', ...await serverLook() } : { kind: 'git', ...await gitLook() };
}

const UNSUPPORTED = {
  change: '말로 취소하거나 바꾸는 건 아직 못 해요. SeopAI로 잡은 회의실은 신청함에서 취소할 수 있고, 나머지는 다우오피스에서 바꿔 주세요.',
  ask: '조회는 아직 못 해요. 다우오피스에서 확인해 주세요.',
  mail: '메일을 보내려면 설정 > Microsoft 365에서 먼저 로그인해 주세요.',
  teams: 'Teams나 메일로 보내려면 설정 > Microsoft 365에서 먼저 로그인해 주세요.',
  control: '서버는 보기만 할 수 있어요. 켜고 끄는 건 포테이너에서 해 주세요.',
  gitControl: '커밋, 푸시, 브랜치 만들기는 쓰시던 도구에서 해 주세요. 저는 PR 머지와 리뷰를 할 수 있어요.',
  gitLocal: '아직 올리지 않은 것은 내 PC에만 있어서 깃 서버로는 알 수 없어요. 서버에 올라온 커밋과 PR은 물어보시면 보여 드려요.',
  other: '찾아보고 답하려면 모델이 켜져 있어야 해요. 지금은 회의실 예약, 휴가 신청, 할 일 추가, Teams 1:1 채팅 보내기, 서버와 깃 상태 보기를 할 수 있어요. 받은 메시지는 그대로 붙여넣으면 할 일을 뽑아요.',
};

/**
 * 입력칸의 글을 처리한다. 받은 메시지면 할 일만 뽑고, 그 안의 말은 실행하지 않는다.
 * @param sure 사용자가 "시킨 거예요"를 눌렀으면 true. 가리지 않고 시킨 말로 읽는다
 */
async function ask(text, sure) {
  const base = when.today();
  const model = await asker('chat');
  if (!sure && await kindOf(text, { ask: model }) === 'received') {
    return { kind: 'digest', ...await readMessage(withoutAsk(text), { base, ask: model }) };
  }
  const read = await readCommand(text.slice(0, 2000), { base, ask: model, work: settings.get() });
  if (read.intent === 'todo') {
    return { kind: 'todo', todo: read.todo, todos: todos.add([read.todo]) };
  }
  /** 모델이 찾아보고 답한다. 모델이 없거나 답하지 못하면 other가 대신한다. */
  const orElse = async (other, more) => {
    if (!model) return other();
    try { return await lookUp(text.slice(0, 2000), model, more); } catch (err) {
      const out = await other();
      return out.kind === 'text' ? { ...out, text: `찾아보다가 멈췄어요. ${err.message}` } : out;
    }
  };
  if (read.intent === 'inbox') {
    return inbox.list().length && /찾아|누가|뭐라|언제|어떤|무슨|요약|급한|중요/.test(text) ? orElse(() => ({ kind: 'inbox' })) : { kind: 'inbox' };
  }
  if (read.intent === 'git' && read.unsupported) return { kind: 'text', text: read.unsupported === 'local' ? UNSUPPORTED.gitLocal : UNSUPPORTED.gitControl, clear: true };
  if (read.intent === 'server' && read.unsupported) return { kind: 'text', text: UNSUPPORTED.control, openServer: Boolean(settings.get().portainerUrl) };
  if (read.intent === 'git' || read.intent === 'server') {
    const one = read.intent === 'git' ? git : servers;
    return JUST_LOOK.test(text) || !(await one.ready()) ? statusCard(read.intent) : orElse(() => statusCard(read.intent));
  }
  if (read.intent === 'teams' || read.intent === 'mailsend') {
    if (!(await msState()).account) return { kind: 'text', text: UNSUPPORTED.teams, openSettings: true };
    if (read.intent === 'mailsend') return { kind: 'slip', slip: openSlip('mail', { ...read.fields, reply: false }, read.notes) };
    return { kind: 'slip', slip: openSlip('teams', read.fields, read.notes) };
  }
  if (read.unsupported === 'connect') {
    const none = () => ({ kind: 'text', text: UNSUPPORTED[read.intent], openSettings: true });
    return inbox.list().length ? orElse(none) : none();
  }
  if (read.intent === 'other') return orElse(() => ({ kind: 'text', text: UNSUPPORTED.other }));
  if (read.unsupported === 'ask') return orElse(() => ({ kind: 'text', text: UNSUPPORTED.ask, openDaou: true }), { openDaou: true });
  if (read.unsupported) return { kind: 'text', text: UNSUPPORTED[read.unsupported], openDaou: true };

  return { kind: 'slip', slip: openSlip(read.intent, read.fields, read.notes) };
}

/** 신청서를 연다. 도장을 찍기 전에도 저장돼 있어서 앱을 껐다 켜도 남는다. @param from 받은함에서 연 것이면 그 카드 */
function openSlip(type, fields, notes = [], from = '', more = {}) {
  return cardOf(slips.any(slips.draft({ type, fields, inbox: from, target: { ...more, notes } })));
}
/** 화면에 줄 신청서. 연습인지는 지금 설정을 따른다. */
function cardOf(slip) {
  if (slip?.status !== 'draft') return slip;
  const { practice: fake, leaveSubmit } = settings.get();
  // 연습 모드는 다우오피스만 흉내 낸다. Teams는 언제나 실제로 보낸다.
  return { ...slip, practice: !['teams', 'mail', 'pr'].includes(slip.type) && fake, auto: leaveSubmit === 'auto' };
}
/** 신청서마다 화면에서 고칠 수 있는 칸. 어느 PR인지, 누구에게 하는 답장인지는 화면이 바꿀 수 없다. */
const EDITABLE = {
  room: ['date', 'start', 'end', 'people', 'title', 'visit', 'said', 'room'],
  leave: ['kind', 'span', 'date', 'endDate', 'start', 'end', 'reason'],
  teams: ['chatId', 'text'], mail: ['to', 'subject', 'text'], pr: ['action', 'note'],
};
/** 쓰는 중인 신청서를 저장한다. @returns 신청서. 이미 도장을 찍었거나 버렸으면 null */
function keepSlip(id, fields) {
  const job = slips.draftOf(id);
  if (!job) return null;
  const now = { ...fields, ...(job.type === 'room' && { room: fields.roomId }) };
  const keys = EDITABLE[job.type].filter((k) => ['string', 'number'].includes(typeof now[k]) && !(job.target.reply && k !== 'text'));
  job.fields = { ...job.fields, ...Object.fromEntries(keys.map((k) => [k, typeof now[k] === 'string' ? now[k].slice(0, 20000) : now[k]])) };
  slips.write(id, job.fields);
  return job;
}

/** 버튼으로 바로 여는 빈 신청서. 회의실은 다음 정각부터 한 시간으로 채워 둔다. */
function blankSlip(type) {
  const date = when.today();
  if (type === 'leave') return openSlip('leave', { kind: '연차', span: 'day', date: '', endDate: '', start: '', end: '', reason: '' });
  if (type !== 'room') throw new Error('없는 신청서예요.');
  const hour = new Date().getHours() + 1;
  return openSlip('room', hour < 23
    ? { date, start: when.toHhmm(hour * 60), end: when.toHhmm(hour * 60 + 60), people: '', title: '', visit: '' }
    : { date: when.addDays(date, 1), start: '10:00', end: '11:00', people: '', title: '', visit: '' });
}

function checkTime(f) {
  const out = {
    date: validDate(f.date), start: validTime(f.start), end: validTime(f.end),
    people: Math.min(Math.max(parseInt(f.people, 10) || 0, 0), 500),
  };
  if (!out.date) throw new Error('날짜를 적어 주세요.');
  if (!out.start || !out.end) throw new Error('시간을 적어 주세요.');
  if (out.end <= out.start) throw new Error('끝나는 시간이 시작보다 빨라요.');
  if (out.date < when.today()) throw new Error('이미 지난 날짜예요.');
  return out;
}
/** 인원, 구분, 목적은 다우오피스 예약 양식의 필수 항목이다. */
function checkRoom(f) {
  const out = {
    ...checkTime(f),
    visit: f.visit === '외부손님미팅' ? '외부손님미팅' : '내부미팅',
    title: String(f.title || '').replace(/\s+/g, ' ').trim().slice(0, 100),
    roomId: String(f.roomId || ''),
  };
  if (!out.roomId) throw new Error('회의실을 골라 주세요.');
  if (!out.people) throw new Error('참석 인원을 적어 주세요.');
  if (!out.title) throw new Error('목적을 적어 주세요.');
  return out;
}

/** 종류 이름은 다우오피스에서 온다. 실제로 있는 종류인지는 live.leave가 확인한다. */
function checkLeave(f, work) {
  const kind = String(f.kind || '').trim().slice(0, 40);
  let span = ['day', 'am', 'pm', 'time'].includes(f.span) ? f.span : 'day';
  const date = validDate(f.date);
  if (!kind) throw new Error('휴가 종류를 골라 주세요.');
  if (!date) throw new Error('날짜를 적어 주세요.');
  const reason = String(f.reason || '').trim().slice(0, 100);

  let start = '';
  let end = '';
  if (span !== 'day') {
    start = validTime(f.start);
    end = validTime(f.end);
    if (!start || !end) throw new Error('시간을 적어 주세요.');
    if (end <= start) throw new Error('끝나는 시간이 시작보다 빨라요.');
    if (!timeoff.minutes(start, end, work)) throw new Error('근무 시간 밖이에요. 출퇴근 시간은 설정에서 바꿀 수 있어요.');
    span = timeoff.spanOf(start, end, work);
    if (span === 'day') { start = ''; end = ''; } // 하루를 꽉 채웠으면 종일이다
  }
  const endDate = span === 'day' && f.span === 'day' ? validDate(f.endDate) || date : date;
  if (endDate < date) throw new Error('끝나는 날이 시작일보다 빨라요.');
  return { kind, span, date, endDate, start, end, type: timeoff.nameOf(kind, span, start, end, work), reason };
}
function spanText(f) {
  if (f.endDate > f.date) return `${when.formatDate(f.date)} ~ ${when.formatDate(f.endDate)}`;
  return f.start ? `${when.formatDate(f.date)} ${f.start}~${f.end}` : when.formatDate(f.date);
}

const APPROVAL_PAGE = '/gw/app/approval';

/** 로그인이 풀렸으면 로그인 창을 띄우고, 오류는 그대로 화면에 알린다. */
function askLogin(err) {
  if (err.needLogin) openLogin();
  throw err;
}
function openLogin() {
  loginPrompt.stop();
  live.login(settings.get().daouUrl, () => {
    win.webContents.send('daou-ready');
    win.show();
    followDaou();
  });
}

/** 글에서 말한 회의실을 모델이 고른다. 신청서에서 시간을 바꿀 때마다 다시 묻지 않게 같은 글의 답은 기억한다. */
let choice = { key: '', rooms: null };
async function chooseRooms(items, said) {
  if (!said) return [];
  const key = JSON.stringify([said, items.map((i) => i.name)]);
  if (choice.key !== key) choice = { key, rooms: asker('room').then((ask) => pickRooms(said, items, { ask })) };
  const mine = choice;
  const rooms = await mine.rooms;
  if (!rooms && choice === mine) choice = { key: '', rooms: null }; // 답을 못 받았으면 다음에 다시 묻는다
  return rooms;
}

async function roomsFor(fields) {
  const cfg = settings.get();
  const want = { ...checkTime(fields), said: String(fields.said || '').slice(0, 200) };
  if (cfg.practice) return practice.rooms(want, cfg, chooseRooms);
  try {
    return await live.rooms(cfg.daouUrl, want, { work: cfg, choose: chooseRooms });
  } catch (err) {
    if (err.needLogin) return { rooms: [], pick: '', login: true };
    throw err;
  }
}

/** 휴가 신청서를 쓰는 동안 종류, 결재선, 실제로 신청될 내용을 알려 준다. */
async function leaveFor(fields, fresh) {
  const cfg = settings.get();
  if (cfg.practice) return null;
  const ctx = { work: cfg, today: when.today(), fresh: Boolean(fresh) };
  let want = null;
  let problem = '';
  try {
    want = checkLeave(fields, cfg);
    if (want.date < ctx.today) problem = '이미 지난 날짜예요.';
  } catch (err) {
    problem = err.message; // 아직 다 적지 않았어도 결재선은 보여 준다
  }
  try {
    try {
      return { ...await live.leave(cfg.daouUrl, problem ? { kind: fields.kind } : want, ctx), problem };
    } catch (err) {
      if (err.needLogin || problem) throw err;
      return { ...await live.leave(cfg.daouUrl, { kind: fields.kind }, { ...ctx, fresh: false }), problem: err.message };
    }
  } catch (err) {
    if (err.needLogin) return { login: true };
    throw err;
  }
}

async function sendLeave(f, cfg) {
  const { type } = await live.leave(cfg.daouUrl, { kind: f.kind }, { work: cfg, today: when.today() }).catch(askLogin);
  if (!type) {
    // 병가처럼 휴가 신청 창에 없고 따로 양식이 있는 휴가
    clipboard.writeText([`${f.type} 신청`, spanText(f), f.reason].filter(Boolean).join('\n'));
    live.show(cfg.daouUrl, APPROVAL_PAGE);
    return { status: 'handed', text: `${f.kind}는 다우오피스에서 따로 양식을 써야 해요. 전자결재를 열고 내용을 복사해 뒀어요. 새 결재 진행에서 양식을 골라 주세요.` };
  }
  const done = await live.applyLeave(cfg.daouUrl, f, {
    work: cfg, today: when.today(), auto: cfg.leaveSubmit === 'auto',
    onClose: async () => { await followDaou(); win.webContents.send('slips-changed'); },
  }).catch(askLogin);
  const line = `${spanText(f)}, ${f.type}`;
  const text = {
    sent: `휴가를 올렸어요. 결재요청까지 끝난 것도 확인했어요.\n${line}`,
    unsure: `${done.why}. 다우오피스에서 확인해 주세요.\n${line}`,
    handed: done.why
      ? `${done.why}. 아직 결재가 올라가지 않았어요. 열린 창에서 확인하고 마무리해 주세요.\n${line}`
      : `결재 문서를 만들고 결재선도 넣었어요. 열린 창에서 결재요청만 눌러 주세요.\n${line}`,
  }[done.state];
  return { status: done.state, docId: done.docId, text };
}

/** SeopAI로 잡은 예약만 취소할 수 있다. */
async function cancelBooking(id) {
  const slip = slips.list().find((s) => s.id === id);
  if (slip?.status !== 'booked' || !slip.reservationId) throw new Error('취소할 수 있는 예약이 아니에요.');
  await live.cancel(settings.get().daouUrl, slip.reservationId).catch(askLogin);
  const url = settings.get().daouUrl;
  outside.save(url, { rooms: outside.get(url).rooms.filter((r) => r.id !== slip.reservationId) });
  return slips.patch(id, { status: 'cancelled' });
}

/**
 * 도장을 찍은 일을 실제로 한다. 하기 전에 먼저 적어서, 두 번 하거나 하는 중에 꺼진 것을 모르고 지나가지 않게 한다.
 * @param record 신청함에 남길 내용
 * @param from 어디에 하는 일인지(connections). 연습이면 null
 * @param run 실제로 하는 일. 오류를 던지면 확실히 안 된 것으로 보고, 쓰던 신청서로 돌려놓아 다시 찍을 수 있게 한다.
 *            됐으면 { status, text, fields, docId, reservationId, after }를 준다. fields는 기록에 더할 것이고,
 *            after는 적고 나서 할 뒷일이다. 뒷일이 안 됐다고 두 번 하게 되면 안 되므로 run 안에서 하지 않는다
 */
async function carryOut(id, job, record, from, run) {
  if (!slips.stamp(id, record, from)) throw new Error('이미 처리한 신청이에요.');
  let done;
  try { done = await run(); } catch (err) {
    slips.unstamp(id, job.fields);
    throw err;
  }
  const { text, fields, after, ...rest } = done;
  slips.patch(id, { ...rest, fields: { ...record, ...fields } });
  try {
    if (rest.status === 'posted') replied(job.inbox);
    after?.();
  } catch (err) { console.error('after stamp:', err.message); }
  return { text };
}

async function approve(id, fields) {
  const job = keepSlip(id, fields);
  if (!job) throw new Error('이미 처리한 신청이에요.');
  const cfg = settings.get();

  if (job.type === 'teams') return sendTeams(id, fields, job);
  if (job.type === 'mail') return sendMail(id, fields, job);
  if (job.type === 'pr') return actPull(id, fields, job);
  const from = cfg.practice ? null : store.source('daou', { url: cfg.daouUrl });
  if (job.type === 'room') {
    const f = checkRoom(fields);
    const line = `${when.formatDate(f.date)} ${f.start}~${f.end}`;
    return carryOut(id, job, f, from, async () => {
      if (cfg.practice) {
        const { room } = practice.book(f);
        return { status: 'practice', fields: { room }, text: `연습으로 ${room}를 ${line}에 잡았어요. 실제 예약은 아니에요.` };
      }
      const done = await live.book(cfg.daouUrl, f).catch(askLogin);
      const got = { status: done.unsure ? 'unsure' : 'booked', fields: { room: done.room }, reservationId: done.id || '' };
      if (done.unsure) {
        return { ...got, after: () => live.show(cfg.daouUrl, done.path), text: `예약을 눌렀지만 잡혔는지 확인하지 못했어요. 열린 다우오피스 창에서 확인해 주세요.\n${line}, ${done.room}` };
      }
      if (done.clash) {
        return { ...got, text: `예약은 들어갔는데 거의 동시에 다른 예약이 들어와서 겹쳤어요. (${done.clash})\n${line}, ${done.room}\n상대와 정하거나, 신청함에서 취소하고 다른 방을 잡으세요.` };
      }
      return { ...got, text: `예약했어요. 다우오피스 목록에서도 확인했어요.\n${line}, ${done.room}` };
    });
  }

  const f = checkLeave(fields, cfg);
  if (!cfg.practice && f.date < when.today()) throw new Error('이미 지난 날짜예요.');
  return carryOut(id, job, f, from, async () => {
    if (cfg.practice) return { status: 'practice', text: `연습으로 ${spanText(f)} ${f.type} 신청서를 썼어요. 실제로 올라가지 않았어요.` };
    const { docId = '', ...done } = await sendLeave({ ...f, lineKey: String(fields.lineKey || '') }, cfg);
    return { ...done, docId: docId || '' };
  });
}

// ------------------------------------------------------------------ 회의록

const engine = createEngine({ dir: paths.modelsDir(), get: (url, opts) => net.fetch(url, opts) });
const ear = createEar({ dir: paths.modelsDir(), fork: (file) => utilityProcess.fork(file, [], { serviceName: 'SeopAI 받아 적기' }) });
const tellMeet = (event) => {
  if (win && !win.isDestroyed()) win.webContents.send('meet', event);
  trayMenu();
};

/**
 * 트레이(Mac은 메뉴 막대) 메뉴. 받아 적는 중이면 SeopAI 창으로 가지 않고도 바로 멈출 수 있게 맨 위에 둔다.
 * 발표 화면을 띄워 둔 채로 남에게 보이면 안 되는 얘기가 나올 때 쓴다.
 */
let trayKey = null; // 메뉴가 바뀔 때만 다시 만든다
function trayMenu() {
  if (!tray) return;
  const cur = meetings.current()?.live;
  const key = cur ? `${cur.paused}:${cur.stopping}` : '';
  if (key === trayKey) return;
  trayKey = key;
  const meet = cur && !cur.stopping ? [
    { label: cur.paused ? '회의록 이어서 받아 적기' : '회의록 일시정지', click: () => meetings.pause(!cur.paused) },
    { type: 'separator' },
  ] : [];
  tray.setContextMenu(Menu.buildFromTemplate([
    ...meet,
    { label: '열기', click: show },
    { label: '종료', click: () => app.quit() },
  ]));
  tray.setToolTip(cur ? `SeopAI: 회의록 ${cur.paused ? '일시정지' : '받아 적는 중'}` : 'SeopAI');
}
const meetings = createMeetings({
  box: meets,
  hear: (model) => ear.open(model),
  summarize: async (lines, { before, all, base }) => {
    const model = await brain('meeting');
    const notes = await readMeeting(lines, { base, before, all, ask: model?.ask });
    return notes.engine === 'model' ? { ...notes, by: model.by() } : notes;
  },
  answer: async (question, lines) => askMeeting(question, lines, { ask: await asker('meeting-ask') }),
  send: tellMeet,
  newId: () => randomUUID(),
  today: () => when.today(),
});
let awake = null;
const meetState = () => ({
  models: engine.list(), names: engine.names(), chosen: settings.get().meetModel, installed: engine.installed(),
  current: meetings.current(), list: meetings.list(),
});
// 소리는 invoke가 아니라 send로 받는다. 0.1초마다 오기 때문에 답을 기다리지 않는다.
ipcMain.on('meet-audio', (event, chunk) => {
  if (event.senderFrame !== win?.webContents.mainFrame) return;
  if (!(chunk instanceof Float32Array) || chunk.length > 16000) return;
  try {
    meetings.feed(chunk);
  } catch (err) {
    tellMeet({ type: 'error', message: `받아 적다가 문제가 생겼어요. ${err.message}` });
  }
});

// 화면에서 부를 수 있는 일은 아래가 전부다.
const talk = () => chats.read().map((m) => ({ ...m, slip: cardOf(m.slip) }));
/** 화면에 줄 설정. problems는 .env에서 못 쓰는 값, missing은 없는 주소와 어디에 넣는지 */
function settingsNow() {
  const now = settings.get();
  return { ...now, problems: company().problems, missing: Object.fromEntries(Object.keys(ADDRESSES).filter((key) => !now[key]).map((key) => [key, missing(key)])) };
}
const api = {
  state: async () => ({
    today: when.today(), settings: settingsNow(), todos: todos.list(), model: await modelState(),
    ms: { ...await msState(), watch: watch.state() }, inbox: inbox.list(), ...daouState(),
    server: { ready: await portainer.ready(settings.get().portainerUrl) },
    git: { ready: await gitea.ready(settings.get().gitUrl) },
  }),
  ask: (text, sure) => ask(String(text).slice(0, 20000), sure === true),
  digest: async (text, received) => readMessage(withoutAsk(String(text).slice(0, 20000)), {
    base: validDate(received) || when.today(), ask: await asker('digest'),
  }),
  rooms: (fields) => roomsFor(fields || {}),
  leave: (fields, fresh) => leaveFor(fields || {}, fresh),
  /** 달력이나 신청함을 열면 다우오피스와 다시 맞춘다. 결과는 followed로 알린다. */
  follow: () => { if (Date.now() - daou.tried > 10 * 1000) followDaou(); },
  /** 신청서의 결재 문서를 연다. */
  openSlip: (id) => {
    const slip = slips.any(String(id));
    if (!slip?.docId) throw new Error('열 문서가 없어요.');
    live.show(settings.get().daouUrl, live.DOC(slip.docId));
  },
  login: () => { openLogin(); },
  cancelBooking: (id) => cancelBooking(String(id)),
  approve: (id, fields) => approve(String(id), fields || {}),
  blankSlip: (type) => blankSlip(type),
  cancel: (id) => slips.drop(String(id)),
  /** 쓰는 중인 신청서와 입력칸의 글을 저장해 둔다. */
  keepSlip: (id, fields) => { keepSlip(String(id), fields || {}); },
  keepInput: (text) => { store.state.set('input', String(text || '').slice(0, 20000)); },
  /** 비서와 나눈 대화 */
  chatLoad: () => ({ talk: talk(), input: store.state.get('input') || '' }),
  chatAdd: (said) => { chats.add(said || {}); },
  chatEdit: (id, patch) => { chats.edit(String(id), patch || {}); },
  chatNew: () => { chats.fresh(); },
  chatList: () => ({ list: chats.list(), current: chats.current() }),
  chatOpen: (id) => { chats.open(String(id)); return talk(); },
  chatRemove: (id) => { chats.remove(String(id)); return { list: chats.list(), current: chats.current() }; },
  addTodos: (items) => todos.add(Array.isArray(items) ? items : []),
  setDone: (id, done) => todos.setDone(id, done),
  /** 달력에서 날짜를 고르고 적으면 글에 날짜가 없을 때 그 날로 넣는다. */
  writeTodo: (text, date) => {
    if (!String(text || '').trim()) throw new Error('할 일을 적어 주세요.');
    const todo = readTodo(text, when.today());
    const written = when.findDates(String(text), when.today()).length > 0;
    return todos.add([written ? todo : { ...todo, date: validDate(date) || todo.date }]);
  },
  editTodo: (id, patch) => todos.edit(String(id), patch || {}),
  removeTodos: (ids) => todos.remove(Array.isArray(ids) ? ids : []),
  restoreTodos: (items) => todos.restore(Array.isArray(items) ? items : []),
  setSlipDone: (id, done) => slips.setDone(String(id), done),
  removeSlip: (id) => slips.remove(String(id)),
  setLook: (look) => {
    if (!MAC && TITLE_BAR[look]) win.setTitleBarOverlay?.(TITLE_BAR[look]); // Mac 신호등 버튼은 색을 바꾸지 않는다
  },
  saveSettings: (patch) => {
    const was = settings.get();
    const next = settings.save(patch || {});
    missed = { url: '', at: 0 }; // 저장하면 LLM 서버를 바로 다시 확인한다
    if (next.openAtLogin !== was.openAtLogin) startWithPc(next.openAtLogin);
    if (next.practice !== was.practice || next.daouUrl !== was.daouUrl) followDaou();
    if (next.msTenant !== was.msTenant || next.msClient !== was.msClient) people = { at: 0, list: [] };
    if (next.msTenant !== was.msTenant || next.msClient !== was.msClient || next.msWatch !== was.msWatch) syncWatch();
    return settingsNow();
  },
  testReminder: () => notify({ title: '10분 뒤: 알림 시험', body: '이렇게 알려 드려요. 누르면 SeopAI가 열려요.' }),
  /** 지금 버전. 방금 새 버전으로 바꿔서 켜졌으면 바뀐 점도 준다. */
  version: async () => ({ ...await update.current(), news: await update.since(arg('updated') || ''), hidden: !win.isVisible() }),
  checkUpdate: async () => {
    lookedAt = Date.now();
    try { found = await update.check(); } catch { throw new Error('새 버전을 확인하지 못했어요. 인터넷과 깃 설정을 확인하세요.'); }
    return found;
  },
  updateNow: (sure) => (async () => {
    if (!sure && !(await nothingToLose())) return 'ask';
    await switchOver();
    return 'going';
  })(),
  openDaou: () => { live.show(settings.get().daouUrl); },
  /** 관심 캘린더에 사람을 추가하는 다우오피스 화면 */
  openAway: () => { live.show(settings.get().daouUrl, live.AWAY); },
  openGen: () => gen.open(settings.get().genUrl),
  browseGen: () => gen.browse(settings.get().genUrl),
  /** 포테이너 토큰을 확인하고 저장한다. 토큰은 화면으로 돌려주지 않는다. */
  serverConnect: async (token) => { devWatch.reset(); return portainer.connect(settings.get().portainerUrl, token); },
  serverForget: () => { portainer.forget(); },
  serverLook: () => serverLook(),
  serverUsage: (server, id) => portainer.usage(settings.get().portainerUrl, Number(server), String(id)),
  openServer: () => {
    const { portainerUrl } = settings.get();
    if (!portainerUrl) throw new Error(missing('portainerUrl'));
    shell.openExternal(portainerUrl);
  },
  gitConnect: async (token) => { devWatch.reset(); return gitea.connect(settings.get().gitUrl, token); },
  gitForget: () => { gitea.forget(); },
  gitLook: () => gitLook(),
  gitDetail: (id) => gitea.detail(settings.get().gitUrl, String(id)),
  /** 깃 화면에서 고른 PR의 신청서를 연다. */
  gitPull: async (id, number, action) => openPull(await git.pull(String(id), Number(number)), String(action || 'approve')),
  gitOpen: (id, pull) => { shell.openExternal(gitea.page(settings.get().gitUrl, id ? String(id) : '', Number(pull))); },
  msLogin: () => msSignIn(),
  msCancel: () => { msLogin.cancel(); },
  msLogout: async () => {
    msLogin.cancel();
    watch.stop();
    await msLogin.logout();
    people = { at: 0, list: [] };
  },
  msPeople: () => msPeople(),
  msContacts: () => msContacts(),
  /** 지금 바로 새 메시지를 확인한다. */
  msCheckNow: async () => {
    if (!(await msState()).account) throw Object.assign(new Error('Teams와 메일을 읽으려면 설정 > Microsoft 365에서 먼저 로그인해 주세요.'), { login: true });
    await watch.now();
    return watch.state();
  },
  /** 다 봤어요 / 다시 안 본 것으로 */
  inboxDone: (id, done) => inbox.patch(String(id), { status: done ? 'done' : 'new' }),
  /** 카드에서 찾은 할 일을 넣는다. 화면이 고른 것만. */
  inboxTodos: (id, picks) => {
    const item = inbox.get(String(id));
    if (!item) throw new Error('없는 메시지예요.');
    const chosen = (Array.isArray(picks) ? picks : []).map(Number).filter((n) => item.todos[n]).map((n) => item.todos[n]);
    const ids = todos.put(chosen.map((t) => ({ ...t, task: `${t.task} (${item.who})`.slice(0, 200) })));
    inbox.added(item.id, chosen.map((t, i) => [t.task, ids[i]]));
    return { todos: todos.list(), inbox: inbox.list() };
  },
  /** 카드에서 답장이나 회의실 신청서를 연다. 도장은 신청서에서 찍는다. */
  inboxSlip: (id, what) => {
    const item = inbox.get(String(id));
    if (!item) throw new Error('없는 메시지예요.');
    if (what === 'reply') {
      const notes = item.reply ? ['받은 메시지를 읽고 쓴 초안이에요. 보내기 전에 꼭 읽어 보세요.'] : [];
      if (item.kind === 'mail') {
        return openSlip('mail', { to: item.who, address: item.address || '', subject: `RE: ${item.title}`, text: item.reply, reply: true }, notes, item.id, { reply: true });
      }
      return openSlip('teams', { to: item.who, chatId: item.chatId, text: item.reply }, notes, item.id);
    }
    if (what === 'room') {
      const m = item.meeting || {};
      const notes = ['받은 메시지에서 찾은 날짜와 시간이에요. 맞는지 확인하세요.'];
      if (!m.date) notes.push('날짜를 못 찾았어요. 직접 적어 주세요.');
      if (!m.start) notes.push('시간을 못 찾았어요. 직접 적어 주세요.');
      return openSlip('room', { date: m.date || '', start: m.start || '', end: m.end || '', people: '', title: `${item.who}님 미팅`.slice(0, 60), visit: '내부미팅' }, notes, item.id);
    }
    throw new Error('없는 신청서예요.');
  },
  copyText: (text) => { clipboard.writeText(String(text).slice(0, 20000)); },
  meetState: () => meetState(),
  /** Mac은 마이크를 쓰기 전에 시스템에 허락을 받아야 한다. Windows는 늘 true. */
  meetMic: async () => {
    if (!MAC) return true;
    const now = systemPreferences.getMediaAccessStatus('microphone');
    if (now === 'granted') return true;
    if (now === 'not-determined') return systemPreferences.askForMediaAccess('microphone');
    return false;
  },
  /** 한국어 음성 모델을 받는다. 모델마다 처음 한 번. */
  meetModel: async (id) => {
    const model = String(id);
    await engine.download(model, (got, total) => tellMeet({ type: 'model', model, got, total }));
    return meetState();
  },
  meetStart: async (title, model) => {
    const chosen = model === 'light' ? 'light' : 'accurate';
    try { settings.save({ meetModel: chosen }); } catch { /* 다른 설정이 덜 채워져 있어도 회의는 시작한다. 다음에 기억만 못 한다 */ }
    const m = await meetings.start({ title, model: chosen });
    awake = powerSaveBlocker.start('prevent-app-suspension'); // 회의 중에 PC가 잠들지 않게
    return m;
  },
  meetPause: (on) => meetings.pause(on),
  meetStop: async () => {
    try {
      return await meetings.stop();
    } finally {
      if (awake !== null && powerSaveBlocker.isStarted(awake)) powerSaveBlocker.stop(awake);
      awake = null;
    }
  },
  meetRoll: () => meetings.roll(),
  meetAsk: (id, question) => {
    if (!String(question || '').trim()) throw new Error('물어볼 말을 적어 주세요.');
    return meetings.ask(id ? String(id) : '', String(question));
  },
  meetGet: (id) => meetings.get(String(id)),
  meetRemoveLine: (id, index, text) => meetings.removeLine(String(id), index, text),
  meetRedo: (id) => meetings.redo(String(id)),
  meetRename: (id, title) => meetings.rename(String(id), title),
  meetRemove: (id) => { meetings.remove(String(id)); return meetings.list(); },
  /** 회의록에서 고른 할 일을 넣는다. */
  meetTodos: (id, picks) => {
    const m = meetings.get(String(id));
    if (!m?.notes) throw new Error('정리된 할 일이 없어요.');
    const chosen = (Array.isArray(picks) ? picks : []).map(Number).filter((n) => m.notes.todos[n]).map((n) => m.notes.todos[n]);
    const ids = todos.put(chosen.map((t) => ({ ...t, task: (t.who ? `${t.task} (${t.who})` : t.task).slice(0, 200) })));
    const meeting = meetings.marked(m.id, chosen.map((t, i) => [t.task, ids[i]]));
    return { todos: todos.list(), meeting };
  },
  logoutDaou: async () => {
    await following;
    await live.logout(settings.get().daouUrl, paths.loginFile());
    outside.forget();
    loginPrompt.stop();
    store.state.set('signedOut', true);
    away = NOBODY;
    Object.assign(daou, { tried: Date.now(), at: 0, login: true });
  },
};
for (const [name, run] of Object.entries(api)) {
  ipcMain.handle(name, async (event, ...args) => {
    if (event.senderFrame !== win.webContents.mainFrame) return { error: '허용되지 않은 요청이에요.' };
    try {
      return { value: await run(...args) };
    } catch (err) {
      return { error: err.message };
    }
  });
}
