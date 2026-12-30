'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { away, windowOf } = require('../src/main/daou/away');

const TODAY = '2026-12-30';
const ME = '900';
const follow = (id, name, more = {}) => ({ state: 'following', follower: { id: ME, name: '나' }, calendar: { id, name: '내 일정', owner: { id: `u${id}`, name } }, ...more });
const event = (id, calendarId, summary, date, { start, end, endDate = date } = {}) => ({
  id, calendarId, summary, timeType: start ? 'timed' : 'allday',
  startTime: `${date}T${start || '00:00'}:00.000+09:00`, endTime: `${endDate}T${end || '23:59'}:00.000+09:00`,
});
const read = (follows, events, asked = []) => ({
  follows: async () => follows,
  events: async (ids, from, to) => { asked.push({ ids, from, to }); return events.filter((e) => ids.includes(e.calendarId)); },
});

test('관심 캘린더에 추가한 사람의 휴가를 이름과 시간만 남겨 가져온다', async () => {
  const out = await away({ today: TODAY, read: read([follow('1', '홍길동'), follow('2', '김하나')], [
    event('a', '1', '홍길동 · 연차', '2026-12-31'),
    event('b', '2', '김하나 · 연차', '2026-12-31', { start: '13:30', end: '17:30' }),
    event('c', '2', '김하나 · 오전 반반차', '2027-01-04', { start: '08:30', end: '10:30' }),
    event('d', '1', '홍길동 · 연차(결재중)', '2027-01-05', { start: '14:30', end: '17:30' }),
  ]) });
  assert.equal(out.people, 2);
  assert.deepEqual(out.list, [
    { id: 'b', name: '김하나', date: '2026-12-31', endDate: '2026-12-31', start: '13:30', end: '17:30', part: '오후 반차', waiting: false },
    { id: 'a', name: '홍길동', date: '2026-12-31', endDate: '2026-12-31', start: '', end: '', part: '', waiting: false },
    { id: 'c', name: '김하나', date: '2027-01-04', endDate: '2027-01-04', start: '08:30', end: '10:30', part: '오전 반반차', waiting: false },
    { id: 'd', name: '홍길동', date: '2027-01-05', endDate: '2027-01-05', start: '14:30', end: '17:30', part: '오후 시간차', waiting: true },
  ]);
});

test('휴가 종류는 남기지 않고, 휴가가 아닌 일정과 취소된 휴가는 가져오지 않는다', async () => {
  const leaves = ['홍길동 · 병가', '홍길동 ·  공가', '홍길동 · 경조사', '[완료]연차(홍길동)', '여름휴가', '홍길동 · 육아휴직'];
  const others = ['휴가 계획 회의', '병원 예약', '연차 촉진 안내 메일', '홍길동 생일', '[취소]연차(홍길동)', '홍길동 · 연차(반려)', ''];
  const events = [...leaves, ...others].map((title, i) => event(String(i), '1', title, '2026-12-31', { endDate: '2026-12-31' }));
  const { list } = await away({ today: TODAY, read: read([follow('1', '홍길동')], events) });
  assert.deepEqual(list.map((l) => l.id), ['0', '1', '2', '3', '4', '5']);
  assert.ok(!/병가|공가|경조|육아|여름/.test(JSON.stringify(list)));
});

test('하루 근무를 시간으로 적은 휴가는 종일로 본다', async () => {
  const { list } = await away({ today: TODAY, read: read([follow('1', '홍길동')], [
    event('a', '1', '연차', '2026-12-31', { start: '08:30', end: '17:30' }), event('b', '1', '연차', '2027-01-04', { start: '08:30', end: '13:30' }),
  ]) });
  assert.deepEqual(list.map((l) => [l.part, l.start]), [['', ''], ['오전 반차', '08:30']]);
});

test('나와, 아직 승인받지 못한 관심 캘린더는 빼고, 한 명도 없으면 일정을 묻지 않는다', async () => {
  const asked = [];
  const mine = follow('3', '나'); mine.calendar.owner.id = ME;
  const out = await away({ today: TODAY, read: read([mine, follow('4', '박두리', { state: 'waiting' })], [], asked) });
  assert.deepEqual([out.people, out.list, asked], [0, [], []]);
  await assert.rejects(away({ today: TODAY, read: { follows: async () => null } }), /읽지 못했어요/);
});

test('다우오피스가 한 번에 주는 1년을 넘기지 않게 묻고, 사람이 많으면 나눠 묻는다', async () => {
  assert.deepEqual(windowOf(TODAY), { from: '2026-09-01', to: '2027-07-31' });
  assert.deepEqual(windowOf('2028-03-31'), { from: '2027-12-01', to: '2028-10-31' });
  const asked = [];
  const many = Array.from({ length: 60 }, (_, i) => follow(String(i), `사람${i}`));
  const out = await away({ today: TODAY, read: read(many, [event('a', '59', '연차', '2026-12-31')], asked) });
  assert.deepEqual([asked.length, asked.flatMap((a) => a.ids).length, asked[0].from, out.people, out.list.length], [2, 60, '2026-09-01', 60, 1]);
});
