'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const store = require('../src/main/store');
const { pick } = require('../src/main/company');
const { STEPS } = require('../src/main/db');

const made = [];
/** 새 폴더에서 시작한다. files: 예전 버전이 남긴 파일 */
function begin(files = {}) {
  store.stop();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seopai-db-'));
  made.push(dir);
  process.env.SEOPAI_HOME = dir;
  for (const [name, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
  }
  return { dir, opened: store.start() };
}
const again = () => { store.stop(); return store.start(); };
test.after(() => { store.stop(); made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })); });

const OLD = {
  'settings.json': { practice: false, daouUrl: 'https://a.example', seal: '홍', model: 'x', workStart: '10:00', workEnd: '19:00', remind: 15 },
  'todos.json': [{ id: 't1', task: '견적서', date: '2026-12-18', time: '09:30', done: false }, { id: 't2', task: '끝난 일', date: null, time: null, done: true }],
  'slips.json': [
    { id: 's2', at: '2026-12-02T00:00:00.000Z', type: 'leave', fields: { type: '연차', date: '2026-12-24' }, status: 'sent', docId: '77' },
    { id: 's1', at: '2026-12-01T00:00:00.000Z', type: 'room', fields: { title: '주간', room: '가나홀' }, status: 'booked', reservationId: 'r9' },
  ],
  'daou.json': { base: 'https://a.example', rooms: [{ id: 'r9', roomId: '1', room: '가나홀', title: '주간', date: '2026-12-18', endDate: '2026-12-18', start: '15:00', end: '16:00' }], leaves: [{ id: 'l1', docId: '77', kind: '연차', date: '2026-12-24', endDate: '2026-12-24', status: 'sent', days: [{ date: '2026-12-24', name: '연차' }] }] },
  'reminded.json': ['t1 2026-12-18 09:30'],
  'ms.json': { who: 'me', floor: '2026-12-18T00:00:00.000Z', chats: { c1: '2026-12-18T01:00:00.000Z' }, mail: '2026-12-18T00:00:00.000Z', mailIds: ['a', 'b'] },
  'inbox.json': [
    { id: 'i2', key: 'mail:a', kind: 'mail', who: '박두리', title: '일정', chatId: '', mailId: 'a', address: 'b@x.example', link: '', at: '2026-12-18T02:00:00.000Z', date: '2026-12-18', text: '제목: 일정\n\n확인 부탁', count: 1, summary: '일정 확인', todos: [], meeting: null, reply: '', engine: 'model', status: 'done', replied: true },
    { id: 'i1', key: 'teams:c1', kind: 'teams', who: '김하나', title: '', chatId: 'c1', mailId: '', address: '', link: '', at: '2026-12-18T01:00:00.000Z', date: '2026-12-18', text: '견적서 보내 주세요\n3시 회의요', count: 2, summary: '견적서와 회의', todos: [{ task: '견적서 보내기', date: '2026-12-19', time: null }], meeting: { date: '2026-12-18', start: '15:00', end: '' }, reply: '네', engine: 'model', status: 'new', replied: false, added: ['견적서 보내기'] },
  ],
  'meetings/m1.json': { id: 'm1', title: '주간 회의', date: '2026-12-18', startedAt: 1000, endedAt: 61000, seconds: 60, status: 'done', model: 'light', lines: [{ t: 1.5, text: '하나' }, { t: 3, text: '둘' }], notes: { summary: ['정리'], decisions: [], todos: [{ task: '보고서', who: '홍길동', dueText: '금요일까지', date: '2026-12-18', time: null }], next: '', engine: 'model', at: 5, added: [] } },
};

