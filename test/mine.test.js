'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mine = require('../src/main/daou/mine');
const { noteOf } = require('../src/main/daou/leave');

const TODAY = '2026-12-17';
const now = new Date(`${TODAY}T10:00:00`).getTime();
const work = { workStart: '09:00', workEnd: '18:00', lunchStart: '12:00', lunchEnd: '13:00', halfAt: '' };
const missing = () => Promise.reject(Object.assign(new Error('없음'), { status: 404 }));
const broken = () => Promise.reject(new Error('연결 안 됨'));

const row = (id, date, start = '10:30', end = '12:00') => ({
  id, assetId: '9', itemId: '3', itemName: '가나홀(B2F-대회의실)', useRental: false,
  reservedStartTime: `${date}T${start}:00.000+09:00`, reservedEndTime: `${date}T${end}:00.000+09:00`,
});
const detail = (title, allday = false) => ({ allday, properties: [{ content: '8' }, { content: '내부' }, { content: title }] });
const room = (id, date, more = {}) => ({ id, roomId: '9:3', room: '가나홀(B2F-대회의실)', title: '주간 회의', date, endDate: date, start: '10:30', end: '12:00', ...more });
const booked = (id, date, more = {}) => ({ id: `s${id}`, type: 'room', status: 'booked', reservationId: id, fields: { ...room('', date), id: undefined }, ...more });
const rooms = ({ list = [], there = {}, slips = [], before = [], room: ask }) => mine.rooms({
  slips, before: { rooms: before }, today: TODAY, now,
  read: { rooms: async () => list, room: ask || (async (_, id) => there[id] || missing()) },
});

test('다우오피스에서 직접 잡은 예약을 목적과 함께 가져온다', async () => {
  const { kept, patches } = await rooms({ list: [row('1', '2026-12-23'), row('2', '2026-12-24')], there: { 1: detail('주간 회의'), 2: detail('행사', true) } });
  assert.deepEqual(kept.rooms[0], room('1', '2026-12-23'));
  assert.deepEqual([kept.rooms[1].title, kept.rooms[1].start, kept.rooms[1].end], ['행사', '', '']);
  assert.deepEqual(patches, []);
  assert.equal(mine.titleOf({ properties: [{ content: '3명' }, { content: '외부손님미팅' }, { content: '  계약  검토 ' }] }), '계약 검토');
  assert.equal(mine.titleOf({ properties: [{ content: '3' }, { content: '내부미팅' }] }), '');
});

test('그대로인 예약은 다시 묻지 않고, 옮긴 예약은 따라간다', async () => {
  const asked = [];
  const ask = async (_, id) => { asked.push(id); return detail('바뀐 회의'); };
  const before = [room('1', '2026-12-23'), room('2', '2026-12-24')];
  const { kept } = await rooms({ list: [row('1', '2026-12-23'), row('2', '2026-12-24', '14:00', '15:00')], before, room: ask });
  assert.deepEqual(asked, ['2']);
  assert.deepEqual(kept.rooms.map((r) => [r.title, r.start]), [['주간 회의', '10:30'], ['바뀐 회의', '14:00']]);
});

test('취소된 예약은 빼고, 없어졌는지 모르면 남긴다', async () => {
  const before = [room('1', '2026-12-23')];
  const slips = [booked('5', '2026-12-23')];
  const gone = await rooms({ before, slips });
  assert.deepEqual([gone.kept.rooms, gone.patches], [[], [['s5', { status: 'cancelled' }]]]);
  for (const ask of [broken, async () => detail('아직 있음')]) {
    const out = await rooms({ before, slips, room: ask });
    assert.deepEqual([out.kept.rooms, out.patches], [before, []]);
  }
});

test('이미 시작했거나 지난 예약은 목록에 없어도 남기고, 일 년이 지나면 버린다', async () => {
  const before = [room('1', TODAY, { start: '09:30' }), room('2', '2026-12-10'), room('3', '2025-11-10')];
  const { kept, patches } = await rooms({ before, slips: [booked('5', '2026-12-10')] });
  assert.deepEqual(kept.rooms.map((r) => r.id), ['1', '2']);
  assert.deepEqual(patches, []);
});

