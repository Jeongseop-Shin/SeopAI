'use strict';
/**
 * 곧 시작하는 일을 미리 알려 준다.
 * 실제로 잡힌 회의실(다우오피스에서 직접 잡은 것 포함)과, 시각이 적힌 아직 안 끝낸 할 일이 대상이다. 같은 일은 한 번만 알린다.
 */
const when = require('../shared/when');

const at = (date, time) => new Date(`${date}T${time}:00`).getTime(); // 이 PC의 시간대로 읽는다
/** 시각을 바꾸면 새로 알려야 하므로 시각까지 넣어 구분한다. */
const keyOf = (item, date, time) => `${item.id} ${date} ${time}`;

/**
 * 지금 알려야 할 것들
 * @param lead 몇 분 전에 알릴지. 0이면 알리지 않는다
 * @param told 이미 알린 것의 key 목록
 * @param rooms 다우오피스에서 가져온 예약
 * @returns [{ key, title, body, room }] room은 회의실 예약인지
 */
function due({ todos, slips, rooms = [], lead, now, told }) {
  if (!lead) return [];
  const booked = [
    ...slips.filter((s) => s.type === 'room' && s.status === 'booked').map((s) => ({ ...s.fields, id: s.id })),
    ...rooms.filter((r) => r.start), // 종일 예약은 시작하는 시각이 없다
  ].map((r) => ({
    key: keyOf(r, r.date, r.start), start: at(r.date, r.start), name: r.title || '회의', room: true,
    body: `${when.formatTime(r.start)}~${when.formatTime(r.end)}${r.room ? `\n${r.room}` : ''}`,
  }));
  const tasks = todos.filter((t) => !t.done && t.date && t.time).map((t) => ({
    key: keyOf(t, t.date, t.time), start: at(t.date, t.time), name: t.task, body: when.formatTime(t.time),
  }));
  return [...booked, ...tasks]
    // 절전에서 늦게 깨어났으면 남은 시간만큼, 이미 시작했으면 알리지 않는다
    .filter((i) => i.start > now && i.start - now <= lead * 60000 && !told.includes(i.key))
    .sort((a, b) => a.start - b.start)
    .map((i) => ({ key: i.key, title: `${Math.ceil((i.start - now) / 60000)}분 뒤: ${i.name}`, body: i.body, room: Boolean(i.room) }));
}

/** 지난 날짜의 key는 더 필요 없다. */
const prune = (told, today) => told.filter((key) => key.split(' ')[1] >= today);

module.exports = { due, prune };
