'use strict';
let month = ''; // 보고 있는 달의 1일
let calDay = ''; // 달력에서 고른 날
let calView = 'mine'; // mine 내 회의, 마감, 휴가. away 다른 사람의 휴가

const awayDetail = (a) => [a.part || '종일', a.start && a.end && `${a.start}~${a.end}`, a.waiting && '결재 진행 중'].filter(Boolean).join(', ');
/** 칸이 좁아서 오전인지 오후인지까지만 쓰고, 나머지는 마우스를 올리면 보여 준다. */
const awayMark = (a) => ({ kind: `leave slim${a.me ? ' me' : ''}`, text: [a.name, a.start && (a.start < '12:00' ? '오전' : '오후')].filter(Boolean).join(' '), full: `${a.name} ${awayDetail(a)}` });

/** 휴가 일정에 누가 나오는지, 비어 있으면 왜 비었는지 알려 준다. */
function paintAwayNote() {
  const { people, from, to, problem } = S.away;
  const url = S.settings.daouUrl;
  const outOfRange = people && (month < from || month > to);
  const text = !url ? S.settings.missing.daouUrl
    : S.settings.practice ? '연습 모드에서는 다른 사람의 휴가를 가져오지 않아요.'
      : problem || (S.daou.login ? '다우오피스에 로그인하면 다른 사람의 휴가가 보여요.'
        : outOfRange ? `${parts(from)[0]}년 ${parts(from)[1]}월부터 ${parts(to)[0]}년 ${parts(to)[1]}월까지의 휴가만 가져와요.`
          : people ? `나와 관심 캘린더에 추가한 ${people}명의 휴가예요.`
            : S.daou.at ? '다우오피스 휴가현황에서 관심 캘린더에 사람을 추가하면 여기에 휴가가 보여요.' : '휴가를 가져오고 있어요.');
  const canAdd = url && !S.settings.practice && !S.daou.login && !problem && !outOfRange && S.daou.at;
  $('away-note').hidden = calView !== 'away';
  $('away-note').replaceChildren(text, ...(canAdd ? [el('button', { type: 'button', className: 'plain', textContent: '사람 추가', onclick: () => seop.openAway().catch((err) => toast(err.message)) })] : []));
}

function paintCalendar() {
  document.querySelectorAll('#cal-tabs [data-cal]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cal === calView)));
  $('add-day').hidden = calView === 'away';
  month ||= `${S.today.slice(0, 7)}-01`;
  calDay ||= S.today;
  const [y, m] = parts(month);
  $('month-title').textContent = `${y}년 ${m}월`;

  const first = mondayOf(month);
  const last = addDays(`${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, '0')}-01`, -1);
  const weeks = Math.ceil((Math.round((noon(last) - noon(first)) / 864e5) + 1) / 7);

  const heads = [1, 2, 3, 4, 5, 6, 0].map((d) => el('span', { className: 'dow', textContent: WEEK[d] }));
  const cells = Array.from({ length: weeks * 7 }, (_, i) => {
    const date = addDays(first, i);
    const items = calView === 'away' ? awayOn(date).map(awayMark) : itemsOn(date);
    const cell = el('div', {
      className: ['cell', date.slice(0, 7) !== month.slice(0, 7) && 'other', date === S.today && 'today', date === calDay && 'picked', i % 7 > 4 && 'weekend'].filter(Boolean).join(' '),
    },
    el('button', { type: 'button', className: 'num', textContent: parts(date)[2], ariaLabel: `${longDate(date)}, ${items.length}${calView === 'away' ? '명 휴가' : '개'}` }),
    ...items.slice(0, 3).map((x) => {
      const chip = el('span', { className: `mark ${x.kind}`, textContent: x.text, title: x.full || (x.time ? `${x.time} ${x.text}` : x.text) });
      return x.todo ? draggable(chip, x.todo) : chip;
    }),
    items.length > 3 && el('span', { className: 'more', textContent: `${items.length - 3}${calView === 'away' ? '명' : '개'} 더` }));
    cell.onclick = () => { calDay = date; editing = null; paintCalendar(); };
    return droppable(cell, date);
  });
  $('month').replaceChildren(...heads, ...cells);

  $('day-title').textContent = longDate(calDay);
  paintAwayNote();
  if (calView === 'away') {
    const off = awayOn(calDay);
    $('day-list').replaceChildren(...(off.length
      ? off.map((a) => el('p', { className: `plan leave${a.me ? ' me' : ''}` }, a.name, el('small', { textContent: awayDetail(a) })))
      : [el('p', { className: 'empty', textContent: S.away.people ? '이 날은 휴가인 사람이 없어요.' : '아직 보여 줄 휴가가 없어요.' })]));
    return;
  }
  const list = S.todos.filter((t) => t.date === calDay).sort(byTime);
  const booked = itemsOn(calDay).filter((x) => !x.todo);
  $('day-list').replaceChildren(
    ...booked.map((x) => el('p', { className: `plan ${x.kind}` }, x.time && el('b', { textContent: x.end ? `${x.time}~${x.end}` : x.time }), x.text,
      x.where && el('small', { textContent: x.where }))),
    list.length ? sheet(el('ul', {}, ...list.map((t) => todoRow(t, true))))
      : booked.length ? '' : el('p', { className: 'empty', textContent: '이 날은 비어 있어요. 다른 날의 할 일을 끌어다 놓을 수 있어요.' }));
}

/** 다우오피스와 마지막으로 맞춘 때. 로그인이 풀려 있으면 로그인 버튼을 준다. */
function paintFollowed() {
  paintAwayNote();
  const { at, login, problem } = S.daou;
  const real = !S.settings.practice && S.settings.daouUrl;
  const now = new Date(at);
  const text = login ? '다우오피스에 로그인하면 직접 잡은 예약과 휴가도 보여요.'
    : problem || (at ? `${when.formatTime(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`)}에 다우오피스와 맞췄어요` : '');
  for (const node of document.querySelectorAll('.followed')) {
    node.hidden = !real || !text || (node.dataset.only === 'login' && !login);
    node.replaceChildren(el('span', { textContent: text }), ...(login ? [el('button', { type: 'button', className: 'go', textContent: '로그인', onclick: () => seop.login() })] : []));
  }
}

document.querySelectorAll('#cal-tabs [data-cal]').forEach((b) => { b.onclick = () => { calView = b.dataset.cal; editing = null; paintCalendar(); }; });

function turnMonth(n) {
  const [y, m] = parts(month);
  month = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
  paintCalendar();
}
$('month-prev').onclick = () => turnMonth(-1);
$('month-next').onclick = () => turnMonth(1);
$('month-today').onclick = () => { month = ''; calDay = ''; paintCalendar(); };
$('add-day').addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = $('new-day').value.trim();
  if (!text) return;
  $('new-day').value = '';
  await writeTodo(text, calDay);
});
