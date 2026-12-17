'use strict';
// exe에 넣을 버전 정보를 적는다. 받은 사람이 몇 번째 버전을 쓰는지 알 수 있게 커밋을 남긴다.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const [hash, date] = git('log', '-1', '--format=%h %cs').split(' ');
const dirty = git('status', '--porcelain', '--', 'src', 'assets') !== '';
const file = path.join(__dirname, '../src/main/build.json');
fs.writeFileSync(file, `${JSON.stringify({ hash: dirty ? `${hash}+` : hash, date }, null, 2)}\n`);
console.log(`build.json: ${hash}${dirty ? '+' : ''} ${date}`);