test('SeopAI로 잡은 예약도 옮긴 대로 고치고, 확인 못 했던 예약은 찾으면 잇는다', async () => {
  const moved = await rooms({ list: [row('5', '2026-12-28', '15:00', '16:00')], there: { 5: detail('주간 회의') }, slips: [booked('5', '2026-12-23')] });
  const { date, start, end, title } = moved.patches[0][1].fields;
  assert.deepEqual([date, start, end, title], ['2026-12-28', '15:00', '16:00', '주간 회의']);

  const unsure = booked('', '2026-12-23', { id: 'u', status: 'unsure' });
  const list = [row('7', '2026-12-23')];
  assert.deepEqual((await rooms({ list, there: { 7: detail('주간 회의') }, slips: [unsure] })).patches, [['u', { status: 'booked', reservationId: '7' }]]);
  assert.deepEqual((await rooms({ list, slips: [{ ...unsure, status: 'practice' }] })).patches, []);
});

test('목록을 못 읽으면 아무것도 고치지 않는다', async () => {
  await assert.rejects(mine.rooms({ slips: [booked('5', '2026-12-23')], before: { rooms: [] }, today: TODAY, now, read: { rooms: async () => null } }), /읽지 못했어요/);
});

// ------------------------------------------------------------------ 휴가

const off = (docId, date, state = 'INPROGRESS', more = {}) => ({ approvalDocsId: docId, title: '연차', startDate: date, endDate: date, approvalStatusType: state, dateList: [{ date, startedAt: null, endedAt: null, isAllDay: true }], ...more });
const held = (docId, date, status = 'sent') => ({ id: docId, docId, kind: '연차', date, endDate: date, status, days: [{ date, start: '', end: '', name: '연차' }] });
const asked = (docId, status = 'sent', date = '2026-12-28') => ({ id: `s${docId}`, type: 'leave', status, docId, fields: { kind: '연차', type: '연차', date, endDate: date, start: '', end: '' } });
const leaves = ({ coming = [], past = [], docs = {}, slips = [], before = [], doc }) => mine.leaves({
  slips, before: { leaves: before }, work, today: TODAY,
  read: { leaves: async () => ({ coming, past }), doc: doc || (async (id) => docs[id] || missing()) },
});

test('직접 낸 휴가를 가져오고 반차는 시간을 이름으로 바꾼다', async () => {
  const half = off('2', '2026-12-03', 'APPROVAL', { dateList: [{ date: '2026-12-03', startedAt: '2026-12-03T05:00:00Z', endedAt: '2026-12-03T09:00:00Z', isAllDay: false }] });
  const { kept, news } = await leaves({ coming: [off('1', '2026-12-28')], past: [half] });
  assert.deepEqual(kept.leaves[0], held('1', '2026-12-28'));
  assert.equal(kept.leaves[1].days[0].start, '14:00');
  assert.equal(kept.leaves[1].days[0].name, '오후 반차');
  assert.deepEqual(news, []);
});

test('승인과 반려를 한 번만 알린다', async () => {
  const yes = await leaves({ coming: [off('1', '2026-12-28', 'APPROVAL')], slips: [asked('1')] });
  assert.deepEqual(yes.patches, [['s1', { status: 'approved' }]]);
  assert.deepEqual(yes.news.map((n) => [n.state, n.fields.date]), [['approved', '2026-12-28']]);
  assert.deepEqual((await leaves({ coming: [off('1', '2026-12-28', 'APPROVAL')], slips: [asked('1', 'approved')], before: yes.kept.leaves })).news, []);

  const no = await leaves({ docs: { 1: { state: 'returned', note: '날짜 확인' } }, slips: [asked('1')], before: [held('1', '2026-12-28')] });
  assert.deepEqual([no.patches, no.news[0].state, no.news[0].note, no.news.length], [[['s1', { status: 'returned', note: '날짜 확인' }]], 'returned', '날짜 확인', 1]);
  assert.deepEqual(no.kept.leaves, []);
});

