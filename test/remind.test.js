'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { due, prune } = require('../src/main/remind');

const time = (t, d = '2026-12-18') => new Date(`${d}T${t}`).getTime();
const room = (extra = {}, fields = {}) => ({ id: 'r', type: 'room', status: 'booked', fields: { date: '2026-12-18', start: '15:00', end: '16:00', title: '주간 회의', room: '가나홀', ...fields }, ...extra });
const todo = (extra = {}) => ({ id: 't', task: '견적서 보내기', date: '2026-12-18', time: '15:00', done: false, ...extra });
const run = (now, more = {}) => due({ todos: [], slips: [room()], lead: 10, told: [], now: time(now), ...more });

test('10분 전에 한 번만 알린다', () => {
  assert.deepEqual(run('14:49:59'), []);
  const [hit] = run('14:50:00');
  assert.equal(hit.title, '10분 뒤: 주간 회의');
  assert.match(hit.body, /오후 3:00~오후 4:00\n가나홀/);
  assert.deepEqual(run('14:51:00', { told: [hit.key] }), []);
});

test('늦게 깨어나면 남은 시간으로, 시작했으면 알리지 않는다', () => {
  assert.equal(run('14:56:30')[0].title, '4분 뒤: 주간 회의');
  assert.deepEqual(run('15:00:00'), []);
  assert.deepEqual(due({ todos: [], slips: [room()], lead: 10, told: [], now: time('14:55:00', '2026-12-17') }), []);
});

test('실제로 잡힌 것과 시각이 있는 할 일만', () => {
  for (const status of ['practice', 'cancelled', 'unsure']) assert.deepEqual(run('14:55:00', { slips: [room({ status })] }), []);
  assert.deepEqual(run('14:55:00', { slips: [{ id: 'l', type: 'leave', status: 'sent', fields: { date: '2026-12-18', start: '15:00' } }] }), []);
  const list = (t) => run('14:55:00', { slips: [], todos: [t] });
  assert.equal(list(todo())[0].title, '5분 뒤: 견적서 보내기');
  assert.deepEqual([list(todo({ done: true })), list(todo({ time: null })), list(todo({ date: null }))], [[], [], []]);
});

test('다우오피스에서 가져온 예약도 알리고, 종일 예약은 알리지 않는다', () => {
  const own = { id: '77', date: '2026-12-18', start: '15:00', end: '16:30', title: '', room: '다라룸' };
  const [hit, ...more] = run('14:50:00', { slips: [], rooms: [own, { ...own, id: '78', start: '', end: '' }] });
  assert.deepEqual([hit.title, hit.body, hit.room, more], ['10분 뒤: 회의', '오후 3:00~오후 4:30\n다라룸', true, []]);
});

test('시각을 바꾸면 다시 알리고, 끄면 알리지 않는다', () => {
  const [first] = run('14:55:00');
  const moved = due({ todos: [], slips: [room({}, { start: '15:30' })], lead: 10, told: [first.key], now: time('15:20:00') });
  assert.equal(moved.length, 1);
  assert.deepEqual(run('14:55:00', { lead: 0 }), []);
  assert.deepEqual(prune(['a 2026-12-17 09:00', 'b 2026-12-18 09:00'], '2026-12-18'), ['b 2026-12-18 09:00']);
});
