'use strict';
// 다우오피스에서 누른 순서를 코드로 녹화한다. 사용법은 README 참고.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../src/main/paths');

let saved = {};
try { saved = JSON.parse(fs.readFileSync(paths.settingsFile(), 'utf8')); } catch { /* 설정 전 */ }
const name = process.argv[2] || 'room-booking';
const url = process.argv[3] || saved.daouUrl;
if (!url || !/^[\w-]+$/.test(name)) {
  console.error('사용법: npm run record -- 이름 https://다우오피스주소');
  process.exit(1);
}

const out = path.join(__dirname, '..', 'recordings', `${name}.js`);
fs.mkdirSync(path.dirname(out), { recursive: true });
console.log(`녹화를 시작해요. 끝나면 브라우저를 닫으세요.\n저장 위치: ${out}`);
console.log('여기서 누른 예약은 실제로 잡혀요. 끝나고 취소하세요.');

spawn(process.execPath, [
  path.join(path.dirname(require.resolve('playwright-core/package.json')), 'cli.js'),
  'codegen', '--channel', process.env.SEOPAI_BROWSER || 'msedge', '--target', 'javascript',
  '--user-data-dir', paths.daouProfile(), '--output', out, url,
], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