test('예전 파일의 자료를 그대로 옮기고, 원래 파일은 남긴다', () => {
  const { dir, opened } = begin(OLD);
  assert.deepEqual(opened, { restored: '', moved: { problems: [] } });
  assert.deepEqual(store.todos.list(), OLD['todos.json']);
  assert.deepEqual(store.slips.list(), OLD['slips.json']);
  const { base, ...outside } = OLD['daou.json'];
  assert.deepEqual(store.outside.get(base), outside);
  assert.deepEqual(store.outside.get('https://other.example'), { rooms: [], leaves: [] });
  assert.deepEqual(store.msSeen.get(), OLD['ms.json']);
  const [mail, chat] = store.inbox.list();
  assert.deepEqual({ ...mail }, { ...OLD['inbox.json'][0], added: [] });
  assert.deepEqual({ ...chat, todos: chat.todos.map(({ task, date, time }) => ({ task, date, time })) }, OLD['inbox.json'][1]);
  assert.deepEqual(store.meets.get('m1'), OLD['meetings/m1.json']);
  assert.equal(store.meets.list()[0].count, 2);
  const now = store.settings.get();
  assert.deepEqual([now.practice, now.daouUrl, now.seal, now.workStart, now.remind], [false, 'https://a.example', '홍', '10:00', 15]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'todos.json'), 'utf8')), OLD['todos.json']);

  // 한 번 옮긴 뒤에는 예전 파일을 다시 읽지 않는다
  store.todos.remove(['t1', 't2']);
  assert.equal(again().moved, null);
  assert.deepEqual(store.todos.list(), []);
});

test('깨진 파일은 건너뛰고 나머지를 옮긴다', () => {
  const { opened } = begin({ ...OLD, 'slips.json': '[{"id":', 'todos.json': [{ id: 'ok', task: '하나' }, { id: 'no', task: ' ' }], 'settings.json': { ...OLD['settings.json'], genUrl: 'file:///x' } });
  assert.deepEqual(opened.moved.problems, ['설정 1개', '할 일 1개', '신청 기록 파일']);
  assert.deepEqual(store.todos.list().map((t) => t.id), ['ok']);
  assert.deepEqual([store.settings.get().seal, store.settings.get().practice, store.settings.get().workEnd], ['홍', false, '19:00']); // 하나가 이상해도 나머지 설정은 남는다
  assert.equal(store.meets.list().length, 1);
});

test('껐다 켜도 대화, 쓰다 만 신청서, 입력칸의 글이 남는다', () => {
  begin();
  const slip = store.slips.draft({ type: 'room', fields: { date: '2026-12-18', title: '' }, target: { notes: ['확인하세요'] } });
  store.chats.add({ role: 'user', body: '회의실 잡아줘' });
  store.chats.add({ role: 'assistant', kind: 'slip', body: '회의실 예약', slip });
  store.chats.add({ id: 'a1', role: 'assistant', kind: 'answer', body: '2건이에요', card: { seen: ['깃'] } });
  store.slips.write(slip, { date: '2026-12-18', title: '주간 회의' });
  store.state.set('input', '쓰다 만 글');
  again();
  const talk = store.chats.read();
  assert.deepEqual(talk.map((m) => [m.role, m.kind, m.body]), [['user', 'text', '회의실 잡아줘'], ['assistant', 'slip', '회의실 예약'], ['assistant', 'answer', '2건이에요']]);
  assert.deepEqual([talk[1].slip.status, talk[1].slip.fields.title, talk[1].slip.notes], ['draft', '주간 회의', ['확인하세요']]);
  assert.deepEqual(talk[2].card, { seen: ['깃'] });
  assert.equal(store.state.get('input'), '쓰다 만 글');
  assert.deepEqual(store.slips.list(), []); // 도장을 찍기 전에는 신청함에 없다
  store.state.set('input', '');
  assert.equal(store.state.get('input'), null);

  store.chats.edit('a1', { body: '3건이에요', card: null });
  assert.deepEqual([store.chats.read()[2].body, store.chats.read()[2].card, store.chats.read()[2].kind], ['3건이에요', null, 'answer']);
});

