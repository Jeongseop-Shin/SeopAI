'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const off = require('../src/shared/timeoff');

const work = { workStart: '09:00', workEnd: '18:00', lunchStart: '12:00', lunchEnd: '13:00', halfAt: '' };

test('점심을 빼고 센다', () => {
  assert.equal(off.fullDay(work), 480);
  assert.equal(off.minutes('10:00', '15:00', work), 240);
  assert.equal(off.minutes('12:00', '13:00', work), 0);
  assert.equal(off.minutes('07:00', '10:00', work), 60);
  assert.equal(off.minutes('09:00', '18:00', { ...work, lunchStart: '', lunchEnd: '' }), 540);
});

test('반차는 근무 시간을 반으로 나눈다', () => {
  assert.equal(off.halfAt(work), '14:00');
  assert.equal(off.halfAt({ ...work, workStart: '10:00', workEnd: '19:00' }), '15:00');
  assert.equal(off.halfAt({ ...work, halfAt: '13:00' }), '13:00');
  assert.equal(off.spanOf('14:00', '18:00', work), 'pm');
  assert.equal(off.spanOf('14:00', '17:00', work), 'time');
});

test('이름과 설명', () => {
  assert.equal(off.nameOf('연차', 'time', '16:00', '18:00', work), '반반차');
  assert.equal(off.nameOf('연차', 'time', '15:00', '18:00', work), '시간차');
  assert.equal(off.nameOf('병가', 'am', '09:00', '14:00', work), '병가');
  const say = (f) => off.summary({ date: '2026-12-24', endDate: '2026-12-24', span: 'time', ...f }, work);
  assert.equal(say({ start: '09:00', end: '14:00' }), '4시간 쉬어요 (0.5일). 오후 2:00에 출근해요.');
  assert.equal(say({ start: '16:30', end: '18:00' }), '1시간 30분 쉬어요 (0.19일). 오후 4:30에 퇴근해요.');
  assert.equal(say({ start: '10:00', end: '12:00' }), '2시간 쉬어요 (0.25일). 오후 12:00에 돌아와요.');
  assert.equal(say({ span: 'day', endDate: '2026-12-28' }), '평일만 세면 3일이에요. 공휴일은 따로 빼 주세요.');
  assert.equal(say({ span: 'day', date: '2026-12-26', endDate: '2026-12-27' }), '주말이에요.');
});
