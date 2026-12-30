'use strict';
/**
 * 포테이너에서 서버와 컨테이너 상태를 읽는다.
 *
 * 보기만 한다. 토큰을 다루고 요청을 보내는 일은 reader.js가 한다.
 */
const { createReader } = require('./reader');
const { mask } = require('./mask');

const DOCKER = [1, 2, 4]; // 포테이너의 환경 종류 중 도커인 것(직접 연결, 에이전트, 엣지 에이전트)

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

/** 도커 로그는 줄마다 8바이트 머리(어느 출력인지, 길이)가 붙어 온다. 터미널을 붙인 컨테이너는 머리 없이 온다. */
function logText(raw) {
  const parts = [];
  let at = 0;
  while (at + 8 <= raw.length && raw[at] <= 2 && !raw[at + 1] && !raw[at + 2] && !raw[at + 3]) {
    const size = raw.readUInt32BE(at + 4);
    parts.push(raw.subarray(at + 8, at + 8 + size));
    at += 8 + size;
  }
  const text = (parts.length ? Buffer.concat(parts) : raw).toString('utf8');
  return mask(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, ''));
}

/** 컨테이너가 왜 멈췄는지 볼 값만 고른다. 환경 변수에는 비밀번호가 많아서 꺼내지 않는다. */
function whyOf(raw) {
  const st = raw.State || {};
  const time = (v) => (v && !String(v).startsWith('0001') ? String(v).slice(0, 19) : '');
  return {
    state: String(st.Status || ''), exitCode: Number(st.ExitCode) || 0, outOfMemory: Boolean(st.OOMKilled), error: mask(st.Error).slice(0, 300),
    started: time(st.StartedAt), finished: time(st.FinishedAt), restarts: Number(raw.RestartCount) || 0,
    policy: String(raw.HostConfig?.RestartPolicy?.Name || ''), health: mask(st.Health?.Log?.at(-1)?.Output).trim().slice(0, 400),
  };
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

function createPortainer({ file, lock }) {
  const reader = createReader({ file, lock, name: '포테이너', place: '서버 상태', address: 'portainerUrl', headers: (token) => ({ 'X-API-Key': token }) });
  const { get } = reader;

  function box(server, id) {
    if (!Number.isInteger(server) || !/^[0-9a-f]{12,64}$/.test(id)) throw new Error('없는 컨테이너예요.');
    return `endpoints/${server}/docker/containers/${id}`;
  }

  /** 볼 수 있는 도커 서버들 */
  async function servers(url, token) {
    const list = await get(url, token, 'endpoints');
    if (!Array.isArray(list)) throw reader.wrong();
    return list.filter((e) => DOCKER.includes(e.Type)).map((e) => {
      const snap = e.Snapshots?.[0] || {}; // 포테이너가 5분쯤마다 적어 두는 값. 서버 사양만 쓴다
      return {
        id: Number(e.Id), name: String(e.Name || `서버 ${e.Id}`).slice(0, 60),
        host: { cpu: Number(snap.TotalCPU) || 0, memory: Number(snap.TotalMemory) || 0, docker: String(snap.DockerVersion || '').slice(0, 20) },
      };
    });
  }

  return {
    ready: reader.ready,
    forget: reader.forget,

    /** 토큰이 맞는지 물어보고 맞을 때만 저장한다. @returns 볼 수 있는 서버 이름들 */
    async connect(url, token) {
      const key = reader.clean(url, token);
      const found = await servers(url, key);
      await reader.keep(url, key);
      return found.map((s) => s.name);
    },

    /** 지금 상태. 한 서버가 답하지 않아도 나머지는 보여 준다. */
    async look(url) {
      const token = await reader.token(url);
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
      return usageOf(await get(url, await reader.token(url), `${box(server, id)}/stats?stream=false`));
    },
    /** 언제, 왜 멈췄는지 */
    async why(url, server, id) {
      return whyOf(await get(url, await reader.token(url), `${box(server, id)}/json`));
    },
    /** 마지막 로그. 시각은 UTC로 온다. */
    async logs(url, server, id, lines = 200) {
      const tail = Math.min(Math.max(Math.round(lines) || 200, 10), 1000);
      return logText(await reader.bytes(url, await reader.token(url), `${box(server, id)}/logs?stdout=1&stderr=1&timestamps=1&tail=${tail}`));
    },
  };
}

module.exports = { createPortainer, judge, spanText, usageOf, logText, whyOf };