test('대화를 새로 시작하고, 지난 대화를 열고, 지운다', () => {
  begin();
  store.chats.add({ role: 'user', body: '첫\n번째   질문' });
  store.chats.add({ role: 'assistant', kind: 'answer', body: '답 하나' });
  const first = store.chats.current();
  store.chats.fresh();
  assert.deepEqual(store.chats.read(), []);
  store.chats.add({ role: 'user', body: '두 번째' });
  store.chats.add({ role: 'assistant', kind: 'answer', body: '답 둘' });
  const second = store.chats.current();
  assert.deepEqual(new Set(store.chats.list().map((c) => c.title)), new Set(['첫 번째 질문', '두 번째']));
  assert.deepEqual(store.chats.pairs().map((p) => [p.q, p.a]), [['두 번째', '답 둘'], ['첫\n번째   질문', '답 하나']]);
  assert.deepEqual(store.chats.pairs({ where: second }).map((p) => p.a), ['답 둘']); // 이어 묻는 말은 지금 대화만 본다
  assert.equal(store.chats.open(first).length, 2);
  const slip = store.slips.draft({ type: 'leave', fields: {} });
  store.chats.add({ role: 'assistant', kind: 'slip', body: '휴가 신청', slip });
  store.chats.remove(first);
  assert.equal(store.slips.any(slip), null); // 그 대화의 쓰다 만 신청서도 지운다
  assert.equal(store.chats.current(), '');
  assert.deepEqual(store.chats.list().map((c) => c.id), [second]);
});

test('도장은 한 번만 찍히고, 안 됐으면 쓰던 신청서로 돌아간다', () => {
  begin();
  const id = store.slips.draft({ type: 'teams', fields: { to: '김하나', text: '네' } });
  assert.equal(store.slips.stamp(id, { to: '김하나', text: '네', chatId: 'c' }), true);
  assert.equal(store.slips.stamp(id, {}), false);
  assert.equal(store.slips.busy(), true);
  assert.equal(store.slips.drop(id), false); // 보내는 중에는 버릴 수 없다
  assert.equal(store.slips.remove(id).length, 0);
  store.slips.unstamp(id, { to: '김하나', text: '네 고침' });
  assert.equal(store.slips.draftOf(id).fields.text, '네 고침');
  assert.equal(store.slips.busy(), false);
  store.slips.stamp(id, { to: '김하나', text: '네' });
  store.slips.patch(id, { status: 'posted', fields: { to: '김하나', text: '네' } });
  assert.deepEqual(store.slips.list().map((s) => [s.id, s.status]), [[id, 'posted']]);
  assert.equal(store.slips.draftOf(id), null);
});

test('처리하는 중에 앱이 꺼진 신청은 확인이 필요하다고 남는다', () => {
  begin();
  const id = store.slips.draft({ type: 'room', fields: { title: '주간' } });
  const other = store.slips.draft({ type: 'room', fields: {} });
  store.slips.stamp(id, { title: '주간', date: '2026-12-18' });
  again();
  assert.equal(store.slips.recover(), 1);
  assert.deepEqual(store.slips.list().map((s) => [s.id, s.status, s.note]), [[id, 'unsure', '처리하는 중에 앱이 꺼졌어요.']]);
  assert.equal(store.slips.any(other).status, 'draft'); // 도장을 안 찍은 것은 그대로
});

test('다우오피스 일정은 바뀐 것만 고치고, 신청서와 회의록에 이어진다', () => {
  const { dir } = begin();
  const at = 'https://a.example';
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  store.slips.put({ id: 's1', type: 'room', fields: {}, status: 'booked', reservationId: 'r1' });
  const room = { id: 'r1', room: '가나홀', title: '주간', date, endDate: date, start: '00:00', end: '23:59' };
  store.outside.save(at, { rooms: [room, { ...room, id: 'r2', start: '01:00', end: '01:01' }], leaves: [] });
  store.meets.put({ id: 'm1', title: '주간', date, startedAt: now.getTime(), status: 'live', notes: null });
  store.outside.save(at, { rooms: [{ ...room, title: '바뀐 이름' }] });
  assert.deepEqual(store.outside.get(at).rooms.map((r) => r.title), ['바뀐 이름']);
  const raw = new DatabaseSync(path.join(dir, 'seopai.db'), { readOnly: true });
  const linked = raw.prepare('SELECT e.title, e.slip_id FROM meetings m JOIN events e ON e.id = m.event_id').get();
  raw.close();
  if (now.getHours() < 23) assert.deepEqual({ ...linked }, { title: '바뀐 이름', slip_id: 's1' });
});

