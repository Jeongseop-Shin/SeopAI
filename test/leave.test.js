'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/main/daou/leave');

const work = { workStart: '09:00', workEnd: '18:00', lunchStart: '12:00', lunchEnd: '13:00', halfAt: '' };
const annual = { name: '연차', unit: 'QUARTER_DAY', dayMin: 480, remain: 480 };
const plan = (f, more = {}) => L.planLeave(
  { span: 'day', start: '', end: '', date: '2026-12-24', endDate: f.date || '2026-12-24', ...f }, work,
  { type: annual, off: new Set(['2026-12-25']), taken: [], today: '2026-12-16', ...more },
);
const person = (userId, extra = {}) => ({ userId, loginId: `id${userId}`, userName: `사람${userId}`, userPosition: '부장', deptName: '팀', type: 'APPROVAL', ...extra });
const doc = (people, status = 'COMPLETE') => ({
  document: { docStatus: status },
  apprFlow: { activityGroups: [{ activities: [person(1, { type: 'DRAFT' })] }, { activities: people }, { activities: [] }] },
});

test('길이를 읽고 쓴다', () => {
  assert.equal(L.minutesOf('1일 4시간', 480), 720);
  assert.equal(L.minutesOf('2시간 30분', 480), 150);
  assert.equal(L.durationText(720, 480), '1일 4시간');
  assert.equal(L.durationText(960, 480), '2일');
});

test('결재선은 신청한 사람을 빼고 순서대로 읽는다', () => {
  const line = L.lineOf(doc([person(7), person(5), person(9)]));
  assert.equal(line.group, 1);
  assert.deepEqual(line.people.map((p) => p.userId), ['7', '5', '9']);
  assert.equal(L.lineOf(doc([])), null);
  assert.notEqual(L.lineKey(line), L.lineKey(L.lineOf(doc([person(5), person(7), person(9)]))));
  assert.notEqual(L.lineKey(line), L.lineKey(L.lineOf(doc([person(7), person(5), person(9, { type: 'AGREEMENT' })]))));
});

test('주말과 공휴일을 뺀다', () => {
  const p = plan({ endDate: '2026-12-29' });
  assert.deepEqual(p.days, ['2026-12-24', '2026-12-28', '2026-12-29']);
  assert.equal(p.total, '3일');
  assert.match(p.warn.join(), /12월 25일.*쉬는 날/);
  assert.match(p.warn.join(), /남은 연차\(1일\)보다 많아요/);
  assert.throws(() => plan({ date: '2026-12-25', endDate: '2026-12-25' }), /공휴일/);
  assert.throws(() => plan({ date: '2026-12-26', endDate: '2026-12-27' }), /주말/);
});

test('반차와 반반차는 정해진 단위로 낸다', () => {
  const part = (span, start, end, more) => plan({ span, start, end }, more);
  assert.deepEqual([part('pm', '14:00', '18:00').unit, part('pm', '14:00', '18:00').total], ['HALF', '4시간']);
  assert.equal(part('time', '16:00', '18:00').unit, 'QUARTER');
  const odd = part('time', '15:30', '18:00');
  assert.deepEqual([odd.unit, odd.total], ['DETAIL', '2시간 30분']);
  assert.match(odd.warn[0], /2시간이라/);
  // 반차 시각을 회사 기준에 맞춰 옮겨도 반차는 반차다
  const moved = L.unitOf({ span: 'pm', start: '12:30', end: '17:30' }, { ...work, workStart: '08:30', workEnd: '17:30', halfAt: '12:30' }, 480);
  assert.deepEqual(moved, { unit: 'HALF', minutes: 240 });
});

test('종류마다 정해진 단위보다 잘게 낼 수 없다', () => {
  const type = (unit) => ({ type: { name: '공가', unit, dayMin: 480, remain: null } });
  assert.throws(() => plan({ span: 'pm', start: '14:00', end: '18:00' }, type('DAY')), /하루 단위/);
  assert.throws(() => plan({ span: 'time', start: '16:00', end: '18:00' }, type('HALF_DAY')), /반차 단위/);
  assert.equal(plan({ span: 'pm', start: '14:00', end: '18:00' }, type('HALF_DAY')).unit, 'HALF');
});

test('이미 낸 휴가와 내년 연차', () => {
  const taken = [{ title: '연차', startDate: '2026-12-24', endDate: '2026-12-24' }];
  assert.match(plan({}, { taken }).warn.join(), /이미 낸 휴가/);
  const next = plan({ date: '2027-01-04', endDate: '2027-01-06' });
  assert.deepEqual([next.warn, next.now, next.later], [[], false, true]);
  assert.deepEqual(L.monthsOf('2026-12-30', '2027-01-02'), [[2026, 12], [2027, 1]]);
});

test('이걸 내면 얼마나 남는지', () => {
  const half = plan({ span: 'pm', start: '14:00', end: '18:00' });
  assert.deepEqual([half.left, half.now, half.later], ['4시간', true, false]);
  assert.equal(plan({}).left, '0일');
  assert.equal(plan({ endDate: '2026-12-28' }).left, ''); // 모자란다
  const across = plan({ date: '2026-12-31', endDate: '2027-01-04' }, { type: { ...annual, until: '2026-12-31' } });
  assert.deepEqual([across.left, across.now, across.later], ['0일', true, true]);
  const none = plan({}, { type: { ...annual, remain: 0 } });
  assert.match(none.warn.join(), /남은 연차\(0일\)보다 많아요/);
});

test('문서 상태', () => {
  assert.deepEqual(['TEMPSAVE', 'INPROGRESS', 'COMPLETE', 'RETURN', 'X'].map((s) => L.stateOf(doc([], s))), ['handed', 'sent', 'approved', 'returned', null]);
});
