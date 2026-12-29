'use strict';
/**
 * 포테이너에서 서버와 컨테이너 상태를 읽는다.
 *
 * 보기만 한다. 모든 요청이 아래 get 하나를 지나고, GET밖에 보내지 못한다.
 * 액세스 토큰은 만든 사람의 권한을 그대로 가지므로 이 PC 계정에 묶인 암호로 잠가 두고,
 * 연결할 때 적은 주소로만 보낸다. 화면과 모델에는 토큰을 주지 않는다.
 */
const fs = require('node:fs');
const path = require('node:path');

const DOCKER = [1, 2, 4]; // 포테이너의 환경 종류 중 도커인 것(직접 연결, 에이전트, 엣지 에이전트)
const TIMEOUT = 10000;
const NO_TOKEN = '포테이너가 토큰을 받아 주지 않아요. 토큰이 지워졌거나 잘못 복사됐을 수 있어요. 설정 > 서버 상태에서 다시 연결해 주세요.';
const OFFLINE = '포테이너에 연결하지 못했어요. 회사 네트워크에 연결되어 있는지, 설정의 주소가 맞는지 확인해 주세요.';

const UNIT = { second: '초', minute: '분', hour: '시간', day: '일', week: '주', month: '개월', year: '년' };
/** 도커가 영어로 주는 길이. "About an hour" -> "1시간" */
function spanText(text) {
  if (/less than a second/i.test(text)) return '1초';
  const m = String(text).match(/(\d+|an?)\s+(second|minute|hour|day|week|month|year)s?/i);
  return m ? `${/^an?$/i.test(m[1]) ? 1 : m[1]}${UNIT[m[2].toLowerCase()]}` : '';
}

/**
 * 도커가 준 상태를 셋으로 나눈다. ok: 잘 돌고 있음, bad: 살펴봐야 함, off: 꺼져 있음
 * 끝난 번호가 0(할 일을 마침), 130과 143(사람이 끔)이면 고장이 아니라 꺼 둔 것이다.
 */
function judge({ State: state, Status: status = '' }) {
  const long = spanText(status);
  const ago = long && `${long} 전에 `;
  if (state === 'running') {
    if (/\(unhealthy\)/i.test(status)) return { level: 'bad', text: `자체 점검에 실패하고 있어요${long && ` (켜진 지 ${long})`}` };
    if (/health: starting/i.test(status)) return { level: 'ok', text: '방금 켜져서 점검하고 있어요' };
    return { level: 'ok', text: long ? `켜진 지 ${long}` : '켜져 있어요' };
  }
  if (state === 'restarting') return { level: 'bad', text: '꺼졌다 켜지기를 되풀이하고 있어요' };
  if (state === 'paused') return { level: 'off', text: '일시 정지해 뒀어요' };
  if (state === 'created') return { level: 'off', text: '만들어 두고 켜지 않았어요' };
  if (state === 'exited') {
    const code = Number(status.match(/\((\d+)\)/)?.[1] ?? 0);
    if ([0, 130, 143].includes(code)) return { level: 'off', text: `${ago}꺼졌어요` };
    return { level: 'bad', text: code === 137 ? `${ago}강제로 꺼졌어요` : `${ago}오류로 꺼졌어요 (번호 ${code})` };
  }
  return { level: 'bad', text: state === 'dead' ? '망가진 채로 멈췄어요' : `상태를 알 수 없어요 (${state || '없음'})` };
}

/** 밖으로 연 포트. IPv4와 IPv6로 두 번 오는 것은 한 번만. 예: "8080 → 80" */
const portsOf = (list) => [...new Set((Array.isArray(list) ? list : []).filter((p) => p.PublicPort)
  .map((p) => (p.PublicPort === p.PrivatePort ? `${p.PublicPort}` : `${p.PublicPort} → ${p.PrivatePort}`)))].slice(0, 20);

/** 도커가 잰 값에서 CPU(서버 전체 중 %)와 메모리(바이트)를 뽑는다. */
function usageOf(raw) {
  const spent = (raw.cpu_stats?.cpu_usage?.total_usage ?? 0) - (raw.precpu_stats?.cpu_usage?.total_usage ?? 0);
  const passed = (raw.cpu_stats?.system_cpu_usage ?? 0) - (raw.precpu_stats?.system_cpu_usage ?? 0);
  const { usage = 0, limit = 0, stats = {} } = raw.memory_stats || {};
  const cache = stats.inactive_file ?? stats.total_inactive_file ?? 0; // 언제든 비울 수 있는 파일 캐시는 도커도 빼고 보여 준다
  return { cpu: passed > 0 ? Math.max(0, (spent / passed) * 100) : 0, memory: Math.max(0, usage - cache), limit };
}

