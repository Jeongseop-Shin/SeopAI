'use strict';
/**
 * 주소와 액세스 토큰으로 사내 도구(포테이너, 깃 서버)를 읽는다.
 *
 * 읽는 요청은 get과 bytes, 바꾸는 요청은 send 하나를 지난다. send는 사람이 도장을 찍은 일에만 쓴다.
 * 토큰은 만든 사람의 권한을 가지므로 이 PC 계정에 묶인 암호로 잠가 두고,
 * 연결할 때 쓴 주소로만 보낸다. 화면과 모델에는 토큰을 주지 않는다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { missing, ADDRESSES } = require('./company');

const TIMEOUT = 10000;
const fail = (message, more = {}) => Object.assign(new Error(message), more);

/**
 * @param file 잠근 토큰을 둘 파일
 * @param lock { can(), encrypt(text), decrypt(buffer) }. Electron에서는 safeStorage
 * @param name 화면에 쓰는 이름. 예: "포테이너"
 * @param place 설정에서 연결하는 곳. 예: "서버 상태"
 * @param address 주소의 설정 이름(company.js). 예: "portainerUrl"
 * @param headers 토큰을 어떤 머리글에 담는지
 */
function createReader({ file, lock, name, place, address, headers }) {
  let kept = null; // { url, token }
  let loaded = false;

  async function load(url) {
    if (!loaded) {
      loaded = true;
      try { kept = JSON.parse(await lock.decrypt(fs.readFileSync(file))); } catch { kept = null; }
    }
    return url && kept?.url === url ? kept.token : ''; // 주소가 바뀌면 예전 토큰을 새 주소로 보내지 않는다
  }
  const wrong = () => fail(`${name} 주소가 아닌 것 같아요. 회사 주소(.env의 ${ADDRESSES[address].env})를 확인해 주세요.`);

  async function request(url, token, where, { method = 'GET', body, more } = {}) {
    let res;
    try {
      // 다른 주소로 넘기면 토큰도 따라가니 넘겨주기(redirect)는 받지 않는다
      res = await fetch(`${url}/api/${where}`, { method, body, headers: { ...headers(token), ...more }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
    } catch (err) {
      const late = err.name === 'TimeoutError';
      throw fail(late ? `${name}가 제때 답하지 않았어요.` : `${name}에 연결하지 못했어요. 회사 네트워크에 연결되어 있는지 확인해 주세요.`, { offline: true, late });
    }
    if (res.status === 401) throw fail(`${name}가 토큰을 받아 주지 않아요. 토큰이 지워졌거나 잘못 복사됐을 수 있어요. 설정 > ${place}에서 다시 연결해 주세요.`, { login: true, status: 401 });
    if (!res.ok) throw fail(`${name}가 답하지 않았어요 (${res.status}).`, { status: res.status });
    return res;
  }

  return {
    wrong,
    ready: async (url) => Boolean(await load(url)),
    /** 저장해 둔 토큰. 연결한 적이 없으면 던진다. */
    async token(url) {
      const token = await load(url);
      if (!token) throw fail(`설정 > ${place}에서 ${name}를 먼저 연결해 주세요.`, { login: true });
      return token;
    },
    /** 붙여넣은 토큰을 다듬는다. */
    clean(url, token) {
      const key = String(token || '').trim();
      if (!url) throw fail(missing(address));
      if (!/^[\x21-\x7e]{10,300}$/.test(key)) throw fail('액세스 토큰을 그대로 붙여넣어 주세요.');
      return key;
    },
    async keep(url, token) {
      kept = { url, token };
      loaded = true;
      if (!(await lock.can())) return; // 잠글 수 없으면 이번 실행 동안만 기억한다
      const data = await lock.encrypt(JSON.stringify(kept));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    },
    forget() {
      kept = null;
      loaded = true;
      fs.rmSync(file, { force: true });
    },
    async get(url, token, where) {
      const res = await request(url, token, where);
      try { return await res.json(); } catch { throw wrong(); }
    },
    /** 글이나 로그를 통째로. 너무 크면 앞부분만 읽고 끊는다. */
    async bytes(url, token, where, most = 2 * 1024 * 1024) {
      const res = await request(url, token, where);
      const parts = [];
      let size = 0;
      for await (const part of res.body) {
        parts.push(Buffer.from(part));
        size += part.length;
        if (size >= most) break;
      }
      return Buffer.concat(parts).subarray(0, most);
    },
    /** 바꾸는 요청. 도장을 찍은 일에만 쓴다. */
    send: (url, token, where, body) => request(url, token, where, { method: 'POST', body: JSON.stringify(body), more: { 'content-type': 'application/json' } }),
  };
}

module.exports = { createReader };
