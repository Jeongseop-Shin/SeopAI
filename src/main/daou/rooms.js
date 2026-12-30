'use strict';
/* 다우오피스가 준 회의실과 예약 목록을 화면에 보여 줄 모양으로 바꾼다. 네트워크는 쓰지 않는다. */
const { toMin, toHhmm } = require('../../shared/when');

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

/** 그 방의 그 시간과 겹치는 예약들. 앞뒤로 딱 붙은 예약은 겹치지 않는다. */
function clashes(reservations, itemId, { date, start, end }) {
  const from = Date.parse(iso(date, start));
  const to = Date.parse(iso(date, end));
  return reservations.filter((r) => String(r.itemId) === String(itemId))
    .filter((r) => { const [a, b] = spanOf(r); return a < to && b > from; })
    .sort((x, y) => spanOf(x)[0] - spanOf(y)[0]);
}
const usedText = (list) => list.slice(0, 2).map(spanOf).map(([a, b]) => `${clock(a)}~${clock(b)} 사용`).join(', ');

const sizeOf = (name) => (/소회의/.test(name) ? 0 : /대회의|대강당/.test(name) ? 2 : 1);

/** 부르는 이름. 가나홀(B2F-대회의실) -> 가나홀 */
const shortName = (name) => name.split('(')[0].trim() || name;
const squash = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
/**
 * 글에서 콕 집어 말한 회의실들. "다라룸 1"은 그 방만, "다라룸"은 다라룸으로 시작하는 방 모두,
 * "소회의실"은 이름에 소회의실이 든 방 모두를 뜻한다.
 */
function namedIn(items, said) {
  // "다라룸 2명"의 2를 방 번호로 읽지 않게 인원과 날짜, 시각은 먼저 뺀다
  const text = squash(String(said || '').replace(/\d+\s*(?:명|인|시|분|월|일|:\d+)/g, ' '));
  const hit = (key) => key.length > 1 && !/^(회의실|미팅룸|회의|미팅)$/.test(key) && text.includes(key);
  const exact = items.filter((i) => hit(squash(shortName(i.name))));
  // "다라룸1"이 "다라룸10"에도 걸리지 않게 가장 길게 맞은 것만 남긴다
  const long = exact.filter((i) => !exact.some((o) => o !== i && squash(shortName(o.name)).length > squash(shortName(i.name)).length && squash(shortName(o.name)).includes(squash(shortName(i.name)))));
  if (long.length) return long;
  const family = items.filter((i) => hit(squash(shortName(i.name)).replace(/\d+$/, '')));
  if (family.length) return family;
  const kind = text.match(/[소중대]회의실/)?.[0];
  return kind ? items.filter((i) => i.name.includes(kind)) : [];
}

/**
 * 회의실마다 그 시간에 비었는지 표시하고, 인원에 맞는 빈 방 하나를 골라 둔다.
 * 이름에 소/중/대회의실이 있으면 4명까지 소, 8명까지 중, 그 위로 대를 먼저 고른다.
 * @param want named는 모델이 고른 방들. 없으면 글에 적힌 이름을 그대로 찾는다.
 */
function toRooms(items, reservations, want) {
  const { people } = want;
  const asked = (want.named || namedIn(items, want.said)).map((i) => `${i.assetId}:${i.id}`);
  const rooms = items.map((item) => {
    const clash = clashes(reservations, item.id, want);
    return { id: `${item.assetId}:${item.id}`, name: item.name, short: shortName(item.name), free: !clash.length, note: usedText(clash) };
  });
  const size = !people || people <= 4 ? 0 : people <= 8 ? 1 : 2;
  const open = rooms.filter((r) => r.free);
  const pick = (open.some((r) => asked.includes(r.id)) ? open.filter((r) => asked.includes(r.id)) : open)
    .sort((a, b) => Math.abs(sizeOf(a.name) - size) - Math.abs(sizeOf(b.name) - size) || sizeOf(b.name) - sizeOf(a.name))[0];
  return { rooms, pick: pick?.id || '', asked };
}

/**
 * 원하는 시간에 빈 방이 하나도 없을 때, 같은 날 가까운 빈 시간을 세 개까지 찾는다.
 * @param work { workStart, workEnd } 이 안에서만 찾는다
 * @param now 지금 시각(ms). 지나간 시간은 빼려고 쓴다
 * @param openAt (want) => 그 시간에 예약을 받는 방들
 */
function nearby(reservations, want, { work, now, openAt }) {
  const size = toMin(want.end) - toMin(want.start);
  const last = Math.max(toMin(work.workEnd), toMin(want.end)) - size;
  const found = [];
  for (let at = Math.min(toMin(work.workStart), toMin(want.start)); at <= last; at += 30) {
    const slot = { ...want, start: toHhmm(at), end: toHhmm(at + size) };
    if (Date.parse(iso(slot.date, slot.start)) < now) continue;
    const { rooms, pick } = toRooms(openAt(slot), reservations, slot);
    if (pick) found.push({ start: slot.start, end: slot.end, id: pick, room: rooms.find((r) => r.id === pick).short });
  }
  const gap = (s) => Math.abs(toMin(s.start) - toMin(want.start));
  return found.sort((a, b) => gap(a) - gap(b)).slice(0, 3).sort((a, b) => toMin(a.start) - toMin(b.start));
}

/**
 * 신청서에 보여 줄 회의실 목록. 찬 방에는 그 방이 비는 가까운 시간(near)을 붙이고,
 * 방이 다 찼으면 아무 방이나 비는 시간도 near에 담는다.
 */
function listRooms(reservations, want, { work, now, openAt }) {
  const out = toRooms(openAt(want), reservations, want);
  const free = (only) => nearby(reservations, want, { work, now, openAt: (slot) => openAt(slot).filter((i) => !only || `${i.assetId}:${i.id}` === only) });
  return { ...out, rooms: out.rooms.map((r) => (r.free ? r : { ...r, near: free(r.id) })), near: out.pick ? [] : free() };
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

module.exports = { iso, toRooms, namedIn, clashes, usedText, nearby, listRooms, closedReason };
