'use strict';
/**
 * 앱을 껐다 켜도 다우오피스 로그인이 남게 한다.
 *
 * 다우오피스의 로그인 쿠키는 창을 닫으면 사라지는 종류라서 Electron이 저장해 주지 않는다.
 * 그 쿠키만 이 PC 계정에 묶인 암호(Windows는 DPAPI, Mac은 키체인)로 잠가 파일 하나에 둔다. 비밀번호는 보지도 저장하지도 않는다.
 * 로그인이 언제 만료되는지는 그대로 다우오피스가 정한다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { safeStorage } = require('electron');

const LAST = 7 * 24 * 60 * 60 * 1000; // 일주일 넘게 안 쓴 로그인은 버린다
const WAIT = 300;

/** 이 쿠키가 host로 가는 쿠키인지 */
function goesTo(host, cookie) {
  const domain = String(cookie.domain || '').replace(/^\./, '');
  return host === domain || (!cookie.hostOnly && host.endsWith(`.${domain}`));
}

async function read(file, host) {
  try {
    const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(file));
    const kept = JSON.parse(result);
    return kept.host === host && Date.now() - kept.at < LAST ? kept.cookies : [];
  } catch {
    return []; // 없거나 못 읽으면 다시 로그인하면 된다
  }
}
/** 잠그는 동안 더 새로운 변화가 생겼으면(stale) 그쪽에 맡기고 쓰지 않는다. */
async function write(file, host, cookies, stale) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return; // 잠글 수 없으면 저장하지 않는다
  const locked = await safeStorage.encryptStringAsync(JSON.stringify({ host, at: Date.now(), cookies }));
  if (stale()) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, locked, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
const forget = (file) => fs.rmSync(file, { force: true });

async function restore(ses, file, host) {
  for (const c of await read(file, host)) {
    const domain = c.domain.replace(/^\./, '');
    await ses.cookies.set({
      url: `http${c.secure ? 's' : ''}://${domain}${c.path || '/'}`,
      name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
      ...(c.hostOnly ? {} : { domain: c.domain }),
    }).catch(() => {});
  }
}

/** 로그인 쿠키가 바뀔 때마다 저장한다. host()는 지금 설정된 다우오피스 주소다. */
function watch(ses, file, host) {
  let timer = 0;
  let turn = 0;
  ses.cookies.on('changed', (_, cookie) => {
    if (!cookie.session || !host() || !goesTo(host(), cookie)) return;
    const my = ++turn;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const to = host();
      try {
        const list = (await ses.cookies.get({})).filter((c) => c.session && goesTo(to, c));
        if (list.length) await write(file, to, list, () => my !== turn);
        else forget(file);
      } catch { /* 저장을 못 하면 다음에 켤 때 다시 로그인하면 된다 */ }
    }, WAIT);
  });
}

/** 로그인이 풀린 때와 이유를 file에 한 줄씩 적는 함수를 준다. 커지면 뒤쪽 절반만 남긴다. */
const noteTo = (file, most = 50000) => (text) => {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toLocaleString('ko-KR')} ${text}\n`);
    if (fs.statSync(file).size > most) fs.writeFileSync(file, fs.readFileSync(file).subarray(-most / 2).toString().replace(/^.*\n/, ''));
  } catch { /* 기록은 못 해도 된다 */ }
};

module.exports = { restore, watch, forget, goesTo, noteTo };
