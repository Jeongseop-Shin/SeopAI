'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWatch, FAST, SLOW } = require('../src/main/ms/watch');
const { readIncoming } = require('../src/main/interpret');

const T0 = Date.parse('2026-12-21T06:00:00Z');
const iso = (min) => new Date(T0 + min * 60000).toISOString();

/** 가짜 Graph와 저장소. 시계는 손으로 돌린다. */
function setup({ chats = {}, mails = [], first = true } = {}) {
  const st = { clock: T0, calls: [], told: [], changed: [], items: [], seen: first ? {} : null, busy: 'active', idCount: 0 };
  const graph = {
    recent: async () => {
      st.calls.push('recent');
      return Object.entries(chats).map(([id, c]) => ({ id, chatType: c.type || 'oneOnOne', last: c.msgs.map((m) => m.createdDateTime).sort().pop() || null }))
        .sort((a, b) => (b.last || '').localeCompare(a.last || ''));
    },
    messages: async (id, since) => {
      st.calls.push(`messages ${id}`);
      return chats[id].msgs.filter((m) => Date.parse(m.lastModifiedDateTime || m.createdDateTime) > Date.parse(since));
    },
    mails: async (since) => {
      st.calls.push('mails');
      return mails.filter((m) => Date.parse(m.receivedDateTime) >= Date.parse(since));
    },
  };
  const inbox = {
    list: () => st.items,
    put: (item) => { st.items = [item, ...st.items.filter((i) => i.id !== item.id)]; },
  };
  const w = createWatch({
    graph,
    me: async () => ({ id: 'me', mail: 'me@x.com' }),
    seen: { get: () => st.seen || {}, save: (s) => { st.seen = JSON.parse(JSON.stringify(s)); } },
    inbox,
    analyze: async (src) => readIncoming(src.text, { base: src.date, ask: null, who: src.who }),
    tell: (what) => st.told.push(what),
    changed: (what) => st.changed.push(what),
    busy: () => st.busy,
    newId: () => `i${++st.idCount}`,
    now: () => st.clock,
  });
  return { st, w, chats, mails };
}
const msg = (id, who, min, content) => ({ id, messageType: 'message', createdDateTime: iso(min), from: { user: { id: who, displayName: who === 'me' ? '나' : '김하나' } }, body: { content } });
const settle = () => new Promise((ok) => setTimeout(ok, 20));

test('처음 켜면 하루치를 읽고, 그다음부터는 바뀐 채팅만 읽는다', async () => {
  const { st, w, chats } = setup({
    chats: {
      a: { msgs: [msg('1', 'u1', -30, '금요일까지 견적서 보내 주세요')] },
      old: { msgs: [msg('2', 'u2', -3000, '이틀 전 얘기')] },
      g: { type: 'group', msgs: [msg('3', 'u3', -10, '그룹: 내일까지 제출')] },
    },
  });
  await w.now();
  await settle();
  assert.equal(st.items.length, 1);
  assert.equal(st.items[0].who, '김하나');
  assert.equal(st.items[0].todos[0].date, '2026-12-25');
  assert.deepEqual(st.calls, ['recent', 'messages a', 'mails']);
  assert.equal(st.told.length, 1); // 한 건이면 바로 알린다

  // 아무 일 없으면 목록 한 번만 묻는다
  st.calls = [];
  st.clock += FAST;
  await w.now();
  assert.deepEqual(st.calls, ['recent', 'mails']); // now()는 메일도 바로 본다

  // 새 글이 오면 그 채팅만
  st.calls = [];
  st.clock += FAST;
  chats.a.msgs.push(msg('4', 'me', 1, '네'));
  await w.now();
  await settle();
  assert.deepEqual(st.calls.filter((c) => c.startsWith('messages')), ['messages a']);
  assert.equal(st.items.length, 1); // 내가 쓴 글뿐이라 새 카드가 없다
});

test('같은 사람이 이어 보내면 처리 안 한 카드에 합쳐서 다시 읽는다', async () => {
  const { st, w, chats } = setup({ chats: { a: { msgs: [msg('1', 'u1', -5, '안녕하세요')] } } });
  await w.now();
  await settle();
  chats.a.msgs.push(msg('2', 'u1', 1, '내일 오후 3시에 회의 가능하세요?'));
  st.clock += FAST;
  await w.now();
  await settle();
  assert.equal(st.items.length, 1);
  assert.equal(st.items[0].count, 2);
  assert.match(st.items[0].text, /안녕하세요\n내일 오후 3시/);
  assert.deepEqual(st.items[0].meeting, { date: '2026-12-22', start: '15:00', end: '16:00' });
  // 다 봤으면 새 카드
  st.items[0].status = 'done';
  chats.a.msgs.push(msg('3', 'u1', 2, '자료도 부탁드려요'));
  st.clock += FAST;
  await w.now();
  await settle();
  assert.equal(st.items.length, 2);
});

