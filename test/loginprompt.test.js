'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoginPrompt } = require('../src/main/daou/loginprompt');

const LOST = { need: true, read: false };
const FINE = { need: false, read: true };
const OFFLINE = { need: false, read: false };

function start(visible = true) {
  const app = { visible, opened: 0 };
  app.prompt = createLoginPrompt({ visible: () => app.visible, open: () => { app.opened += 1; } });
  return app;
}

test('켰을 때 로그인이 풀려 있으면 로그인 창을 띄운다', () => {
  const app = start();
  app.prompt.checked(LOST);
  assert.equal(app.opened, 1);
});

test('로그인하지 않고 닫으면 다시 켤 때까지 또 띄우지 않는다', () => {
  const app = start();
  app.prompt.checked(LOST);
  app.prompt.checked(LOST);
  app.prompt.shown();
  assert.equal(app.opened, 1);
});

test('숨어서 켜졌으면 앱 창을 열 때 띄운다', () => {
  const app = start(false);
  app.prompt.checked(LOST);
  app.prompt.checked(LOST);
  assert.equal(app.opened, 0);
  app.visible = true;
  app.prompt.shown();
  assert.equal(app.opened, 1);
});

test('켤 때 로그인이 살아 있었으면 쓰는 중에 풀려도 갑자기 띄우지 않는다', () => {
  const app = start();
  app.prompt.checked(FINE);
  app.prompt.checked(LOST);
  app.prompt.shown();
  assert.equal(app.opened, 0);
});

test('켤 때 인터넷이 안 됐으면 이어진 뒤에 알아본다', () => {
  const app = start();
  app.prompt.checked(OFFLINE);
  app.prompt.shown();
  assert.equal(app.opened, 0);
  app.prompt.checked(LOST);
  assert.equal(app.opened, 1);
});

test('사람이 먼저 로그인 창을 열었거나 로그아웃했으면 띄우지 않는다', () => {
  const app = start(false);
  app.prompt.checked(LOST);
  app.prompt.stop();
  app.visible = true;
  app.prompt.shown();
  app.prompt.checked(LOST);
  assert.equal(app.opened, 0);
});

test('회의실은 읽었는데 휴가만 막혔으면 로그인은 살아 있는 것이다', () => {
  const app = start();
  app.prompt.checked({ need: true, read: true });
  assert.equal(app.opened, 0);
});
