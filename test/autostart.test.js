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

/** Electron이 시작 프로그램에 적을 때 하는 따옴표 처리 (shell/common/command_line_util_win.cc의 AddQuoteForArg) */
function electronQuote(arg) {
  if (!/[ \\"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)("|$)/g, (_, slashes, q) => slashes + slashes + (q ? '\\"' : ''))}"`;
}
/** Windows가 명령줄을 인자로 나누는 규칙 (CommandLineToArgvW) */
function windowsArgs(line) {
  const out = [];
  let cur = null;
  let inside = false;
  for (let i = 0; i < line.length;) {
    let n = 0;
    while (line[i + n] === '\\') n += 1;
    if (line[i + n] === '"') {
      cur = (cur ?? '') + '\\'.repeat(Math.floor(n / 2));
      if (n % 2) cur += '"'; else inside = !inside;
      i += n + 1;
    } else if (n) {
      cur = (cur ?? '') + '\\'.repeat(n);
      i += n;
    } else if (line[i] === ' ' && !inside) {
      if (cur !== null) out.push(cur);
      cur = null;
      i += 1;
    } else {
      cur = (cur ?? '') + line[i];
      i += 1;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}
const atLogin = ({ path: exe, args }) => windowsArgs([exe, ...args].map(electronQuote).join(' '));

test('Windows: PC를 켤 때 앱 폴더가 그대로 넘어간다. 빈칸이 있어도 된다', () => {
  for (const folder of ['C:\\Users\\홍길동\\SeopAI', 'C:\\Users\\hong gil\\My Apps\\SeopAI', 'D:\\SeopAI']) {
    const calls = [];
    const exe = `${folder}\\node_modules\\electron\\dist\\electron.exe`;
    const startWithPc = createAutostart({ app: { setLoginItemSettings: (o) => calls.push(o) }, launch: { path: exe, args: [folder] }, platform: 'win32' });
    startWithPc(true);
    startWithPc(false);
    assert.equal(calls[0].openAtLogin, true);
    assert.equal(calls[0].name, 'SeopAI');
    assert.deepEqual(atLogin(calls[0]), [exe, folder, '--hidden']);
    assert.equal(calls[1].openAtLogin, false);
  }
});

test('Windows: 따옴표를 직접 붙이면 폴더를 못 찾는다 (예전 버그)', () => {
  const [, folder] = atLogin({ path: 'C:\\e.exe', args: ['"C:\\Users\\hong\\SeopAI"', '--hidden'] });
  assert.equal(folder, '"C:\\Users\\hong\\SeopAI"'); // 따옴표가 경로에 섞인다
});
