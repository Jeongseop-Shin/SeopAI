'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAutostart, LABEL } = require('../src/main/autostart');

const launch = { path: '/Applications/Electron.app/Contents/MacOS/Electron', args: ['/Users/hong/My Apps/R&D SeopAI'] };

test('Mac: LaunchAgent 파일을 두고 지운다. 빈칸과 &가 있는 경로도 그대로', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'seop-auto-'));
  const startWithPc = createAutostart({ app: null, launch, platform: 'darwin', home });
  const file = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  startWithPc(true);
  const xml = fs.readFileSync(file, 'utf8');
  assert.match(xml, /<string>\/Applications\/Electron\.app\/Contents\/MacOS\/Electron<\/string>/);
  assert.match(xml, /<string>\/Users\/hong\/My Apps\/R&amp;D SeopAI<\/string>/); // 따옴표 없이, XML로만 감싼다
  assert.match(xml, /<string>--hidden<\/string>/);
  assert.match(xml, /<key>RunAtLoad<\/key><true\/>/);
  fs.utimesSync(file, 1, 1);
  startWithPc(true);
  assert.equal(fs.statSync(file).mtimeMs, 1000); // 바뀐 게 없으면 다시 쓰지 않는다
  fs.writeFileSync(file, '예전 폴더를 가리키는 파일');
  startWithPc(true);
  assert.equal(fs.readFileSync(file, 'utf8'), xml);
  startWithPc(false);
  assert.equal(fs.existsSync(file), false);
  startWithPc(false); // 없어도 괜찮다
});

test('Windows: 시작 프로그램에 올린다. 경로는 따옴표로 감싼다', () => {
  const calls = [];
  const app = { setLoginItemSettings: (o) => calls.push(o) };
  const startWithPc = createAutostart({ app, launch: { path: 'C:\\Program Files\\nodejs\\electron.exe', args: ['C:\\Users\\홍길동\\SeopAI'] }, platform: 'win32' });
  startWithPc(true);
  startWithPc(false);
  assert.deepEqual(calls[0], { openAtLogin: true, name: 'SeopAI', path: 'C:\\Program Files\\nodejs\\electron.exe', args: ['"C:\\Users\\홍길동\\SeopAI"', '--hidden'] });
  assert.equal(calls[1].openAtLogin, false);
});
