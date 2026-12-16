'use strict';
/* 다우오피스가 준 회의실과 예약 목록을 화면에 보여 줄 모양으로 바꾼다. 네트워크는 쓰지 않는다. */
const pad = (n) => String(n).padStart(2, '0');

/** 다우오피스가 쓰는 시각 표기. 2026-12-18, 15:00 -> 2026-12-18T15:00:00.000+09:00 */
function iso(date, time = '00:00') {
  const off = -new Date(`${date}T${time}:00`).getTimezoneOffset();
  const abs = Math.abs(off);
  return `${date}T${time}:00.000${off < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
const clock = (ms) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;

/** 예약이 차지하는 구간. 종일 예약은 그날 하루를 다 쓴다. */
function spanOf(r) {
  const from = Date.parse(r.startTime);
  const to = Date.parse(r.endTime);
  return r.allday ? [new Date(from).setHours(0, 0, 0, 0), new Date(to).setHours(23, 59, 59, 999)] : [from, to];
}

const sizeOf = (name) => (/소회의/.test(name) ? 0 : /대회의|대강당/.test(name) ? 2 : 1);

/**
 * 회의실마다 그 시간에 비었는지 표시하고, 인원에 맞는 빈 방 하나를 골라 둔다.
 * 이름에 소/중/대회의실이 있으면 4명까지 소, 8명까지 중, 그 위로 대를 먼저 고른다.
 */
function toRooms(items, reservations, { date, start, end, people }) {
  const from = Date.parse(iso(date, start));
  const to = Date.parse(iso(date, end));
  const rooms = items.map((item) => {
    const clash = reservations
      .filter((r) => String(r.itemId) === String(item.id))
      .map(spanOf)
      .filter(([a, b]) => a < to && b > from)
      .sort((x, y) => x[0] - y[0]);
    return {
      id: `${item.assetId}:${item.id}`,
      name: item.name,
      free: !clash.length,
      note: clash.slice(0, 2).map(([a, b]) => `${clock(a)}~${clock(b)} 사용`).join(', '),
    };
  });
  const want = !people || people <= 4 ? 0 : people <= 8 ? 1 : 2;
  const pick = rooms.filter((r) => r.free)
    .sort((a, b) => Math.abs(sizeOf(a.name) - want) - Math.abs(sizeOf(b.name) - want) || sizeOf(b.name) - sizeOf(a.name))[0];
  return { rooms, pick: pick?.id || '' };
}

/** 그 요일, 그 시간에 예약을 받는 곳인지. 안 되면 이유를 준다. */
function closedReason(availability, { date, start, end }) {
  if (!availability) return '';
  const day = new Date(`${date}T12:00:00`).getDay();
  if (availability.ableDays?.[day] === '0') return `${'일월화수목금토'[day]}요일은 회의실 예약을 받지 않아요.`;
  const from = `${availability.startTime || '0000'}`.replace(/^(\d\d)(\d\d)$/, '$1:$2');
  const to = `${availability.endTime || '2400'}`.replace(/^(\d\d)(\d\d)$/, '$1:$2');
  return start < from || end > to ? `회의실은 ${from}~${to}에만 예약할 수 있어요.` : '';
}

module.exports = { iso, toRooms, closedReason };
