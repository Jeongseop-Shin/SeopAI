'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createGen, inside } = require('../src/main/gen');

const BASE = 'http://gen.example:8080';

function fake({ fetch = async () => ({ ok: true, status: 200 }), platform = 'win32', load = async () => {} } = {}) {
  const out = { wins: [], browser: [], backs: 0, granted: [] };
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      Object.assign(this, { options, shown: 0, gone: false, url: '' });
      this.webContents = Object.assign(new EventEmitter(), {
        getURL: () => this.url,
        setWindowOpenHandler: (run) => { this.onOpen = run; },
        navigationHistory: { canGoBack: () => true, goBack: () => { out.backs += 1; } },
      });
      out.wins.push(this);
    }
    async loadURL(url) { this.url = url; await load(); }
    show() { this.shown += 1; }
    focus() {}
    isMinimized() { return false; }
    isDestroyed() { return this.gone; }
    destroy() { this.gone = true; this.emit('closed'); }
  }
  const ses = {
    fetch,
    setPermissionRequestHandler: (run) => run(null, 'media', (ok) => out.granted.push(ok)),
    setPermissionCheckHandler: (run) => out.granted.push(run()),
  };
  const gen = createGen({
    BrowserWindow, session: { fromPartition: () => ses }, shell: { openExternal: async (url) => { out.browser.push(url); } }, platform,
  });
  return { gen, out };
}

test('설정한 서버 안의 주소만 안쪽으로 본다', () => {
  assert.equal(inside(BASE, `${BASE}/guide`), true);
  assert.equal(inside(BASE, 'http://gen.example:9090/'), false);
  assert.equal(inside(BASE, 'http://gen.example:8080.evil.example/'), false);
  assert.equal(inside(BASE, '아무 글'), false);
});

test('AI 생성 창: 앱 기능과 권한을 주지 않고 하나만 연다', async () => {
  const { gen, out } = fake();
  await Promise.all([gen.open(BASE), gen.open(BASE)]);
  assert.equal(out.wins.length, 1);
  const [win] = out.wins;
  assert.equal(win.url, `${BASE}/`);
  assert.equal(win.shown, 1);
  const { preload, sandbox, contextIsolation, nodeIntegration } = win.options.webPreferences;
  assert.deepEqual({ preload, sandbox, contextIsolation, nodeIntegration }, { preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false });
  assert.deepEqual(out.granted, [false, false]);

  win.url = `${BASE}/guide`; // 사용 안내를 보고 있었으면 첫 화면으로
  await gen.open(BASE);
  assert.equal(out.wins.length, 1);
  assert.equal(win.url, `${BASE}/`);

  win.destroy();
  await gen.open(BASE);
  assert.equal(out.wins.length, 2);
  await gen.open('http://other.example'); // 주소를 바꾸면 새 창으로
  assert.equal(out.wins[1].gone, true);
  assert.equal(out.wins[2].url, 'http://other.example/');
});

test('AI 생성 창: 서버 밖 링크는 브라우저로만 연다', async () => {
  const { gen, out } = fake();
  await gen.open(BASE);
  const wc = out.wins[0].webContents;
  const go = (url) => { let stopped = false; wc.emit('will-navigate', { preventDefault: () => { stopped = true; } }, url); return stopped; };
  assert.equal(go(`${BASE}/models`), false);
  assert.equal(go('https://example.com/a'), true);
  assert.equal(go('file:///etc/passwd'), true);
  assert.deepEqual(out.wins[0].onOpen({ url: 'https://example.com/b' }), { action: 'deny' });
  assert.deepEqual(out.browser, ['https://example.com/a', 'https://example.com/b']);
});

test('AI 생성 창: 뒤로 가기 키는 OS마다 다르다', async () => {
  for (const [platform, right, wrong] of [
    ['win32', { alt: true, key: 'ArrowLeft' }, { meta: true, key: '[' }],
    ['darwin', { meta: true, key: '[' }, { alt: true, key: 'ArrowLeft' }],
  ]) {
    const { gen, out } = fake({ platform });
    await gen.open(BASE);
    const press = (key) => out.wins[0].webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', ...key });
    press(wrong);
    assert.equal(out.backs, 0);
    press(right);
    assert.equal(out.backs, 1);
  }
});

test('AI 생성: 연결이 안 되면 창을 남기지 않고 알려 준다', async () => {
  const off = fake({ fetch: async () => { throw new Error('timeout'); } });
  await assert.rejects(off.gen.open(BASE), /회사 네트워크/);
  assert.equal(off.out.wins.length, 0);
  await assert.rejects(fake({ fetch: async () => ({ ok: false, status: 502 }) }).gen.open(BASE), /502/);
  const cut = fake({ load: async () => { throw new Error('ERR'); } });
  await assert.rejects(cut.gen.open(BASE), /회사 네트워크/);
  assert.equal(cut.out.wins[0].gone, true);
  await assert.rejects(off.gen.open(''), /주소/);
  assert.throws(() => off.gen.browse(''), /주소/);
  await off.gen.browse(BASE);
  assert.deepEqual(off.out.browser, [`${BASE}/`]);
});