test('밀린 게 많으면 하나하나 알리지 않고 다 읽은 뒤 한 번만', async () => {
  const chats = {};
  for (let n = 0; n < 4; n += 1) chats[`c${n}`] = { msgs: [msg(`m${n}`, `u${n}`, -60 + n, `${n}번 자료 부탁드립니다`)] };
  const { st, w } = setup({ chats });
  await w.now();
  await settle();
  assert.equal(st.items.length, 4);
  assert.deepEqual(st.told, [{ many: 4 }]);
});

test('메일: 내가 보낸 것은 빼고, 겹쳐 읽어도 같은 메일은 한 번만', async () => {
  const mail = (id, address, min) => ({ id, subject: '견적', from: { emailAddress: { name: '박두리', address } }, receivedDateTime: iso(min), uniqueBody: { content: '목요일까지 회신 부탁드립니다.' } });
  const { st, w, mails } = setup({ mails: [mail('m1', 'du@x.com', -10), mail('m2', 'me@x.com', -9)] });
  await w.now();
  await settle();
  assert.equal(st.items.length, 1);
  assert.equal(st.items[0].kind, 'mail');
  mails.push(mail('m3', 'du@x.com', 1));
  st.clock += 2 * 60000;
  await w.now();
  await settle();
  assert.deepEqual(st.items.map((i) => i.mailId).sort(), ['m1', 'm3']);
});

test('쓰는 중이면 10초, 자리를 비우면 1분 간격', async () => {
  const { st, w } = setup();
  await w.now();
  assert.equal(w.state().every, FAST);
  st.busy = 'locked';
  await w.now();
  assert.equal(w.state().every, SLOW);
});

test('로그인이 풀리면 멈추고 한 번 알린다', async () => {
  const { st, w } = setup();
  w.start();
  await settle();
  const before = w.state();
  assert.equal(before.running, true);
  // 다음 확인에서 로그인 오류
  const err = Object.assign(new Error('Microsoft 로그인이 풀렸어요.'), { login: true });
  w.stop();
  const broken = createWatch({
    graph: { recent: async () => { throw err; } },
    me: async () => ({ id: 'me' }),
    seen: { get: () => ({}), save: () => {} },
    inbox: { list: () => [], put: () => {} },
    analyze: async () => ({}),
    tell: (what) => st.told.push(what),
    changed: () => {},
    busy: () => 'active',
    newId: () => 'x',
  });
  broken.start();
  await settle();
  assert.equal(broken.state().running, false);
  assert.match(broken.state().problem, /풀렸/);
  assert.deepEqual(st.told.at(-1), { problem: 'Microsoft 로그인이 풀렸어요.' });
});

test('정리하다 꺼졌으면 다음에 켤 때 이어서 정리한다', async () => {
  const { st, w } = setup();
  st.items = [{ id: 'left', kind: 'teams', who: '김하나', text: '내일까지 자료 부탁드려요', date: '2026-12-21', at: iso(-1), count: 1, engine: 'waiting', status: 'new', todos: [] }];
  w.start();
  await settle();
  w.stop();
  assert.equal(st.items[0].engine, 'rule');
  assert.equal(st.items[0].todos[0].date, '2026-12-22');
});

test('받은 메시지 읽기: 모델이 지어낸 날짜는 버린다', async () => {
  const ask = async () => ({
    summary: '견적서 요청',
    todos: [{ task: '견적서 보내기', due_text: '금요일까지' }, { task: '지어낸 일', due_text: '12월 31일' }],
    meeting: { wanted: true, date_text: '다음 달 3일', time_text: '' },
    reply: '네, 확인했습니다.',
  });
  const r = await readIncoming('금요일까지 견적서 부탁드려요. 내일 2시에 잠깐 통화 가능하세요?', { base: '2026-12-21', ask });
  assert.equal(r.todos[0].date, '2026-12-25');
  assert.equal(r.todos[1].date, null);
  // 모델이 적은 날짜가 글에 없으면 글에서 직접 찾는다
  assert.deepEqual(r.meeting, { date: '2026-12-22', start: '14:00', end: '15:00' });
  assert.equal(r.reply, '네, 확인했습니다.');
  assert.equal(r.engine, 'model');
});
