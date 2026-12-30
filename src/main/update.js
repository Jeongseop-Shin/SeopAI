'use strict';
/**
 * 깃에 올라온 새 버전을 받는다. 지금 쓰는 브랜치가 따라가는 원격 브랜치만 본다.
 * 이 PC에서 고친 파일이 있거나 이력이 갈라졌으면 건드리지 않고 오류로 알린다.
 */
const path = require('node:path');
const { execFile } = require('node:child_process');

const ROOT = path.join(__dirname, '../..');
// exe로 묶어서 나눠 준 앱은 깃 폴더가 없다. 빌드할 때 적어 둔 버전만 보여 주고 새 버전은 찾지 않는다.
// 레포에서 npm start로 켰을 때는 build.json이 남아 있어도 깃으로 새 버전을 받는다.
const BUILT = (() => {
  if (!require('electron').app?.isPackaged) return null;
  try { return require('./build.json'); } catch { return null; }
})();
// 뒤에서 조용히 도는 일이라 깃이 로그인 창을 띄우지 않게 한다
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

const git = (...args) => new Promise((done, fail) => {
  execFile('git', ['-C', ROOT, ...args], { env: ENV, timeout: 60000, windowsHide: true }, (err, out) => (err ? fail(err) : done(out.trim())));
});
const lines = (text) => text.split('\n').filter(Boolean);

/** 새 버전이 있으면 { notes: 바뀐 점, install: 설치가 더 필요한지 }, 없으면 null */
async function check() {
  if (BUILT) return null;
  await git('fetch', '--quiet');
  const notes = lines(await git('log', '--format=%s', 'HEAD..@{upstream}'));
  if (!notes.length) return null;
  const install = (await git('diff', '--name-only', 'HEAD', '@{upstream}', '--', 'package-lock.json')) !== '';
  return { notes, install };
}

/** 받아 둔 새 버전으로 파일을 바꾼다. @returns 바꾸기 전 버전 */
async function apply() {
  const before = await git('rev-parse', 'HEAD');
  try {
    await git('merge', '--ff-only', '--quiet', '@{upstream}');
  } catch {
    throw new Error('이 PC에서 고친 코드가 있어서 자동으로 못 바꿔요. 터미널에서 git pull을 해 보세요.');
  }
  return before;
}

/** before 뒤로 바뀐 점 */
const since = async (before) => (!BUILT && /^[0-9a-f]{40}$/.test(before) ? lines(await git('log', '--format=%s', `${before}..HEAD`)) : []);
const current = async () => {
  if (BUILT) return { hash: BUILT.hash, date: BUILT.date, packaged: true };
  const [hash, date] = (await git('log', '-1', '--format=%h %cs')).split(' ');
  return { hash, date };
};

module.exports = { ROOT, packaged: !!BUILT, check, apply, since, current };
