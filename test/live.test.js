'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// electron 없이 로그인 갱신만 본다. 가짜 다우오피스는 인증이 만료되면 401을 주고, 갱신을 부탁하면 다시 통과시킨다
const BASE = 'https://abc.example.com';
const daou = { ok: true, canRenew: true, offline: false, renewed: 0, opened: 0 };
const reply = (status, data, code) => ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ data, code }) });
const ses = {
  agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SeopAI/0.1.0 Chrome/156.0.0.0 Electron/45.7.0 Safari/537.36',
  getUserAgent() { return this.agent; },
  setUserAgent(name) { this.agent = name; },
  setPermissionRequestHandler() {},
  async fetch(url) {
    if (url.endsWith('/auth/refresh/login')) {
      daou.renewed += 1;
      if (!daou.canRenew) return reply(401, null, 'PORTAL-0022');
      daou.ok = true;
      return reply(200);
    }
    if (daou.offline) throw new Error('끊김');
    return daou.ok ? reply(200, []) : reply(401, null, 'ROUTE-0909');
  },
  cookies: { on() {} },
};
class BrowserWindow {
  constructor() { daou.opened += 1; this.webContents = { setWindowOpenHandler() {}, getURL: () => `${BASE}/login?errorType=x&nextUrl=%2Fsecret` }; }
  async loadURL() {}
  isDestroyed() { return false; }
  destroy() {}
}
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? { BrowserWindow, session: { fromPartition: () => ses }, shell: {}, safeStorage: {} } : load(name, ...rest));
const live = require('../src/main/daou/live');
const { noteTo } = require('../src/main/daou/keep');
Module._load = load;

const read = () => live.reader(BASE).follows();
test.beforeEach(() => Object.assign(daou, { ok: true, canRenew: true, offline: false, renewed: 0, opened: 0 }));

test('인증이 몇 번을 만료돼도 그때마다 갱신해서 로그인을 지킨다', async () => {
  for (let i = 1; i <= 4; i += 1) {
    daou.ok = false;
    await read();
    assert.equal(daou.renewed, i);
  }
  assert.equal(daou.opened, 0);
});

test('다우오피스에는 크롬이라고 밝힌다. 앱 이름이 들어가면 메신저로 여겨서 갱신해 주지 않는다', async () => {
  await read();
  assert.equal(ses.agent, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
  assert.equal(live.plainAgent(`${mac} SeopAI/1.2.3-beta Chrome/156.0.0.0 Electron/45.7.0 Safari/537.36`), `${mac} Chrome/156.0.0.0 Safari/537.36`);
});

test('한꺼번에 여러 개를 읽다가 만료되면 갱신은 한 번만 부탁한다', async () => {
  daou.ok = false;
  await Promise.all([read(), read(), read()]);
  assert.equal(daou.renewed, 1);
});

test('갱신하다가 인터넷이 끊겨도 다시 이어지면 갱신한다', async () => {
  const { fetch } = ses;
  daou.ok = false;
  ses.fetch = async (url) => { const out = await fetch(url); if (url.endsWith('/auth/refresh/login')) daou.offline = true; return out; };
  try { await assert.rejects(read(), (err) => !err.needLogin && /연결하지 못했어요/.test(err.message)); } finally { ses.fetch = fetch; }
  Object.assign(daou, { offline: false, ok: false });
  await read();
  assert.equal(daou.renewed, 2);
});

test('갱신이 안 되면 로그인하라고 하고, 로그인한 뒤에는 다시 갱신한다', async () => {
  Object.assign(daou, { ok: false, canRenew: false });
  await assert.rejects(read(), (err) => err.needLogin === true);
  assert.equal(daou.opened, 1);
  daou.canRenew = true;
  await read();
  daou.ok = false;
  await read();
  assert.equal(daou.renewed, 3);
});

test('로그인이 풀리면 다우오피스가 준 이유만 파일에 적는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seopai-login-'));
  const file = path.join(dir, 'daou-login.log');
  const lines = () => fs.readFileSync(file, 'utf8').trim().split('\n');
  try {
    await live.wake(() => '', '', file);
    Object.assign(daou, { ok: false, canRenew: false });
    await assert.rejects(read(), (err) => err.needLogin === true && err.code === 'ROUTE-0909');
    assert.equal(lines().length, 1);
    assert.match(lines()[0], /로그인 풀림: 읽기 ROUTE-0909, 갱신 401 PORTAL-0022, 화면 \/login x$/);
    daou.canRenew = true;
    await read();
    assert.equal(lines().length, 1);
    const note = noteTo(file, 400);
    for (let i = 0; i < 50; i += 1) note(`줄 ${i}`);
    assert.ok(fs.statSync(file).size <= 400);
    assert.match(lines().at(-1), /줄 49$/);
    assert.match(lines()[0], /줄 \d+$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
