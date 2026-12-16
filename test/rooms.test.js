'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { iso, toRooms, closedReason } = require('../src/main/daou/rooms');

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
