'use strict';
// 연습 모드용 가짜 회의실. 실제 다우오피스에는 아무것도 보내지 않는다.
const { toMin, toHhmm } = require('../../shared/when');

const ROOMS = [
  { id: 'A', name: '연습실 A', seats: 4 },
  { id: 'B', name: '연습실 B', seats: 8 },
  { id: 'C', name: '연습실 C', seats: 12 },
  { id: 'D', name: '연습실 D', seats: 20 },
];
const booked = [];

/** 날짜마다 항상 같은 시간이 차 있도록 만든다. */
function fakeBusy(date, index) {
  const seed = [...`${date}${index}`].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const start = 9 * 60 + (seed % 8) * 60;
  return [start, start + 120];
}

function rooms({ date, start, end, people }) {
  const from = toMin(start);
  const to = toMin(end);
  const list = ROOMS.filter((r) => !people || r.seats >= people).map(({ id, name, seats }) => {
    const busy = [fakeBusy(date, ROOMS.findIndex((r) => r.id === id)),
      ...booked.filter((b) => b.roomId === id && b.date === date).map((b) => [toMin(b.start), toMin(b.end)])];
    const clash = busy.find(([a, b]) => to > a && from < b);
    return { id, name, short: name, free: !clash, note: clash ? `${toHhmm(clash[0])}~${toHhmm(clash[1])} 사용` : `${seats}인` };
  });
  return { rooms: list, pick: list.find((r) => r.free)?.id || '' };
}

function book(want) {
  const room = rooms(want).rooms.find((r) => r.id === want.roomId);
  if (!room) throw new Error('회의실을 골라 주세요.');
  if (!room.free) throw new Error(`${room.name}은 그 시간에 이미 차 있어요.`);
  booked.push({ ...want });
  return { room: room.name };
}

module.exports = { rooms, book };
