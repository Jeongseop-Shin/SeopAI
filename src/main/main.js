'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, clipboard, nativeImage,
} = require('electron');

const paths = require('./paths');
const when = require('./when');
const ollama = require('./ollama');
const { settings, todos, validDate, validTime } = require('./store');
const { readCommand, readMessage, readTodo } = require('./interpret');
const practice = require('./daou/practice');
const live = require('./daou/live');

app.setPath('userData', paths.home());
app.commandLine.appendSwitch('lang', 'ko'); // 날짜와 시간 칸을 한국식으로 보여 준다
if (!app.requestSingleInstanceLock()) app.quit();

const HOTKEY = 'Control+Shift+Space';
const ICON = path.join(__dirname, '../../assets/icon.png');
let win = null;
let tray = null;
let quitting = false;

// ------------------------------------------------------------------ 창

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 720,
    minHeight: 520,
    title: 'SeopAI',
    icon: ICON,
    backgroundColor: '#f3f7f6',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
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
  win.show();
  win.focus();
  win.webContents.send('focus-input');
}
const toggle = () => (win.isVisible() && win.isFocused() ? win.hide() : show());

app.whenReady().then(() => {
  createWindow();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('SeopAI');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '열기', click: show },
    { label: '종료', click: () => app.quit() },
  ]));
  tray.on('click', toggle);
  globalShortcut.register(HOTKEY, toggle);
});
app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); live.close(); });

// ---------------------------------------------------------------- 요청 처리

/** 쓸 수 있는 로컬 모델 상태. 고른 모델이 없으면 첫 번째 것을 쓴다. */
async function modelState() {
  try {
    const list = await ollama.models();
    const saved = settings.get().model;
    return { running: true, list, current: list.includes(saved) ? saved : list[0] || '' };
  } catch {
    return { running: false, list: [], current: '' };
  }
}

async function asker() {
  const { current } = await modelState();
  return current ? (job) => ollama.askJson({ ...job, model: current }) : null;
}

/** 도장을 기다리는 신청. 여기 없는 신청은 승인할 수 없다. */
const pending = new Map();

const UNSUPPORTED = {
  change: '취소나 변경은 아직 못 해요. 다우오피스에서 직접 바꿔 주세요.',
  ask: '조회는 아직 못 해요. 다우오피스에서 확인해 주세요.',
  mail: '메일은 아직 연결 전이에요. IT팀 승인이 나면 붙일 수 있어요.',
  teams: 'Teams는 아직 연결 전이에요. IT팀 승인이 나면 붙일 수 있어요.',
  other: '아직 회의실 예약과 휴가 신청만 할 수 있어요. 받은 메시지는 "메시지 정리"로 바꿔서 붙여넣으세요.',
};

async function ask(text) {
  const base = when.today();
  const read = await readCommand(text, { base, ask: await asker() });
  if (read.unsupported === 'connect' || read.intent === 'other') {
    return { kind: 'text', text: UNSUPPORTED[read.intent] };
  }
  if (read.unsupported) return { kind: 'text', text: UNSUPPORTED[read.unsupported], openDaou: true };

  const id = randomUUID();
  const slip = { id, type: read.intent, fields: read.fields, notes: read.notes, practice: settings.get().practice };
  pending.set(id, { type: read.intent });
  return { kind: 'slip', slip };
}

function checkRoom(f) {
  const out = {
    date: validDate(f.date), start: validTime(f.start), end: validTime(f.end),
    people: Math.min(Math.max(parseInt(f.people, 10) || 0, 0), 500),
    title: String(f.title || '').trim().slice(0, 60),
    room: String(f.room || '').trim().slice(0, 40),
  };
  if (!out.date) throw new Error('날짜를 골라 주세요.');
  if (!out.start || !out.end) throw new Error('시간을 골라 주세요.');
  if (out.end <= out.start) throw new Error('끝나는 시간이 시작보다 빨라요.');
  if (out.date < when.today()) throw new Error('이미 지난 날짜예요.');
  return out;
}

function checkLeave(f) {
  const out = {
    date: validDate(f.date),
    type: ['연차', '오전 반차', '오후 반차', '병가'].includes(f.type) ? f.type : null,
    reason: String(f.reason || '').trim().slice(0, 100),
  };
  out.endDate = /반차/.test(out.type) ? out.date : validDate(f.endDate) || out.date;
  if (!out.type) throw new Error('휴가 종류를 골라 주세요.');
  if (!out.date) throw new Error('날짜를 골라 주세요.');
  if (out.endDate < out.date) throw new Error('끝나는 날이 시작일보다 빨라요.');
  return out;
}

const spanText = (f) => (f.endDate > f.date
  ? `${when.formatDate(f.date)} ~ ${when.formatDate(f.endDate)}` : when.formatDate(f.date));

async function approve(id, fields) {
  const job = pending.get(id);
  if (!job) throw new Error('이미 처리한 신청이에요.');
  const cfg = settings.get();

  if (job.type === 'room') {
    const f = checkRoom(fields);
    const line = `${when.formatDate(f.date)} ${f.start}~${f.end}`;
    if (cfg.practice) {
      practice.book(f);
      pending.delete(id);
      return { text: `연습으로 ${f.room}를 ${line}에 잡았어요. 실제 예약은 아니에요.` };
    }
    clipboard.writeText([f.title || '회의', line, f.people && `${f.people}명`, f.room].filter(Boolean).join('\n'));
    await live.open(cfg.daouUrl);
    pending.delete(id);
    return { text: '다우오피스를 열고 내용을 복사해 뒀어요. 예약은 아직 안 됐으니 그 화면에서 마무리해 주세요.' };
  }

  const f = checkLeave(fields);
  if (cfg.practice) {
    pending.delete(id);
    return { text: `연습으로 ${spanText(f)} ${f.type} 신청서를 썼어요. 실제로 올라가지 않았어요.` };
  }
  clipboard.writeText([`${f.type} 신청`, spanText(f), f.reason].filter(Boolean).join('\n'));
  await live.open(cfg.daouUrl);
  pending.delete(id);
  return { text: '다우오피스를 열고 내용을 복사해 뒀어요. 아직 상신 전이니 그 화면에서 직접 올려 주세요.' };
}

// 화면에서 부를 수 있는 일은 아래가 전부다.
const api = {
  state: async () => ({
    today: when.today(), settings: settings.get(), todos: todos.list(), model: await modelState(),
  }),
  ask: (text) => ask(String(text).slice(0, 2000)),
  digest: async (text, received) => readMessage(String(text).slice(0, 20000), {
    base: validDate(received) || when.today(), ask: await asker(),
  }),
  rooms: (fields) => practice.rooms(checkRoom(fields)),
  approve: (id, fields) => approve(String(id), fields || {}),
  cancel: (id) => pending.delete(String(id)),
  addTodos: (items) => todos.add(Array.isArray(items) ? items : []),
  setDone: (id, done) => todos.setDone(id, done),
  writeTodo: (text) => {
    if (!String(text || '').trim()) throw new Error('할 일을 적어 주세요.');
    return todos.add([readTodo(text, when.today())]);
  },
  editTodo: (id, patch) => todos.edit(String(id), patch || {}),
  removeTodos: (ids) => todos.remove(Array.isArray(ids) ? ids : []),
  restoreTodos: (items) => todos.restore(Array.isArray(items) ? items : []),
  saveSettings: (patch) => settings.save(patch || {}),
  openDaou: async () => { await live.open(settings.get().daouUrl); return true; },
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
