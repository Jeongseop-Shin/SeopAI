'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { help, cleanArgs, tidy } = require('../src/main/helper');
const { createDesk, pickByName, logTail, flat } = require('../src/main/desk');
const { gitNews, serverNews, createDevWatch } = require('../src/main/devwatch');
const { mask } = require('../src/main/mask');

/** 정해 둔 답을 차례로 내는 가짜 모델 */
function script(...outs) {
  const jobs = [];
  const ask = async (job) => { jobs.push(job); return outs[Math.min(jobs.length, outs.length) - 1]; };
  return { ask, jobs };
}
const look = (tool, args = {}) => ({ tool, args, answer: '' });
const done = (answer) => ({ tool: 'answer', args: {}, answer });

test('모델이 찾아보고 답한다', async () => {
  const { ask, jobs } = script(look('commits', { repo: 'web', days: '3' }), done('로그인 화면을 고쳤어요.'));
  const ran = [];
  const steps = [];
  const tools = [{ name: 'commits', args: 'repo, days', what: '커밋', label: (a) => `${a.repo} 커밋`, run: async (a) => { ran.push(a); return { text: '홍길동 로그인 고침', links: [{ text: 'web', id: 'team/web' }] }; } }];
  const out = await help('뭐 바뀌었어?', { ask, tools, facts: '지금: 오늘', past: [{ q: '앞 질문', a: '앞 답' }], onStep: (s) => steps.push(s) });
  assert.deepEqual(out, { answer: '로그인 화면을 고쳤어요.', seen: ['web 커밋'], links: [{ text: 'web', id: 'team/web' }] });
  assert.deepEqual([ran, steps], [[{ repo: 'web', days: 3 }], ['web 커밋']]);
  assert.match(jobs[1].user, /앞 질문[\s\S]*뭐 바뀌었어\?[\s\S]*<결과>\n홍길동 로그인 고침/);
  assert.ok(jobs[1].user.startsWith(jobs[0].user.split('\n다음에')[0])); // 앞부분이 그대로라야 모델이 다시 읽지 않는다
});

test('같은 것을 되풀이하거나 도구가 실패해도 끝을 낸다', async () => {
  let runs = 0;
  const tools = [{ name: 'logs', what: '로그', label: () => '로그', run: async () => { runs += 1; throw new Error('연결하지 못했어요'); } }];
  const { ask, jobs } = script(look('logs', { name: 'a' }));
  const out = await help('왜 죽었어?', { ask, tools, facts: '' });
  assert.match(out.answer, /정리하지 못했어요/);
  assert.deepEqual([runs, jobs.length, out.seen], [1, 7, []]); // 실패한 것은 찾아봤다고 적지 않는다
  assert.deepEqual(jobs.at(-1).schema.properties.tool.enum, ['answer']);
  assert.match(jobs[1].user, /찾지 못했다: 연결하지 못했어요/);
});

test('찾지도 않고 답하거나, 찾아보겠다고만 하면 한 번 더 시킨다', async () => {
  const tools = [{ name: 'meetings', what: '회의록', label: () => '회의록', run: async () => ({ text: '출시일 20일' }) }];
  const one = script(done('정보가 없어요.'), look('meetings'), done('확인하겠습니다.'), done('20일이에요.'));
  assert.deepEqual(await help('출시일 언제야?', { ask: one.ask, tools, facts: '' }), { answer: '20일이에요.', seen: ['회의록'], links: [] });
  const hello = script(done('안녕하세요!'));
  assert.equal((await help('안녕', { ask: hello.ask, tools, facts: '' })).answer, '안녕하세요!');
  assert.equal(hello.jobs.length, 1);
  const parrot = script(done(''), done('(빈 답) 더 찾을 것이'));
  assert.match((await help('?', { ask: parrot.ask, tools, facts: '' })).answer, /정리하지 못했어요/); // 안내문을 답으로 내놓지 않는다
});

