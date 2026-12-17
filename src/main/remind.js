'use strict';
/**
 * 곧 시작하는 일을 미리 알려 준다.
 * 실제로 잡힌 회의실과, 시각이 적힌 아직 안 끝낸 할 일이 대상이다. 같은 일은 한 번만 알린다.
 */
const when = require('../shared/when');

const at = (date, time) => new Date(`${date}T${time}:00`).getTime(); // 이 PC의 시간대로 읽는다
/** 시각을 바꾸면 새로 알려야 하므로 시각까지 넣어 구분한다. */
const keyOf = (item, date, time) => `${item.id} ${date} ${time}`;

/**
 * 지금 알려야 할 것들
 * @param lead 몇 분 전에 알릴지. 0이면 알리지 않는다
 * @param told 이미 알린 것의 key 목록
 * @returns [{ key, title, body }]
 */
function due({ todos, slips, lead, now, told }) {
  if (!lead) return [];
  const rooms = slips.filter((s) => s.type === 'room' && s.status === 'booked').map((s) => ({
    key: keyOf(s, s.fields.date, s.fields.start),
    start: at(s.fields.date, s.fields.start),
    name: s.fields.title || '회의',
    body: `${when.formatTime(s.fields.start)}~${when.formatTime(s.fields.end)}${s.fields.room ? `\n${s.fields.room}` : ''}`,
  }));
  const tasks = todos.filter((t) => !t.done && t.date && t.time).map((t) => ({
    key: keyOf(t, t.date, t.time), start: at(t.date, t.time), name: t.task, body: when.formatTime(t.time),
  }));
  return [...rooms, ...tasks]
    // 절전에서 늦게 깨어났으면 남은 시간만큼, 이미 시작했으면 알리지 않는다
    .filter((i) => i.start > now && i.start - now <= lead * 60000 && !told.includes(i.key))
    .sort((a, b) => a.start - b.start)
    .map((i) => ({ key: i.key, title: `${Math.ceil((i.start - now) / 60000)}분 뒤: ${i.name}`, body: i.body }));
}

/** 지난 날짜의 key는 더 필요 없다. */
const prune = (told, today) => told.filter((key) => key.split(' ')[1] >= today);

module.exports = { due, prune };