test('다우오피스에서 직접 낸 휴가의 결과도 알린다', async () => {
  const before = [held('1', '2026-12-28'), held('2', '2026-12-29')];
  const { news, kept } = await leaves({ coming: [off('1', '2026-12-28', 'APPROVAL')], docs: { 2: { state: 'returned', note: '' } }, before });
  assert.deepEqual(news.map((n) => [n.state, n.fields.date, n.fields.type]), [['approved', '2026-12-28', '연차'], ['returned', '2026-12-29', '연차']]);
  assert.deepEqual(kept.leaves.map((l) => l.id), ['1']);
  // 처음 가져왔을 때 이미 승인돼 있던 것은 알리지 않는다
  assert.deepEqual((await leaves({ coming: [off('1', '2026-12-28', 'APPROVAL')] })).news, []);
});

test('모르는 상태는 결재 문서를 보고 판단한다', async () => {
  const coming = [off('1', '2026-12-28', 'SOMETHING')];
  assert.deepEqual((await leaves({ coming, slips: [asked('1')], docs: { 1: { state: 'sent' } } })).news, []);
  const lost = await leaves({ slips: [asked('1')], before: [held('1', '2026-12-28')], doc: broken });
  assert.deepEqual([lost.patches, lost.news], [[], []]);
  const alone = await leaves({ before: [held('1', '2026-12-28')], doc: broken });
  assert.equal(alone.kept.leaves.length, 1);
  assert.deepEqual((await leaves({ coming: [off('1', '2026-12-28', 'RETURN')] })).kept.leaves, []);
});

test('승인된 휴가를 다우오피스에서 취소하면 따라간다', async () => {
  const before = [held('1', '2026-12-28', 'approved')];
  const slips = [asked('1', 'approved')];
  assert.deepEqual((await leaves({ slips, before })).patches, [['s1', { status: 'cancelled' }]]);
  assert.deepEqual((await leaves({ slips })).patches, []); // 목록에 있던 적이 없으면 모르는 일이다
  const full = Array.from({ length: 10 }, (_, i) => off(`9${i}`, '2027-02-01', 'APPROVAL'));
  const cut = await leaves({ slips, before, coming: full });
  assert.deepEqual([cut.patches, cut.kept.leaves.length], [[], 11]);
  assert.deepEqual((await leaves({ slips: [asked('3')] })).patches, [['s3', { status: 'cancelled' }]]); // 문서를 지웠다
});

test('문서 번호 없이 마무리한 신청은 같은 휴가와 잇고, 달력에 두 번 보이지 않는다', async () => {
  const slips = [{ ...asked('', 'done'), id: 'm' }];
  const { patches, kept } = await leaves({ slips, coming: [off('1', '2026-12-28', 'APPROVAL')] });
  assert.deepEqual(patches, [['m', { docId: '1', status: 'approved' }]]);
  const all = { rooms: [room('5', '2026-12-23'), room('6', '2026-12-23')], leaves: [...kept.leaves, held('2', '2026-12-30')] };
  const left = mine.rest(all, [asked('1'), booked('5', '2026-12-23'), booked('6', '2026-12-23', { status: 'cancelled' })]);
  assert.deepEqual([left.rooms.map((r) => r.id), left.leaves.map((l) => l.id)], [['6'], ['2']]);
});

test('반려 의견은 마지막으로 남긴 사람의 것을 쓴다', () => {
  const group = (...activities) => ({ activities });
  const doc = { apprFlow: { activityGroups: [group({ type: 'DRAFT', comment: '부탁드려요', completedAt: '9' }), group({ type: 'APPROVAL', comment: '확인', completedAt: '2026-12-16T16:00' }, { type: 'APPROVAL', comment: '날짜를\n다시 봐 주세요', completedAt: '2026-12-16T17:00' }, { type: 'APPROVAL', comment: '' })] } };
  assert.equal(noteOf(doc), '날짜를 다시 봐 주세요');
  assert.equal(noteOf({}), '');
});
