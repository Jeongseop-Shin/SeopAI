'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// electron 없이 로그인 갱신만 본다. 가짜 다우오피스는 인증이 만료되면 401을 주고, 갱신을 부탁하면 다시 통과시킨다
const BASE = 'https://abc.example.com';
const daou = { ok: true, canRenew: true, offline: false, renewed: 0, opened: 0 };
const reply = (status, data) => ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ data }) });
const ses = {
  setPermissionRequestHandler() {},
  async fetch(url) {
    if (url.endsWith('/auth/refresh/login')) {
      daou.renewed += 1;
      if (!daou.canRenew) return reply(401);
      daou.ok = true;
      return reply(200);
    }
    if (daou.offline) throw new Error('끊김');
    return daou.ok ? reply(200, []) : reply(401);
  },
};
class BrowserWindow {
  constructor() { daou.opened += 1; this.webContents = { setWindowOpenHandler() {}, getURL: () => `${BASE}/login` }; }
  async loadURL() {}
  isDestroyed() { return false; }
  destroy() {}
}
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? { BrowserWindow, session: { fromPartition: () => ses }, shell: {}, safeStorage: {} } : load(name, ...rest));
const live = require('../src/main/daou/live');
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
