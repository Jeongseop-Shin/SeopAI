/**
 * 한국어 날짜·시간 표현을 실제 날짜로 바꾼다.
 * 메인 프로세스는 require로, 화면은 <script>로 같은 파일을 쓴다.
 *
 * 작은 로컬 모델은 "다음 주 금요일이 며칠인지"를 자주 틀린다.
 * 그래서 모델은 표현을 찾기만 하고, 계산은 항상 이 파일이 한다.
 *
 * 날짜는 'YYYY-MM-DD', 시간은 'HH:MM' 문자열로 다룬다.
 */
const when = (() => {
  'use strict';

  const DAY = 86400000;
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

  const toUtc = (ymd) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const fromUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (ymd, n) => fromUtc(toUtc(ymd) + n * DAY);
  const diffDays = (a, b) => Math.round((toUtc(a) - toUtc(b)) / DAY);
  const weekday = (ymd) => new Date(toUtc(ymd)).getUTCDay();
  const pad = (n) => String(n).padStart(2, '0');

  /** 없는 날짜(2월 30일 등)는 null */
  function makeDate(y, m, d) {
    const out = `${y}-${pad(m)}-${pad(d)}`;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    return fromUtc(Date.UTC(y, m - 1, d)) === out ? out : null;
  }

  function today(now = new Date()) {
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  /** 2026-12-18 -> 12월 18일 (금) */
  function formatDate(ymd) {
    const [, m, d] = ymd.split('-').map(Number);
    return `${m}월 ${d}일 (${WEEK[weekday(ymd)]})`;
  }

  // ---------------------------------------------------------------- 숫자말

  const NUM = {
    열두: 12, 열한: 11, 열: 10, 아홉: 9, 여덟: 8, 일곱: 7,
    여섯: 6, 다섯: 5, 네: 4, 세: 3, 두: 2, 한: 1,
  };
  const NUM_RE = new RegExp(
    `(^|[^가-힣]|오전|오후|아침|저녁|밤)(${Object.keys(NUM).join('|')})\\s*(시간|시|명|사람)`,
    'g',
  );
  /** "오후 세시 여섯 명" -> "오후 3시 6명" */
  const normalize = (text) =>
    String(text).replace(NUM_RE, (_, pre, word, unit) => `${pre}${NUM[word]}${unit}`);

  // ---------------------------------------------------------------- 날짜

  /** 연도가 없는 월/일. 두 달 넘게 지난 날짜면 내년으로 본다. */
  function nearestYear(m, d, base) {
    const y = Number(base.slice(0, 4));
    const here = makeDate(y, m, d);
    if (here && diffDays(base, here) > 60) return makeDate(y + 1, m, d);
    return here;
  }

  /** 날짜만 있는 경우("18일"). 지났으면 다음 달로 본다. */
  function nearestMonth(d, base) {
    const [y, m] = base.split('-').map(Number);
    const here = makeDate(y, m, d);
    if (here && here >= base) return here;
    return m === 12 ? makeDate(y + 1, 1, d) : makeDate(y, m + 1, d);
  }

  const mondayOf = (ymd) => addDays(ymd, -((weekday(ymd) + 6) % 7));
  const WEEK_SHIFT = { 이번: 0, 금: 0, 다음: 1, 담: 1, 다다음: 2 };

  // 앞에 있을수록 먼저 맞춰 본다. 구체적인 표현이 위에 온다.
  const DATE_RULES = [
    [/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/g,
      (m) => makeDate(+m[1], +m[2], +m[3])],
    [/(\d{1,2})\s*월\s*(\d{1,2})\s*일?/g,
      (m, base) => nearestYear(+m[1], +m[2], base)],
    [/(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])/g,
      (m, base) => nearestYear(+m[1], +m[2], base)],
    [/(다다음|다음|담|이번)\s*주\s*(?:에\s*)?([월화수목금토일])(?:요일|욜)/g,
      (m, base) => addDays(mondayOf(base), WEEK_SHIFT[m[1]] * 7 + ((WEEK.indexOf(m[2]) + 6) % 7))],
    [/(\d{1,2})\s*일\s*(?:뒤|후)/g, (m, base) => addDays(base, +m[1])],
    [/(?:일주일|1주일?)\s*(?:뒤|후)/g, (_, base) => addDays(base, 7)],
    [/글피/g, (_, base) => addDays(base, 3)],
    [/모레/g, (_, base) => addDays(base, 2)],
    [/내일|낼(?![가-힣])/g, (_, base) => addDays(base, 1)],
    [/오늘|금일/g, (_, base) => base],
    [/명일|익일/g, (_, base) => addDays(base, 1)],
    [/(?<![가-힣])([월화수목금토일])(?:요일|욜)/g, (m, base) => {
      const ahead = (WEEK.indexOf(m[1]) - weekday(base) + 7) % 7;
      return addDays(base, ahead);
    }],
    // "3일간", "3일 이내" 같은 기간 표현은 날짜가 아니다.
    [/(?<![\d월/.-])\s?(\d{1,2})\s*일(?!\s*(?:간|동안|치|이내|안에|전|차|분))(?![가-힣]*요일)/g,
      (m, base) => nearestMonth(+m[1], base)],
    // 주 단위 마감("이번 주까지")은 그 주 금요일로 본다.
    [/(다다음|다음|담|이번|금)\s*주(?:\s*(?:까지|안에|안으로|중|내))/g,
      (m, base) => addDays(mondayOf(base), WEEK_SHIFT[m[1]] * 7 + 4)],
    [/(?:이번\s*달|이달|월)\s*말/g, (_, base) => {
      const [y, m] = base.split('-').map(Number);
      return fromUtc(Date.UTC(y, m, 0));
    }],
  ];

  /** 글 안의 날짜를 나온 순서대로 모두 찾는다. */
  function findDates(text, base) {
    const src = normalize(text);
    const taken = [];
    const free = (a, b) => taken.every((t) => b <= t.start || a >= t.end);
    for (const [re, resolve] of DATE_RULES) {
      for (const m of src.matchAll(re)) {
        const start = m.index;
        const end = start + m[0].length;
        if (!free(start, end)) continue;
        // 없는 날짜("2월 30일")도 자리는 차지해 둔다. 안 그러면 "30일"만 떼어 읽는다.
        taken.push({ start, end, text: m[0].trim(), date: resolve(m, base) });
      }
    }
    return taken.filter((t) => t.date).sort((a, b) => a.start - b.start);
  }

  /** 날짜 하나 또는 기간. "24일부터 26일까지", "12/24~26" 도 읽는다. */
  function parseDates(text, base) {
    const src = normalize(text);
    const dated = src.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?\s*(?:~|부터)\s*(\d{1,2})\s*일(?!\s*(?:간|동안))/);
    // 앞에 숫자나 구분 기호가 붙어 있으면("2026-12-19일") 기간이 아니라 날짜의 일부다.
    const span = src.match(/(?<![\d\-./])(?:(\d{1,2})\s*[월/]\s*)?(\d{1,2})\s*일?\s*(?:~|-|부터)\s*(\d{1,2})\s*일(?!\s*(?:간|동안))/);
    if (dated || span) {
      const start = dated ? makeDate(+dated[1], +dated[2], +dated[3])
        : span[1] ? nearestYear(+span[1], +span[2], base) : nearestMonth(+span[2], base);
      const [y, m] = (start || base).split('-').map(Number);
      const end = makeDate(y, m, +(dated ? dated[4] : span[3]));
      if (start && end && end >= start) return { start, end };
    }
    const found = findDates(src, base);
    if (!found.length) return null;
    const [a, b] = found;
    const between = b ? src.slice(a.end, b.start) : '';
    if (b && /^\s*(?:\([월화수목금토일]\)\s*)?(?:~|-|부터|에서)\s*$/.test(between)) {
      // "다음 주 월요일부터 수요일까지"의 수요일은 시작일 다음에 오는 수요일이다.
      const end = /^[월화수목금토일](?:요일|욜)$/.test(b.text) ? findDates(b.text, a.date)[0].date : b.date;
      if (end > a.date) return { start: a.date, end };
    }
    return { start: a.date, end: a.date };
  }

  // ---------------------------------------------------------------- 시간

  const toMin = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const toHhmm = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

  /** 오전/오후가 없으면 근무 시간으로 본다. 1~7시는 오후, 8~12시는 그대로. */
  function hour24(h, half) {
    if (/오후|저녁|밤/.test(half || '')) return h < 12 ? h + 12 : h;
    if (/오전|아침/.test(half || '')) return h === 12 ? 0 : h;
    return h >= 1 && h <= 7 ? h + 12 : h;
  }

  const CLOCK = '(?:(오전|오후|아침|저녁|밤)\\s*)?(\\d{1,2})(?:\\s*시(?!간)\\s*(?:(반)|(\\d{1,2})\\s*분(?!\\s*(?:동안|간|짜리)))?|:(\\d{2}))';

  /** { start, end } 를 돌려준다. 끝나는 시각이 없으면 길이(기본 60분)로 계산한다. */
  function parseTimes(text, defaultMinutes = 60) {
    const src = normalize(text)
      // "3~4시" -> "3시~4시"
      .replace(/(\d{1,2})\s*(~|-)\s*(\d{1,2})\s*시(?!간)/g, '$1시$2$3시');
    const hits = [...src.matchAll(new RegExp(CLOCK, 'g'))]
      .filter((m) => +m[2] <= 24 && +(m[4] || m[5] || 0) < 60);
    if (!hits.length) return null;

    const read = (m, half) => {
      // 15:00 처럼 쓴 시각은 24시간제 그대로 둔다. 단 "3:00"은 오후로 본다.
      const h = hour24(+m[2], m[1] || half);
      return h * 60 + (m[3] ? 30 : +(m[4] || m[5] || 0));
    };
    const start = read(hits[0]);

    let end = null;
    if (hits[1]) {
      const gap = src.slice(hits[0].index + hits[0][0].length, hits[1].index);
      if (/^\s*(?:~|-|부터|에서)\s*$/.test(gap)) {
        end = read(hits[1], hits[1][1] || hits[0][1]);
        if (end <= start && end + 720 > start) end += 720; // 오전 11시~1시
      }
    }
    if (end === null) {
      const hours = src.match(/(\d{1,2}(?:\.5)?)\s*시간\s*(반)?/);
      const mins = src.match(/(\d{2,3})\s*분\s*(?:동안|간|짜리|정도)/);
      const length = hours ? +hours[1] * 60 + (hours[2] ? 30 : 0) : mins ? +mins[1] : defaultMinutes;
      end = start + length;
    }
    if (end <= start || end > 24 * 60) return null;
    return { start: toHhmm(start), end: toHhmm(end) };
  }

  // ------------------------------------------------------------ 글로 적는 칸

  /**
   * 날짜 칸에 적은 글을 { start, end } 로 읽는다.
   * 문장에서 찾을 때와 달리 "1224", "12.24", "24" 처럼 짧게 적은 것도 날짜로 본다.
   */
  function readDate(text, base) {
    const src = normalize(text).trim();
    const one = (date) => (date ? { start: date, end: date } : null);
    let m = src.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return one(makeDate(+m[1], +m[2], +m[3]));
    m = src.match(/^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\.?$/);
    if (m) return one(makeDate(+m[1], +m[2], +m[3]));
    m = src.match(/^(\d{2})(\d{2})$/);
    if (m) return one(nearestYear(+m[1], +m[2], base));
    m = src.match(/^(\d{1,2})$/);
    if (m) return one(nearestMonth(+m[1], base));
    m = src.match(/^(\d{1,2})\s*[.\-\s]\s*(\d{1,2})\.?$/);
    if (m && +m[1] <= 12) return one(nearestYear(+m[1], +m[2], base));
    // "금", "다음 주 금" 처럼 요일만 짧게 적은 것
    if (/(?:^|주\s*)[월화수목금토일]$/.test(src)) return parseDates(`${src}요일`, base);
    // "24~26" 은 "24~26일" 로 읽는다.
    return parseDates(/(?:~|-|부터).*\d$/.test(src) ? `${src}일` : src, base);
  }

  /**
   * 시간 칸에 적은 글을 'HH:MM' 으로 읽는다. "9", "930", "18:30", "오후 6시 반" 모두 된다.
   * 오전/오후가 없을 때 lean이 'start'면 아침 출근, 'end'면 저녁 퇴근 쪽으로 본다.
   */
  function readTime(text, lean = '') {
    const m = normalize(text).trim()
      .match(/^(오전|오후|아침|저녁|밤)?\s*(\d{1,2})(?:\s*시\s*(?:(반)|(\d{1,2})\s*분?)?|\s*:\s*(\d{2})|(\d{2}))?$/);
    if (!m) return null;
    let h = +m[2];
    const min = m[3] ? 30 : +(m[4] || m[5] || m[6] || 0);
    if (h > 23 || min > 59) return null;
    // "09:00"이나 "18시"처럼 24시간제로 적은 것은 그대로 둔다.
    if (m[1]) h = hour24(h, m[1]);
    else if (h <= 12 && !m[2].startsWith('0')) {
      if (lean === 'start') h = h < 5 ? h + 12 : h;
      else if (lean === 'end') h = h < 12 ? h + 12 : h;
      else h = hour24(h);
    }
    return toHhmm(h * 60 + min);
  }

  /** '18:30' -> '오후 6:30'. 다시 읽어도 같은 시각이 나온다. */
  function formatTime(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${pad(m)}`;
  }

  return {
    WEEK, addDays, diffDays, weekday, makeDate, mondayOf, today, formatDate, formatTime,
    normalize, findDates, parseDates, parseTimes, readDate, readTime, toMin, toHhmm,
  };
})();

if (typeof module === 'object') module.exports = when;
