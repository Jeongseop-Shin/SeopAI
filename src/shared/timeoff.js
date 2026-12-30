/**
 * 휴가 시간 계산. 메인 프로세스와 화면이 같이 쓴다.
 *
 * work는 설정값이다: workStart, workEnd, lunchStart, lunchEnd, halfAt('HH:MM' 또는 '').
 * 점심시간은 근무 시간에서 뺀다. 09~18시에 점심 12~13시면 하루는 8시간, 반차는 4시간이다.
 */
const timeoff = (() => {
  'use strict';
  const w = typeof module === 'object' ? require('./when') : when;
  const { toMin, toHhmm } = w;

  /** start~end 중 실제 근무 시간에 걸치는 분. 점심은 뺀다. */
  function minutes(start, end, work) {
    const from = Math.max(toMin(start), toMin(work.workStart));
    const to = Math.min(toMin(end), toMin(work.workEnd));
    if (to <= from) return 0;
    const lunch = work.lunchStart && work.lunchEnd
      ? Math.max(0, Math.min(to, toMin(work.lunchEnd)) - Math.max(from, toMin(work.lunchStart))) : 0;
    return to - from - lunch;
  }
  const fullDay = (work) => minutes(work.workStart, work.workEnd, work);

  /** 오전 반차가 끝나고 오후 반차가 시작하는 시각. 설정에 없으면 근무 시간이 반으로 나뉘는 곳. */
  function halfAt(work) {
    if (work.halfAt) return work.halfAt;
    const half = fullDay(work) / 2;
    for (let m = toMin(work.workStart); m < toMin(work.workEnd); m += 5) {
      if (minutes(work.workStart, toHhmm(m), work) >= half) return toHhmm(m);
    }
    return work.workEnd;
  }

  /** 고른 구간의 시각. day면 하루 전체다. */
  function rangeOf(span, work) {
    if (span === 'am') return { start: work.workStart, end: halfAt(work) };
    if (span === 'pm') return { start: halfAt(work), end: work.workEnd };
    return { start: work.workStart, end: work.workEnd };
  }

  /** 시각에 맞는 구간 이름. 오전이나 오후 반차와 딱 맞지 않으면 time. */
  function spanOf(start, end, work) {
    return ['day', 'am', 'pm'].find((s) => {
      const r = rangeOf(s, work);
      return r.start === start && r.end === end;
    }) || 'time';
  }

  function nameOf(kind, span, start, end, work) {
    if (kind !== '연차' || span === 'day') return kind;
    if (span === 'am') return '오전 반차';
    if (span === 'pm') return '오후 반차';
    return minutes(start, end, work) === fullDay(work) / 4 ? '반반차' : '시간차';
  }

  function weekdays(from, to) {
    let count = 0;
    for (let d = from; d <= to && count < 400; d = w.addDays(d, 1)) if (![0, 6].includes(w.weekday(d))) count += 1;
    return count;
  }

  const hoursText = (min) => [Math.floor(min / 60) && `${Math.floor(min / 60)}시간`, min % 60 && `${min % 60}분`].filter(Boolean).join(' ') || '0분';

  /** "4시간 쉬어요 (0.5일). 오후 2:00에 출근해요." 처럼 신청 내용을 한 줄로 풀어 쓴다. */
  function summary({ date, endDate, span, start, end }, work) {
    if (span === 'day') {
      if (!date) return '';
      const days = weekdays(date, endDate || date);
      if (!days) return '주말이에요.';
      return endDate > date ? `평일만 세면 ${days}일이에요. 공휴일은 따로 빼 주세요.` : '하루 종일 쉬어요.';
    }
    if (!start || !end || end <= start) return '';
    const worked = minutes(start, end, work);
    if (!worked) return '근무 시간 밖이에요.';
    // 반차는 나누는 시각을 옮겨도 하루의 절반으로 센다.
    const min = ['am', 'pm'].includes(spanOf(start, end, work)) ? fullDay(work) / 2 : worked;
    const share = Math.round((min / fullDay(work)) * 100) / 100;
    const back = [];
    if (start <= work.workStart && end < work.workEnd) back.push(`${w.formatTime(end)}에 출근해요.`);
    else if (end >= work.workEnd && start > work.workStart) back.push(`${w.formatTime(start)}에 퇴근해요.`);
    else if (end < work.workEnd) back.push(`${w.formatTime(end)}에 돌아와요.`);
    if (date && !weekdays(date, date)) back.push('주말이에요.');
    return [`${hoursText(min)} 쉬어요 (${share}일).`, ...back].join(' ');
  }

  return { minutes, fullDay, halfAt, rangeOf, spanOf, nameOf, weekdays, hoursText, summary };
})();

if (typeof module === 'object') module.exports = timeoff;