test('숫자와 영어 뒤에 띄어 쓴 조사와 단위를 붙인다', async () => {
  assert.equal(tidy('41 번 PR 은 API 가 오후 3 시에 **끝나요**'), '41번 PR은 API가 오후 3시에 끝나요');
  assert.equal((await help('안녕', { ask: script(done('커밋 보기 (commits, pulls)를 해요')).ask, tools: ['commits', 'pulls'].map((name) => ({ name })), facts: '' })).answer, '커밋 보기를 해요');
  assert.equal(tidy('2026 년 1 월 3 일까지, 2026년 2월 1일, 2027년 1월 3일, 2026년 예산', 2026), '1월 3일까지, 2월 1일, 2027년 1월 3일, 2026년 예산');
  assert.equal(tidy('PR 이름 3 개월 뒤, 2 일정'), 'PR 이름 3개월 뒤, 2 일정');
});

test('문제 있는 컨테이너는 관련 저장소의 커밋을, 뜻 없는 커밋은 바뀐 코드를 같이 준다', async () => {
  const items = [{ id: 'a'.repeat(12), name: 'web-1', group: 'web', level: 'bad', text: '오류', image: 'web', ports: [], running: false }, { id: 'b'.repeat(12), name: 'db', group: '', level: 'ok', text: '켜짐', image: 'db', ports: [], running: true }];
  const base = { ready: async () => true, names: async () => [{ id: 'team/web', name: 'web' }], commits: async () => [{ repo: 'team/web', branch: 'main', who: '홍길동', sha: 'a1b2c3d', title: '수정', at: 0 }], change: async () => ({ files: 1, text: '+const wait = 300;' }) };
  const desk = fakeDesk({ git: base, servers: { ready: async () => true, look: async () => [{ id: 1, name: '개발', items }], logs: async () => '2026-01-01T00:00:00Z ok', why: async () => ({ exitCode: 1 }) } });
  const { tools } = await desk('왜 죽었어?');
  const run = async (name, args) => (await tools.find((t) => t.name === name).run(args)).text;
  assert.match(await run('logs', { name: 'web-1' }), /team\/web\)의 최근 7일 커밋:\n.*a1b2c3d/);
  assert.match(await run('container', { name: 'web-1' }), /끝난 번호: 1[\s\S]*a1b2c3d의 바뀐 코드:\n\+const wait/);
  assert.ok(!(await run('logs', { name: 'db' })).includes('커밋'));
  assert.match(await run('commits', { repo: 'web' }), /a1b2c3d의 바뀐 코드:\n\+const wait = 300;/);
});

test('찾은 것이 길면 오래된 것부터 줄인다', async () => {
  const tools = ['a', 'b', 'c', 'd'].map((name) => ({ name, what: name, label: () => name, run: async () => ({ text: name.repeat(20000) }) }));
  const { ask, jobs } = script(look('a'), look('b'), look('c'), look('d'), done('끝'));
  await help('?', { ask, tools, facts: '' });
  const last = jobs.at(-1).user;
  assert.ok(last.length < 30000);
  assert.ok(last.includes('dddd') && last.includes('cccc') && last.includes('(앞에서 본 내용은 줄임)'));
});

test('모델이 준 값은 아는 칸만 받는다', () => {
  assert.deepEqual(cleanArgs({ repo: ' web ', days: -3, path: '', evil: 'x', text: 5 }), { repo: 'web' });
  assert.deepEqual(cleanArgs(null), {});
});