test('같은 메시지는 두 번 넣지 않고, 뽑은 할 일은 넣은 할 일과 이어진다', () => {
  begin();
  const card = { id: 'i1', kind: 'teams', chatId: 'c', who: '김하나', at: '2026-12-18T01:00:00Z', date: '2026-12-18', summary: '', todos: [], engine: 'waiting', status: 'new' };
  const one = { id: 'x1', key: 'u1', who: '김하나', at: '2026-12-18T01:00:00Z', text: '견적서 주세요' };
  store.inbox.put({ ...card, messages: [one] });
  store.inbox.put({ ...card, id: 'i2', messages: [one] });
  assert.equal(store.inbox.list().length, 1);
  store.inbox.put({ ...card, count: 2, messages: [one, { ...one, id: 'x2', at: '2026-12-18T01:05:00Z', text: '내일까지요' }] });
  const item = store.inbox.get('i1');
  assert.equal(item.text, '견적서 주세요\n내일까지요');
  store.inbox.put({ ...item, todos: [{ task: '견적서 보내기', date: '2026-12-19', time: null }], engine: 'model' });
  const [todo] = store.todos.put([{ task: '견적서 보내기 (김하나)' }]);
  store.inbox.added('i1', [['견적서 보내기', todo]]);
  assert.deepEqual(store.inbox.get('i1').added, ['견적서 보내기']);
  // 다시 정리해서 다른 할 일이 나와도 이미 넣은 것은 기억한다
  store.inbox.put({ ...store.inbox.get('i1'), todos: [{ task: '견적서', date: null, time: null }] });
  assert.deepEqual([store.inbox.get('i1').todos.length, store.inbox.get('i1').added], [1, ['견적서 보내기']]);
  assert.equal(store.inbox.patch('i1', { status: 'done' })[0].status, 'done');
  assert.equal(store.inbox.patch('i1', { replied: true })[0].replied, true);
});

test('안 본 메시지는 아무리 많아도 목록에 있고, 찾을 때는 옛것도 본다', () => {
  begin();
  store.tx(() => {
    for (let i = 0; i < 700; i += 1) store.inbox.put({ id: `i${i}`, kind: 'mail', mailId: `${i}`, who: '김하나', text: `글 ${i}`, at: new Date(i * 60000).toISOString(), date: '2026-01-01', todos: [], engine: 'model', status: i < 350 ? 'new' : 'done' });
  });
  assert.equal(store.inbox.list().length, 650);
  assert.equal(store.inbox.all().length, 700);
  assert.equal(store.inbox.all().at(-1).text, '글 0');
});

test('이미 알린 것은 껐다 켜도 기억하고, 오래된 것은 치운다', () => {
  const { dir } = begin();
  store.told.add([{ key: 'a', title: '10분 뒤', body: '' }, { key: 'a' }]);
  again();
  assert.deepEqual(store.told.list(), ['a']);
  store.stop();
  const raw = new DatabaseSync(path.join(dir, 'seopai.db'));
  raw.exec("UPDATE notices SET sent_at = sent_at - 4 * 86400000");
  raw.close();
  store.start();
  assert.deepEqual(store.told.list(), []);
});

test('지운 회의의 말은 사본과 예전 파일에도 남지 않는다', () => {
  const { dir } = begin({ 'meetings/m1.json': { ...OLD['meetings/m1.json'], lines: [{ t: 1, text: '비밀얘기하나' }, { t: 2, text: '남길말' }] } });
  store.backup(true);
  const has = (word) => fs.readdirSync(dir, { recursive: true }).map(String).filter((n) => fs.statSync(path.join(dir, n)).isFile() && fs.readFileSync(path.join(dir, n)).includes(word));
  assert.ok(has('비밀얘기하나').length >= 3);
  store.meets.removeLine('m1', 0);
  assert.deepEqual(store.meets.get('m1').lines.map((l) => l.text), ['남길말']);
  assert.deepEqual(has('비밀얘기하나'), []);
  store.meets.addLine('m1', { t: 9, text: '이어서' });
  assert.deepEqual(store.meets.get('m1').lines.map((l) => l.text), ['남길말', '이어서']);
  store.meets.remove('m1');
  assert.deepEqual(has('남길말'), []);
});

