'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { iso, toRooms, namedIn, clashes, nearby, closedReason } = require('../src/main/daou/rooms');

const items = [
  { id: '1', assetId: '9', name: '가나홀(대회의실)' },
  { id: '2', assetId: '9', name: '다라룸(소회의실)' },
  { id: '3', assetId: '9', name: '마바룸(중회의실)' },
];
const at = (itemId, date, start, end, more = {}) => ({ itemId, startTime: iso(date, start), endTime: iso(date, end), ...more });
const want = { date: '2026-12-18', start: '15:00', end: '16:00', people: 3 };

test('겹치는 예약만 찬 것으로 본다', () => {
  const { rooms, pick } = toRooms(items, [
    at('2', '2026-12-18', '15:30', '17:00'),
    at('3', '2026-12-18', '14:00', '15:00'), // 딱 붙은 예약은 겹치지 않는다
    at('1', '2026-12-19', '15:00', '16:00'), // 응답에는 다음 날 예약도 섞여 온다
  ], want);
  assert.deepEqual(rooms.map((r) => r.free), [true, false, true]);
  assert.equal(rooms[1].note, '15:30~17:00 사용');
  assert.equal(pick, '9:3');
});

test('종일 예약은 하루를 다 막는다', () => {
  const { rooms } = toRooms(items, [at('1', '2026-12-18', '00:00', '00:00', { allday: true })], want);
  assert.equal(rooms[0].free, false);
});

test('인원에 맞는 크기를 먼저 고른다', () => {
  const pick = (people) => toRooms(items, [], { ...want, people }).pick;
  assert.deepEqual([3, 6, 12, 0].map(pick), ['9:2', '9:3', '9:1', '9:2']);
});

test('예약을 받지 않는 요일과 시간', () => {
  const open = { ableDays: '0111110', startTime: '0900', endTime: '1800' };
  assert.equal(closedReason(open, want), '');
  assert.match(closedReason(open, { ...want, date: '2026-12-19' }), /토요일/);
  assert.match(closedReason(open, { ...want, end: '19:00' }), /18:00/);
  assert.equal(closedReason({ ...open, startTime: '0000', endTime: '2400' }, { ...want, end: '23:59' }), '');
});

test('내 예약과 겹친 다른 예약을 찾는다', () => {
  const list = [at('1', '2026-12-18', '15:30', '16:30'), at('1', '2026-12-18', '15:00', '16:00'), at('1', '2026-12-18', '16:00', '17:00'), at('2', '2026-12-18', '15:00', '16:00')];
  assert.deepEqual(clashes(list, '1', want).map((r) => list.indexOf(r)), [1, 0]);
});

test('다 찼으면 가까운 빈 시간을 준다', () => {
  const one = [items[0]];
  const ctx = { work: { workStart: '09:00', workEnd: '18:00' }, now: 0, openAt: () => one };
  const list = [at('1', '2026-12-18', '14:30', '16:00'), at('1', '2026-12-18', '17:00', '18:00')];
  const near = nearby(list, want, ctx);
  assert.deepEqual(near.map((s) => s.start), ['13:00', '13:30', '16:00']);
  assert.deepEqual([near[2].id, near[2].room], ['9:1', '가나홀']);
  // 이미 지난 시간은 권하지 않는다
  const now = Date.parse(iso('2026-12-18', '13:10'));
  assert.deepEqual(nearby(list, want, { ...ctx, now }).map((s) => s.start), ['13:30', '16:00']);
  assert.deepEqual(nearby([at('1', '2026-12-18', '00:00', '00:00', { allday: true })], want, ctx), []);
});

test('글에서 말한 회의실을 알아본다', () => {
  const list = ['가나홀(B2F-대회의실)', '다라룸 1(B2F-소회의실)', '다라룸 2(B2F-중회의실)', '다라룸 10(3F-소회의실)'].map((name, i) => ({ id: String(i), assetId: '9', name }));
  const ids = (said) => namedIn(list, said).map((i) => i.id).join('');
  assert.equal(ids('금요일 3시 가나홀 잡아줘'), '0');
  assert.equal(ids('다라룸1 내일 3시'), '1');
  assert.deepEqual(namedIn([{ id: '7', assetId: '9', name: 'Focus Room(3F)' }], 'focus room 3시').map((i) => i.id), ['7']);
  assert.equal(ids('다라룸 10 예약'), '3');
  assert.equal(ids('다라룸 아무거나'), '123');
  assert.equal(ids('다라룸 2명 3시'), '123');
  assert.equal(ids('3시 소회의실 3명'), '13');
  assert.equal(ids('금요일 3시 6명 회의실 잡아줘'), '');
});

test('말한 회의실이 비었으면 그 방을, 찼으면 다른 방을 고른다', () => {
  const said = '마바룸 3시';
  assert.deepEqual([toRooms(items, [], { ...want, said }).pick, toRooms(items, [], { ...want, said }).asked], ['9:3', ['9:3']]);
  assert.equal(toRooms(items, [at('3', '2026-12-18', '15:00', '16:00')], { ...want, said }).pick, '9:2');
  // 모델이 고른 방이 있으면 글자보다 그것을 따른다
  assert.deepEqual(toRooms(items, [], { ...want, said, named: [items[0]] }).asked, ['9:1']);
  assert.deepEqual(toRooms(items, [], { ...want, said, named: [] }).asked, []);
});
