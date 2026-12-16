'use strict';
// 연습 모드용 가짜 회의실. 실제 다우오피스에는 아무것도 보내지 않는다.
const { toMin } = require('../../shared/when');

const ROOMS = [
  { name: '연습실 A', seats: 4 },
  { name: '연습실 B', seats: 8 },
  { name: '연습실 C', seats: 12 },
  { name: '연습실 D', seats: 20 },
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
  return ROOMS.filter((r) => !people || r.seats >= people).map((r) => {
    const busy = [fakeBusy(date, ROOMS.indexOf(r)),
      ...booked.filter((b) => b.room === r.name && b.date === date).map((b) => [toMin(b.start), toMin(b.end)])];
    return { ...r, free: busy.every(([a, b]) => to <= a || from >= b) };
  });
}

function book(fields) {
  const room = rooms(fields).find((r) => r.name === fields.room);
  if (!room) throw new Error('회의실을 골라 주세요.');
  if (!room.free) throw new Error(`${room.name}은 그 시간에 이미 차 있어요.`);
  booked.push({ ...fields });
}

module.exports = { rooms, book };
