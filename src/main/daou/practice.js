'use strict';
// 연습 모드용 가짜 회의실. 실제 다우오피스에는 아무것도 보내지 않는다.
const { toHhmm } = require('../../shared/when');
const { iso, toRooms, listRooms } = require('./rooms');

const ROOMS = [['A', 4], ['B', 8], ['C', 12], ['D', 20]].map(([id, seats]) => ({ id, seats, assetId: '연습', name: `연습실 ${id}(${seats}인)` }));
const booked = [];

/** 날짜마다 항상 같은 두 시간이 차 있도록 만든다. */
function busyOn(date) {
  const fake = ROOMS.map(({ id }, index) => {
    const seed = [...`${date}${index}`].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
    const from = (9 + (seed % 8)) * 60;
    return { itemId: id, startTime: iso(date, toHhmm(from)), endTime: iso(date, toHhmm(from + 120)) };
  });
  return [...fake, ...booked.map((b) => ({ itemId: b.roomId.split(':')[1], startTime: iso(b.date, b.start), endTime: iso(b.date, b.end) }))];
}
const bigEnough = ({ people }) => ROOMS.filter((r) => !people || r.seats >= people);

const rooms = async (want, work, choose) => listRooms(busyOn(want.date), { ...want, named: await choose?.(ROOMS, want.said) }, { work, now: 0, openAt: bigEnough });

function book(want) {
  const room = toRooms(ROOMS, busyOn(want.date), want).rooms.find((r) => r.id === want.roomId);
  if (!room) throw new Error('회의실을 골라 주세요.');
  if (!room.free) throw new Error(`방금 다른 예약이 들어왔어요. (${room.note})`);
  booked.push({ ...want });
  return { room: room.short };
}

module.exports = { rooms, book };
