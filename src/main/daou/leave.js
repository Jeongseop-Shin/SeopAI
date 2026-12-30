'use strict';
/**
 * 다우오피스에서 읽은 휴가 정보를 신청서에 맞게 정리한다. 화면이나 네트워크는 건드리지 않는다.
 */
const when = require('../../shared/when');
const timeoff = require('../../shared/timeoff');

/** 휴가 종류마다 정해진 최소 신청 단위 */
const UNITS = { DAY: 1, HALF_DAY: 2, QUARTER_DAY: 4 };

/** "1일 4시간", "2시간 30분"을 분으로. 하루는 dayMin분이다. */
function minutesOf(text, dayMin) {
  const n = (unit) => Number(String(text).match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unit}`))?.[1] || 0);
  return n('일') * dayMin + n('시간') * 60 + n('분');
}
/** 분을 "1일 4시간"으로 */
function durationText(min, dayMin) {
  const days = Math.floor(min / dayMin);
  const rest = min % dayMin;
  return [days && `${days}일`, rest && timeoff.hoursText(rest)].filter(Boolean).join(' ') || '0일';
}

/**
 * 결재 문서의 결재선. group은 승인 칸의 순서(0은 신청한 사람)다.
 * 결재한 사람이 없으면 null.
 */
function lineOf(doc) {
  const groups = doc?.apprFlow?.activityGroups || [];
  const group = groups.findIndex((g, i) => i > 0 && (g.activities || []).some((a) => a.userId));
  if (group < 0) return null;
  return {
    group,
    people: groups[group].activities.filter((a) => a.userId).map((a) => ({
      userId: String(a.userId), loginId: a.loginId, name: a.userName,
      title: a.userPosition || a.userDuty || '', dept: a.deptName || '', type: a.type || 'APPROVAL',
    })),
  };
}
/** 같은 사람이 같은 순서와 같은 역할로 들어 있는지 비교할 때 쓴다. */
const lineKey = (line) => (line ? line.people.map((p) => `${p.userId}:${p.type}`).join(' ') : '');

/** 신청할 날짜들. 주말과 공휴일은 뺀다. off는 다우오피스 달력이 쉬는 날로 표시한 날이다. */
function workdays(from, to, off) {
  const days = [];
  const holidays = [];
  for (let d = from; d <= to && days.length + holidays.length < 60; d = when.addDays(d, 1)) {
    if ([0, 6].includes(when.weekday(d))) continue;
    (off.has(d) ? holidays : days).push(d);
  }
  return { days, holidays };
}
/** 기간에 걸친 달들. [[2026, 12], [2027, 1]] */
function monthsOf(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ly, lm] = to.split('-').map(Number);
  while ((y < ly || (y === ly && m <= lm)) && out.length < 4) {
    out.push([y, m]);
    m += 1;
    if (m > 12) { y += 1; m = 1; }
  }
  return out;
}

/**
 * 신청서를 다우오피스 양식의 단위로 바꾼다.
 * 반차와 반반차는 시각과 상관없이 하루의 절반, 4분의 1로 센다.
 */
function unitOf(f, work, dayMin) {
  if (f.span === 'day') return { unit: 'ALL_DAY', minutes: dayMin };
  const full = timeoff.fullDay(work);
  const min = timeoff.minutes(f.start, f.end, work);
  if (f.span === 'am' || f.span === 'pm' || min === full / 2) return { unit: 'HALF', minutes: dayMin / 2 };
  if (min === full / 4) return { unit: 'QUARTER', minutes: dayMin / 4 };
  return { unit: 'DETAIL', minutes: min };
}

/**
 * 실제로 신청될 내용. 신청할 수 없으면 오류를 던진다.
 * @param type { name, unit, dayMin, remain, until } 고른 휴가 종류. remain은 남은 분(모르면 null), until은 그걸 쓸 수 있는 마지막 날
 * @param off 쉬는 날 Set
 * @param taken 이미 낸 휴가 [{ title, startDate, endDate }]
 */
function planLeave(f, work, { type, off, taken, today }) {
  const { days, holidays } = workdays(f.date, f.endDate, off);
  if (!days.length) throw new Error(holidays.length ? '공휴일이에요.' : '주말이에요.');
  const { unit, minutes } = unitOf(f, work, type.dayMin);
  const parts = UNITS[type.unit] || 4;
  if (unit !== 'ALL_DAY' && parts === 1) throw new Error(`${type.name} 신청은 하루 단위로만 돼요.`);
  if (!['ALL_DAY', 'HALF'].includes(unit) && parts === 2) throw new Error(`${type.name} 신청은 반차 단위까지만 돼요.`);

  const total = minutes * days.length;
  const warn = [];
  if (unit === 'DETAIL') warn.push(`회사 신청 단위가 ${timeoff.hoursText(type.dayMin / parts)}이라 다우오피스에서 안 받을 수 있어요.`);
  if (holidays.length) warn.push(`${holidays.map((d) => when.formatDate(d)).join(', ')}은 쉬는 날이라 뺐어요.`);
  // 내년 날짜는 내년 연차에서 나가므로 지금 남은 것에서 빼지 않는다.
  const until = type.until || `${today.slice(0, 4)}-12-31`;
  const now = days.filter((d) => d <= until).length;
  const left = type.remain == null ? null : type.remain - now * minutes;
  if (left != null && now && left < 0) warn.push(`남은 ${type.name}(${durationText(type.remain, type.dayMin)})보다 많아요.`);
  const same = taken.find((t) => days.some((d) => t.startDate <= d && d <= t.endDate));
  if (same) warn.push(`${when.formatDate(days.find((d) => same.startDate <= d && d <= same.endDate))}에 이미 낸 휴가가 있어요.`);
  return {
    days, unit, minutes: total, total: durationText(total, type.dayMin), warn,
    left: left == null || left < 0 ? '' : durationText(left, type.dayMin), // 이걸 내면 남는 양
    now: now > 0, later: now < days.length, // 지금 연차에서 나가는 날, 다음 연차에서 나가는 날이 있는지
  };
}

/** 결재 문서의 상태를 신청함 상태로. 모르는 상태는 null */
const STATES = { TEMPSAVE: 'handed', INPROGRESS: 'sent', COMPLETE: 'approved', RETURN: 'returned' };
const stateOf = (doc) => STATES[doc?.document?.docStatus] || null;
/** 결재한 사람이 마지막으로 남긴 의견 */
const noteOf = (doc) => (doc?.apprFlow?.activityGroups || []).flatMap((g) => g.activities || [])
  .filter((a) => a.type !== 'DRAFT' && String(a.comment || '').trim())
  .sort((a, b) => String(a.completedAt || '').localeCompare(String(b.completedAt || '')))
  .pop()?.comment.replace(/\s+/g, ' ').trim().slice(0, 120) || '';

module.exports = { minutesOf, durationText, lineOf, lineKey, workdays, monthsOf, unitOf, planLeave, stateOf, noteOf };