const ORDER = { bad: 0, off: 1, ok: 2 };
function toItem(raw) {
  const labels = raw.Labels || {};
  return {
    id: String(raw.Id || '').slice(0, 12),
    name: String(raw.Names?.[0] || raw.Id || '').replace(/^\//, '').slice(0, 100),
    group: String(labels['com.docker.compose.project'] || '').slice(0, 60),
    image: String(raw.Image || '').replace(/@sha256:.*$/, '').slice(0, 100),
    ports: portsOf(raw.Ports),
    running: raw.State === 'running',
    ...judge(raw),
  };
}

/**
 * @param file 잠근 토큰을 둘 파일
 * @param lock { can(), encrypt(text), decrypt(buffer) }. Electron에서는 safeStorage
 */
function createPortainer({ file, lock }) {
  let kept = null; // { url, token }
  let loaded = false;

  async function load(url) {
    if (!loaded) {
      loaded = true;
      try { kept = JSON.parse(await lock.decrypt(fs.readFileSync(file))); } catch { kept = null; }
    }
    return url && kept?.url === url ? kept.token : ''; // 주소가 바뀌면 예전 토큰을 새 주소로 보내지 않는다
  }

  async function get(url, token, where) {
    let res;
    try {
      // 다른 주소로 넘기면 토큰도 따라가니 넘겨주기(redirect)는 받지 않는다
      res = await fetch(`${url}/api/${where}`, { method: 'GET', headers: { 'X-API-Key': token }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
    } catch {
      throw new Error(OFFLINE);
    }
    if (res.status === 401) throw Object.assign(new Error(NO_TOKEN), { login: true });
    if (!res.ok) throw new Error(`포테이너가 답하지 않았어요 (${res.status}).`);
    try { return await res.json(); } catch { throw new Error('포테이너 주소가 아닌 것 같아요. 설정 > 서버 상태의 주소를 확인해 주세요.'); }
  }

  /** 볼 수 있는 도커 서버들 */
  async function servers(url, token) {
    const list = await get(url, token, 'endpoints');
    if (!Array.isArray(list)) throw new Error('포테이너 주소가 아닌 것 같아요. 설정 > 서버 상태의 주소를 확인해 주세요.');
    return list.filter((e) => DOCKER.includes(e.Type)).map((e) => {
      const snap = e.Snapshots?.[0] || {}; // 포테이너가 5분쯤마다 적어 두는 값. 서버 사양만 쓴다
      return {
        id: Number(e.Id), name: String(e.Name || `서버 ${e.Id}`).slice(0, 60),
        host: { cpu: Number(snap.TotalCPU) || 0, memory: Number(snap.TotalMemory) || 0, docker: String(snap.DockerVersion || '').slice(0, 20) },
      };
    });
  }

  return {
    ready: async (url) => Boolean(await load(url)),

    /** 토큰이 맞는지 물어보고 맞을 때만 저장한다. @returns 볼 수 있는 서버 이름들 */
    async connect(url, token) {
      const key = String(token || '').trim();
      if (!url) throw new Error('포테이너 주소를 적어 주세요.');
      if (!/^[\x21-\x7e]{10,300}$/.test(key)) throw new Error('액세스 토큰을 그대로 붙여넣어 주세요.');
      const found = await servers(url, key);
      kept = { url, token: key };
      loaded = true;
      if (await lock.can()) { // 잠글 수 없으면 이번 실행 동안만 기억한다
        const data = await lock.encrypt(JSON.stringify(kept));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
      }
      return found.map((s) => s.name);
    },
    forget() {
      kept = null;
      loaded = true;
      fs.rmSync(file, { force: true });
    },

    /** 지금 상태. 한 서버가 답하지 않아도 나머지는 보여 준다. */
    async look(url) {
      const token = await load(url);
      if (!token) throw Object.assign(new Error('설정 > 서버 상태에서 포테이너를 먼저 연결해 주세요.'), { login: true });
      return Promise.all((await servers(url, token)).map(async (server) => {
        try {
          const list = await get(url, token, `endpoints/${server.id}/docker/containers/json?all=1`);
          const items = list.map(toItem).sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.name.localeCompare(b.name));
          return { ...server, items };
        } catch (err) {
          if (err.login) throw err;
          return { ...server, items: [], down: true };
        }
      }));
    },

    /** 컨테이너 하나의 CPU와 메모리. 도커가 1초쯤 재고 답한다. */
    async usage(url, server, id) {
      if (!Number.isInteger(server) || !/^[0-9a-f]{12,64}$/.test(id)) throw new Error('없는 컨테이너예요.');
      const token = await load(url);
      if (!token) throw Object.assign(new Error('설정 > 서버 상태에서 포테이너를 먼저 연결해 주세요.'), { login: true });
      return usageOf(await get(url, token, `endpoints/${server}/docker/containers/${id}/stats?stream=false`));
    },
  };
}

module.exports = { createPortainer, judge, spanText, usageOf };
