'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { createPortainer, judge, spanText, usageOf, logText, whyOf } = require('../src/main/portainer');

const TOKEN = 'ptr_test0000000000';
// 테스트에서는 잠그는 척만 한다
const lock = { can: async () => true, encrypt: async (t) => Buffer.from(`locked:${t}`), decrypt: async (b) => String(b).replace(/^locked:/, '') };
const box = (name, State, Status, more = {}) => ({ Id: Buffer.from(name.padEnd(8, '_')).toString('hex'), Names: [`/${name}`], Image: `${name}:latest`, State, Status, Labels: { 'com.docker.compose.project': 'demo', secret: 'x' }, ...more });

/** 가짜 포테이너. 받은 요청을 모두 적어 둔다. */
async function fake(t) {
  const st = { calls: [], down: false, redirect: '' };
  const srv = http.createServer((req, res) => {
    st.calls.push({ method: req.method, url: req.url, key: req.headers['x-api-key'] });
    const send = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (st.redirect) { res.writeHead(302, { location: st.redirect }); return res.end(); }
    if (req.headers['x-api-key'] !== TOKEN) return send(401, { message: 'Invalid JWT token' });
    if (req.url === '/api/endpoints') return send(200, [{ Id: 1, Name: 'main', Type: 1, Snapshots: [{ TotalCPU: 16, TotalMemory: 64 * 2 ** 30, DockerVersion: '27.3.1', DockerSnapshotRaw: { secret: 'x' } }] }, { Id: 2, Name: 'gpu', Type: 4 }, { Id: 3, Name: 'k8s', Type: 5 }]);
    if (req.url === '/api/endpoints/1/docker/containers/json?all=1') {
      return send(200, [box('web', 'running', 'Up 3 days (healthy)', { Ports: [{ IP: '0.0.0.0', PublicPort: 8080, PrivatePort: 80 }, { IP: '::', PublicPort: 8080, PrivatePort: 80 }, { PrivatePort: 443 }, { PublicPort: 53, PrivatePort: 53 }] }), box('api', 'restarting', 'Restarting (1) 5 seconds ago'), box('job', 'exited', 'Exited (0) 2 hours ago')]);
    }
    if (/^\/api\/endpoints\/1\/docker\/containers\/[0-9a-f]{12}\/stats\?stream=false$/.test(req.url)) {
      return send(200, { cpu_stats: { cpu_usage: { total_usage: 300 }, system_cpu_usage: 2000 }, precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 }, memory_stats: { usage: 500, limit: 4000, stats: { inactive_file: 100 } } });
    }
    if (req.url.startsWith('/api/endpoints/2/')) return st.down ? send(502, {}) : send(200, []);
    return send(404, {});
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  t.after(() => srv.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seop-port-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { st, url: `http://127.0.0.1:${srv.address().port}`, file: path.join(dir, 'portainer.bin') };
}

test('도커가 준 상태를 정상, 이상, 꺼짐으로 나눈다', () => {
  const level = (State, Status) => judge({ State, Status }).level;
  assert.equal(level('running', 'Up 3 days'), 'ok');
  assert.equal(level('running', 'Up 3 seconds (health: starting)'), 'ok');
  assert.equal(level('running', 'Up 2 hours (unhealthy)'), 'bad');
  assert.equal(level('restarting', 'Restarting (1) 5 seconds ago'), 'bad');
  assert.equal(level('dead', 'Dead'), 'bad');
  assert.equal(level('exited', 'Exited (1) 3 hours ago'), 'bad');
  assert.equal(level('exited', 'Exited (137) 3 hours ago'), 'bad');
  for (const code of [0, 130, 143]) assert.equal(level('exited', `Exited (${code}) 3 hours ago`), 'off');
  assert.equal(level('paused', 'Up 2 hours (Paused)'), 'off');
  assert.equal(level('created', 'Created'), 'off');
  assert.equal(level('이상한값', ''), 'bad');
  assert.equal(judge({ State: 'exited', Status: 'Exited (1) 3 hours ago' }).text, '3시간 전에 오류로 꺼졌어요 (번호 1)');
  assert.equal(judge({ State: 'running', Status: 'Up 5 weeks' }).text, '켜진 지 5주');
});

test('영어로 온 길이를 한국어로', () => {
  assert.deepEqual(['Up 3 days', 'Up About an hour', 'Up About a minute', 'Up Less than a second', 'Up 2 months', 'Created'].map(spanText),
    ['3일', '1시간', '1분', '1초', '2개월', '']);
});

test('연결하고 상태를 읽는다. 조회만 보내고 토큰은 잠가 둔다', async (t) => {
  const { st, url, file } = await fake(t);
  const p = createPortainer({ file, lock });
  assert.equal(await p.ready(url), false);
  await assert.rejects(p.look(url), /먼저 연결/);
  assert.deepEqual(await p.connect(url, ` ${TOKEN}\n`), ['main', 'gpu']);
  assert.match(fs.readFileSync(file, 'utf8'), /^locked:/);

  const again = createPortainer({ file, lock }); // 앱을 껐다 켜도 남는다
  assert.equal(await again.ready(url), true);
  const [main, gpu] = await again.look(url);
  assert.deepEqual(main.items.map((i) => [i.name, i.level]), [['api', 'bad'], ['job', 'off'], ['web', 'ok']]);
  assert.deepEqual(Object.keys(main.items[0]).sort(), ['group', 'id', 'image', 'level', 'name', 'ports', 'running', 'text']); // 라벨 같은 나머지는 넘기지 않는다
  assert.deepEqual(main.host, { cpu: 16, memory: 64 * 2 ** 30, docker: '27.3.1' });
  assert.deepEqual(main.items[2].ports, ['8080 → 80', '53']);
  const none = { cpu: 0, memory: 0, docker: '' };
  assert.deepEqual(gpu, { id: 2, name: 'gpu', host: none, items: [] });
  assert.deepEqual(await again.usage(url, 1, main.items[2].id), { cpu: 20, memory: 400, limit: 4000 });
  const before = st.calls.length;
  for (const [server, id] of [[1, '../../../users'], [1, 'abc'], [NaN, main.items[2].id], [1.5, main.items[2].id]]) {
    await assert.rejects(again.usage(url, server, id), /없는 컨테이너/);
  }
  assert.equal(st.calls.length, before); // 이상한 값은 보내지도 않는다
  st.down = true;
  assert.deepEqual((await again.look(url))[1], { id: 2, name: 'gpu', host: none, items: [], down: true });

  assert.deepEqual([...new Set(st.calls.map((c) => c.method))], ['GET']);
  again.forget();
  assert.equal(await again.ready(url), false);
  assert.equal(fs.existsSync(file), false);
});

test('잰 값이 비어 있어도 0으로 본다', () => {
  assert.deepEqual(usageOf({}), { cpu: 0, memory: 0, limit: 0 });
  assert.deepEqual(usageOf({ memory_stats: { usage: 900, limit: 1000, stats: { total_inactive_file: 200 } } }), { cpu: 0, memory: 700, limit: 1000 }); // cgroup v1
});

test('토큰이 틀리면 저장하지 않는다', async (t) => {
  const { st, url, file } = await fake(t);
  const p = createPortainer({ file, lock });
  await assert.rejects(p.connect(url, 'ptr_wrong00000000'), /토큰을 받아 주지 않아요/);
  await assert.rejects(p.connect(url, ''), /토큰/);
  await assert.rejects(p.connect('', TOKEN), /주소/);
  assert.equal(fs.existsSync(file), false);
  assert.equal(st.calls.length, 1);
});

test('토큰은 연결한 주소로만 간다', async (t) => {
  const a = await fake(t);
  const b = await fake(t);
  const p = createPortainer({ file: a.file, lock });
  await p.connect(a.url, TOKEN);
  assert.equal(await p.ready(b.url), false);
  await assert.rejects(p.look(b.url), /먼저 연결/);
  a.st.redirect = `${b.url}/api/endpoints`; // 다른 곳으로 넘겨도 따라가지 않는다
  await assert.rejects(p.look(a.url), /연결하지 못했어요/);
  assert.equal(b.st.calls.length, 0);
});

test('도커 로그의 머리를 떼고, 색 글자와 비밀번호를 지운다', () => {
  const frame = (kind, text) => { const body = Buffer.from(text); const head = Buffer.alloc(8); head[0] = kind; head.writeUInt32BE(body.length, 4); return Buffer.concat([head, body]); };
  assert.equal(logText(Buffer.concat([frame(1, '시작\n'), frame(2, '\x1b[31mError\x1b[0m DB_PASSWORD=hunter2222\r\n')])), '시작\nError DB_PASSWORD=***\n');
  assert.equal(logText(Buffer.from('머리 없는 로그\n')), '머리 없는 로그\n');
  assert.equal(logText(Buffer.alloc(0)), '');
});

test('왜 멈췄는지만 꺼내고 환경 변수는 버린다', () => {
  const why = whyOf({ RestartCount: 4, State: { Status: 'exited', ExitCode: 137, OOMKilled: true, StartedAt: '2026-01-01T00:00:00.1Z', FinishedAt: '0001-01-01T00:00:00Z', Health: { Log: [{ Output: '옛것' }, { Output: 'refused' }] } }, Config: { Env: ['SECRET=x'] }, HostConfig: { RestartPolicy: { Name: 'always' } } });
  assert.deepEqual(why, { state: 'exited', exitCode: 137, outOfMemory: true, error: '', started: '2026-01-01T00:00:00', finished: '', restarts: 4, policy: 'always', health: 'refused' });
  assert.equal(whyOf({}).exitCode, 0);
});
