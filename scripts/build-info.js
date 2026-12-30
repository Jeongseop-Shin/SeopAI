'use strict';
// exe에 넣을 버전 정보와 회사 주소를 적는다. 받은 사람이 몇 번째 버전을 쓰는지 알 수 있게 커밋을 남기고,
// 주소를 직접 적지 않아도 되게 .env의 회사 주소를 같이 넣는다(company.js). 이 파일은 깃에 올라가지 않는다.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseEnv } = require('node:util');
const { pick, ADDRESSES, ENV_FILE } = require('../src/main/company');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const [hash, date] = git('log', '-1', '--format=%h %cs').split(' ');
const dirty = git('status', '--porcelain', '--', 'src', 'assets') !== '';
let vars = {};
try { vars = parseEnv(fs.readFileSync(ENV_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch { console.log('.env가 없어서 회사 주소 없이 만든다. 받은 사람이 설정에 직접 적어야 한다.'); }
const { values, problems } = pick(vars);
if (problems.length) throw new Error(problems.join('\n')); // 못 쓰는 주소를 넣은 채로 나눠 주지 않게 한다
const company = Object.fromEntries(Object.entries(values).map(([key, value]) => [ADDRESSES[key].env, value]));
const file = path.join(__dirname, '../src/main/build.json');
fs.writeFileSync(file, `${JSON.stringify({ hash: dirty ? `${hash}+` : hash, date, company }, null, 2)}\n`);
console.log(`build.json: ${hash}${dirty ? '+' : ''} ${date}, 회사 주소 ${Object.keys(company).length}개`);