test('파일이 깨지면 사본으로 열고, 깨진 파일은 남겨 둔다', () => {
  const { dir } = begin();
  store.todos.add([{ task: '사본에 있는 일' }]);
  store.backup(true);
  store.stop();
  fs.writeFileSync(path.join(dir, 'seopai.db'), Buffer.alloc(8192, 7));
  assert.equal(store.start().restored, 'backup');
  assert.deepEqual(store.todos.list().map((t) => t.task), ['사본에 있는 일']);
  assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('seopai.db.broken-')));
  store.stop();
  fs.writeFileSync(path.join(dir, 'seopai.db'), 'x'.repeat(5000));
  fs.writeFileSync(path.join(dir, 'seopai-backup.db'), 'x'.repeat(5000));
  assert.equal(store.start().restored, 'empty');
  assert.deepEqual(store.todos.list(), []);
});

test('더 새 버전이 쓰던 자료는 열지 않고 그대로 둔다', () => {
  const { dir } = begin();
  store.todos.add([{ task: '하나' }]);
  store.stop();
  const raw = new DatabaseSync(path.join(dir, 'seopai.db'));
  raw.exec(`PRAGMA user_version = ${STEPS.length + 1}`);
  raw.close();
  assert.throws(() => store.start(), /더 새로운 SeopAI/);
  assert.ok(!fs.readdirSync(dir).some((n) => n.includes('broken')));
});

/** company()는 한 번만 읽으므로 새 프로세스에서 본다. env가 없으면 .env 없이 켠다. */
function fresh({ env, saved, code }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seopai-env-'));
  made.push(dir);
  if (env !== undefined) fs.writeFileSync(path.join(dir, '.env'), env);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(saved));
  return JSON.parse(require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const { settings } = require(${JSON.stringify(path.resolve('src/main/store.js'))});
    const { company, missing } = require(${JSON.stringify(path.resolve('src/main/company.js'))});
    console.log(JSON.stringify((() => { ${code} })()));
  `], { env: { ...process.env, SEOPAI_HOME: dir }, encoding: 'utf8' }));
}

test('.env가 있으면 주소는 .env 것만 쓴다', () => {
  const { now, real, problems, git, llm } = fresh({
    env: '\uFEFF# 회사 주소\nSEOPAI_GIT_URL=https://git.example\nSEOPAI_DAOU_URL="https://a.example/login"\nSEOPAI_LLM_URL=https://llm.example.com\nSEOPAI_GEN_URL=\nSEOPAI_OTHER=x\n',
    saved: { practice: true, gitUrl: 'https://my-git.example', genUrl: 'http://my-gen.example' },
    code: `
      const { daouUrl, gitUrl, llmUrl, genUrl } = settings.get();
      return { now: { daouUrl, gitUrl, llmUrl, genUrl }, real: settings.save({ practice: false }).practice, problems: company().problems, git: missing('gitUrl'), llm: missing('llmUrl') };`,
  });
  // 전에 이 PC에 적어 둔 주소가 남아 있어도, .env에서 비운 주소까지 되살아나지 않는다
  assert.deepEqual(now, { daouUrl: 'https://a.example', gitUrl: 'https://git.example', llmUrl: '', genUrl: '' });
  assert.equal(real, false);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /SEOPAI_LLM_URL: .*사내 IP/); // 회사 밖 LLM 주소는 .env에 적어도 안 쓴다
  assert.match(git, /깃 서버 주소.*\.env.*SEOPAI_GIT_URL/);
  assert.match(llm, /SEOPAI_LLM_URL/);
});

test('.env가 없는 PC는 전에 적어 둔 주소를 그대로 쓴다', () => {
  const [daou, git, why] = fresh({
    saved: { practice: false, daouUrl: 'https://a.example' },
    code: `
      const now = settings.save({ seal: '홍' });
      let why = '';
      try { settings.save({ daouUrl: '' }); } catch (err) { why = err.message; }
      return [now.daouUrl, now.gitUrl, why];`,
  });
  assert.deepEqual([daou, git], ['https://a.example', '']);
  assert.match(why, /다우오피스 주소.*SEOPAI_DAOU_URL/);
});

test('회사 주소에는 정해진 이름만 쓴다', () => {
  assert.deepEqual(pick({ SEOPAI_MS_TENANT: 'Company.example', PATH: '/x', SEOPAI_GIT_URL: '' }), { values: { msTenant: 'company.example' }, problems: [] });
});