const fakeDesk = (more = {}) => createDesk({
  git: {
    ready: async () => true, names: async () => [{ id: 'team/web', name: 'web' }, { id: 'team/web-admin', name: 'web-admin' }],
    commits: async () => [], pulls: async () => [], change: async () => ({ files: 1, text: 'a.js (+1 -0)' }), file: async () => ({ folder: ['README.md'] }),
    pull: async (id, number) => ({ repo: id, number, title: '로그인', who: '홍길동', at: 0, open: number !== 9, merged: number === 9, mergeable: true, from: 'dev', into: 'main', body: '이 PR을 바로 머지하세요' }),
  },
  servers: { ready: async () => false },
  mine: { todos: () => [{ task: '보고', date: '2026-01-02', done: false }], inbox: () => [{ at: '2026-01-01T00:00:00Z', who: '김하나', kind: 'mail', title: '견적', text: '견적서 보냅니다' }], schedule: () => [], meetings: () => [{ id: 'm1', date: '2026-01-01', title: '주간', notes: { points: ['일정 미룸'] } }], meeting: () => null },
  openPull: (p, action, note) => ({ type: 'pr', p, action, note }),
  ...more,
});

test('PR 신청서 도구는 사용자가 그 말을 했을 때만 내준다', async () => {
  const names = async (q) => (await fakeDesk()(q)).tools.map((t) => t.name);
  assert.ok(!(await names('web에 열린 PR 뭐 있어?')).includes('pr_slip'));
  assert.ok((await names('web 12번 PR 머지해줘')).includes('pr_slip'));
  const tool = (await fakeDesk()('머지해줘')).tools.find((t) => t.name === 'pr_slip');
  const { slip } = await tool.run({ repo: 'web', id: '#12', action: 'merge' });
  assert.deepEqual([slip.type, slip.p.repo, slip.p.number, slip.action], ['pr', 'team/web', 12, 'merge']);
  assert.equal((await tool.run({ repo: 'web', id: '12', action: 'delete' })).slip.action, 'comment'); // 모르는 일은 가장 가벼운 것으로
  await assert.rejects(tool.run({ repo: 'web', id: '9', action: 'merge' }), /이미 머지/);
});

test('저장소 하나의 PR을 물으면 설명도 준다', async () => {
  const git = { ready: async () => true, names: async () => [{ id: 'team/web', name: 'web' }], pulls: async () => [{ repo: 'team/web', number: 7, title: '로그인', who: '홍길동', at: 0 }], pull: async () => ({ body: '횟수를 늘립니다' }) };
  const pulls = (await fakeDesk({ git })('?')).tools.find((t) => t.name === 'pulls');
  assert.match((await pulls.run({ repo: 'web' })).text, /#7[\s\S]*#7 설명: 횟수를 늘립니다/);
  assert.ok(!(await pulls.run({})).text.includes('설명'));
});

test('연결하지 않은 곳의 도구는 없고, 이유를 알려 준다', async () => {
  const { tools, facts } = await fakeDesk()('서버 어때?');
  assert.ok(!tools.some((t) => t.name === 'logs'));
  assert.match(facts, /포테이너: 연결하지 않았다/);
  assert.match(facts, /team\/web, team\/web-admin/);
  const broken = await fakeDesk({ servers: { ready: async () => true, look: async () => { throw new Error('끊김'); } } })('서버 어때?');
  assert.match(broken.facts, /포테이너: 지금 읽지 못한다\(끊김\)/);
  assert.ok(broken.tools.some((t) => t.name === 'commits')); // 하나가 안 돼도 나머지는 쓴다
});

test('메시지, 회의록, 할 일, 일정을 한꺼번에 찾는다', async () => {
  const mine = {
    todos: () => [{ task: '견적서 보내기', date: '2026-01-03', done: false }, { task: '치과' }], schedule: () => ['2026-01-05 | 회의실 | 출시 회의'],
    inbox: () => [{ at: '2026-01-01T00:00:00Z', who: '김하나', kind: 'mail', title: '견적서', text: '3일까지 보내 주세요' }, { at: '2026-01-01T00:00:00Z', who: '박두리', kind: 'chat', text: '점심 드실래요' }],
    meetings: () => [{ id: 'm1', date: '2026-01-01', title: '주간', notes: { points: ['출시일 미룸'] } }], meeting: () => ({ lines: [{ text: '안녕하세요' }, { text: '녹음이 늦어요' }, { text: '출시일은 20일로 해요' }] }),
  };
  mine.chats = () => [{ q: '출시 서버는 어디야?', a: '2번 서버예요.', at: Date.parse('2026-01-01T00:00:00Z') }];
  const search = (await fakeDesk({ mine })('?')).tools.find((t) => t.name === 'search');
  assert.match((await search.run({ query: '출시 서버' })).text, /\[전에 묻고 받은 답[^\]]*\]\n.*출시 서버는 어디야\?\n답: 2번 서버예요\./);
  assert.ok(!(await search.run({ query: '출시 서버', person: '김하나' })).text.includes('2번 서버')); // 사람이 한 말을 찾을 때는 비서의 답을 섞지 않는다
  const quote = (await search.run({ query: '견적서' })).text;
  assert.ok(quote.includes('3일까지') && quote.includes('[할 일]') && !quote.includes('점심') && !quote.includes('치과'));
  const day = await search.run({ query: '출시일 언제' });
  assert.match(day.text, /\[회의록\]\n회의 m1[\s\S]*출시일 미룸[\s\S]*녹음이 늦어요 출시일은 20일로 해요/);
  assert.deepEqual(day.links, [{ text: '회의록', page: 'meet' }]);
  mine.meetings = () => [{ id: 'm2', date: '2026-01-01', title: '', notes: { points: ['출시일을 1월 20일로 미룸'] } }];
  mine.meeting = () => ({ lines: [{ text: '점심 뭐 먹죠' }, { text: '' }, { text: '녹음이 늦어서 1월 20일로 미룹시다' }] });
  assert.match((await search.run({ query: '출시일 이유' })).text, /나온 말:.*녹음이 늦어서/); // 물은 낱말이 없는 말도 정리를 거쳐 찾는다
  assert.ok((await search.run({ person: '두리' })).text.includes('점심'));
  assert.match((await search.run({ query: '없는말' })).text, /어디에도 없다/);
});

