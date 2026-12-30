'use strict';
/**
 * 다른 사람의 휴가를 달력에 보여 줄 모양으로 바꾼다.
 *
 * 다우오피스 휴가현황(캘린더)에서 관심 캘린더에 추가한 사람만 볼 수 있다. 휴가를 올리면 다우오피스가
 * 그 사람 캘린더에 "홍길동 · 연차", "[완료]연차(홍길동)" 같은 일정을 넣는다.
 * 남의 일정이므로 휴가가 아닌 것은 가져오지 않고, 휴가 종류도 남기지 않는다. 언제 자리를 비우는지만 남긴다.
 * 읽는 방법(read)은 live.js가 준다.
 */
const when = require('../../shared/when');
const { local } = require('./mine');

const BEFORE = 3; // 지난달 몇 개까지 읽을지
const AFTER = 7;
const AT_ONCE = 50; // 한 번에 묻는 사람 수. 주소가 너무 길어지지 않게 한다

const monthStart = (ymd, n) => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);
/** 읽을 기간. 다우오피스는 1년이 넘으면 거절한다. */
const windowOf = (today) => ({ from: monthStart(today, -BEFORE), to: when.addDays(monthStart(today, AFTER + 1), -1) });

const KIND = /^(?:오전|오후)?(?:연차|반차|반반차|시간차|월차|대휴|병가|공가|경조사?|[가-힣]*휴가|[가-힣]*휴직)$/;
/** 이름과 괄호를 빼고 휴가 종류만 남는 제목인지. "휴가 계획 회의" 같은 일정은 휴가가 아니다. */
function isLeave(title, name) {
  if (/취소|반려/.test(title)) return false;
  return KIND.test(title.replaceAll(name, '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/[\s·:-]/g, ''));
}

/** 하루 중 언제 비우는지. 사람마다 근무 시간이 달라서 길이로 가른다. 종일이면 빈 글자 */
function partOf(start, end) {
  const min = when.toMin(end) - when.toMin(start);
  if (min >= 8 * 60) return '';
  const size = min <= 150 ? '반반차' : min >= 210 && min <= 300 ? '반차' : '시간차'; // 점심을 낀 반차는 다섯 시간이다
  return `${start < '12:00' ? '오전' : '오후'} ${size}`;
}

function toAway(e, name) {
  const [from, to] = [local(e.startTime), local(e.endTime)];
  const part = e.timeType === 'allday' ? '' : partOf(from.time, to.time);
  return {
    id: String(e.id), name, date: from.date, endDate: to.date,
    start: part && from.time, end: part && to.time, part, waiting: /결재\s*중/.test(e.summary),
  };
}

/** @returns { people: 볼 수 있는 사람 수, from, to, list: [{ id, name, date, endDate, start, end, part, waiting }] } */
async function away({ today, read }) {
  const follows = await read.follows();
  if (!Array.isArray(follows)) throw new Error('관심 캘린더를 읽지 못했어요.');
  const names = new Map(follows
    .filter((f) => f.state === 'following' && f.calendar?.id && f.calendar.owner?.name && f.calendar.owner.id !== f.follower?.id)
    .map((f) => [String(f.calendar.id), String(f.calendar.owner.name).trim()]));
  const ids = [...names.keys()];
  const { from, to } = windowOf(today);
  const turns = Array.from({ length: Math.ceil(ids.length / AT_ONCE) }, (_, i) => ids.slice(i * AT_ONCE, (i + 1) * AT_ONCE));
  const found = (await Promise.all(turns.map((some) => read.events(some, from, to)))).flat();
  const list = found
    .filter((e) => e?.startTime && e.endTime && names.has(String(e.calendarId)) && isLeave(String(e.summary || ''), names.get(String(e.calendarId))))
    .map((e) => toAway(e, names.get(String(e.calendarId))))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'ko') || a.start.localeCompare(b.start));
  return { people: new Set(follows.filter((f) => names.has(String(f.calendar?.id))).map((f) => f.calendar.owner.id)).size, from, to, list };
}

module.exports = { away, windowOf };