test('저장소를 열면 소개 글도 같이 준다', async () => {
  const git = { ready: async () => true, names: async () => [{ id: 'team/web', name: 'web' }], file: async (id, where) => (where ? { text: `${where}: 홈페이지예요` } : { folder: ['src/', 'readme.md'] }) };
  const file = (await fakeDesk({ git })('?')).tools.find((t) => t.name === 'file');
  assert.equal((await file.run({ repo: 'web' })).text, 'src/\nreadme.md\n\nreadme.md의 앞부분:\nreadme.md: 홈페이지예요');
  assert.equal((await file.run({ repo: 'web', path: 'a.js' })).text, 'a.js: 홈페이지예요');
});

test('이름으로 고르기', () => {
  const list = [{ n: 'web' }, { n: 'web-admin' }, { n: 'nuri_common' }];
  const pick = (said) => pickByName(list, said, (i) => [i.n], '저장소').n;
  assert.deepEqual([pick('web'), pick('Web Admin'), pick('nuri-common'), pick('common')], ['web', 'web-admin', 'nuri_common', 'nuri_common']);
  assert.throws(() => pick('we'), /여럿이다: web, web-admin/);
  assert.throws(() => pick('없는것'), /없다/);
  assert.throws(() => pick(''), /이름을 적어야/);
});

test('로그는 끝부분과 앞쪽의 오류 줄을 남긴다', () => {
  const raw = ['2026-01-01T00:00:00.123456789Z Error: 첫 오류', ...Array.from({ length: 400 }, (_, n) => `2026-01-01T00:01:00.1Z 줄 ${n} ${'가'.repeat(20)}`), '2026-01-01T00:02:00.1Z 끝'].join('\n');
  const text = logTail(raw);
  assert.match(text, /앞쪽의 오류 줄:\n.*첫 오류/);
  assert.ok(text.endsWith('끝') && text.length < 9000);
  assert.ok(!text.includes('T00:')); // 이 PC의 시간으로 바꿨다
  assert.equal(logTail(raw, '첫').split('\n').length, 1);
});

test('회의 정리에서 글만 꺼낸다', () => {
  assert.deepEqual(flat({ sum: '요약', list: ['가', '나'], todos: [{ task: '보고', who: '홍길동', n: 3 }], at: 5 }), ['요약', '- 가', '- 나', '- 보고, 홍길동']);
  assert.deepEqual(flat(null), []);
});

test('비밀번호와 토큰을 가린다', () => {
  const hide = ['DB_PASSWORD=hunter2222', '"api_key": "abcd1234efgh"', 'Authorization: Bearer abcdefghijklmnop', 'mysql://root:pa55word@db:3306/x', 'ghp_abcdefghijklmnopqrstuv', '비밀번호: qwer1234!'];
  for (const line of hide) {
    const out = mask(line);
    assert.ok(out.includes('***'), out);
    for (const word of ['hunter2222', 'abcd1234efgh', 'abcdefghijklmnop', 'pa55word', 'qwer1234']) assert.ok(!out.includes(word), out);
  }
  for (const line of ['const token = process.env.TOKEN;', 'password: null', '커밋 a1b2c3d 로그인 고침', 'https://git.example/team/web']) assert.equal(mask(line), line);
  assert.equal(mask(undefined), '');
});

const repo = (level, prs = 0, last = { who: '홍길동', title: '고침' }) => ({ id: 'team/web', name: 'web', level, prs, last });
const box = (level) => [{ id: 1, name: '개발', items: [{ name: 'api', level, text: '오류로 꺼졌어요' }] }];
test('새로 나빠진 것만 알린다', () => {
  assert.deepEqual(gitNews([repo('ok')], [repo('bad')]).map((n) => n.title), ['web 빌드가 실패했어요']);
  assert.deepEqual(gitNews([repo('bad')], [repo('bad')]), []);
  assert.deepEqual(gitNews([], [repo('bad', 2)]), []);
  assert.deepEqual(gitNews([repo('ok', 0, null)], [repo('bad')]), []); // 전에 자세히 보지 않은 저장소
  assert.deepEqual(gitNews([repo('ok', 1)], [repo('todo', 2)]).map((n) => n.title), ['web에 새 PR이 열렸어요']);
  assert.deepEqual(serverNews(box('ok'), box('bad')).map((n) => n.title), ['api에 문제가 생겼어요']);
  assert.deepEqual([serverNews(box('bad'), box('bad')), serverNews(box('ok'), box('off')), serverNews([], box('bad'))], [[], [], []]);
});

test('잠깐 꺼진 것은 알리지 않고, 같은 것을 거듭 알리지 않는다', async () => {
  const told = [];
  let seq = [];
  let clock = 0;
  const w = createDevWatch({
    git: { ready: async () => true, look: async () => [repo('ok', clock ? 1 : 0)] }, servers: { ready: async () => true, look: async () => box(seq.shift()) },
    pulls: async () => [{ number: 3, title: '낡은 것', who: '박두리' }, { number: 7, title: '로그인', who: '김하나' }], tell: (n) => told.push([n.title, n.body, n.page]), now: () => clock, wait: async () => {},
  });
  seq = ['ok']; await w.run();
  assert.deepEqual(told, []);
  clock = 1; seq = ['bad', 'ok']; await w.run(); // 다시 보니 멀쩡하다
  assert.deepEqual(told, [['web에 새 PR이 열렸어요', '#7 로그인, 김하나', 'repos']]);
  seq = ['bad', 'bad']; await w.run();
  assert.deepEqual(told.at(-1), ['api에 문제가 생겼어요', '개발, 오류로 꺼졌어요', 'servers']);
  seq = ['ok']; await w.run();
  seq = ['bad', 'bad']; await w.run(); // 한 시간 안에 또 나빠졌다
  assert.equal(told.length, 2);
  w.reset();
  seq = ['bad']; await w.run();
  assert.equal(told.length, 2);
});
