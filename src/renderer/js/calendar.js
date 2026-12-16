'use strict';
let month = ''; // 보고 있는 달의 1일
let calDay = ''; // 달력에서 고른 날

function paintCalendar() {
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
    const items = itemsOn(date);
    const cell = el('div', {
      className: ['cell', date.slice(0, 7) !== month.slice(0, 7) && 'other', date === S.today && 'today', date === calDay && 'picked', i % 7 > 4 && 'weekend'].filter(Boolean).join(' '),
    },
    el('button', { type: 'button', className: 'num', textContent: parts(date)[2], ariaLabel: `${longDate(date)}, ${items.length}개` }),
    ...items.slice(0, 3).map((x) => {
      const chip = el('span', { className: `mark ${x.kind}`, textContent: x.text, title: x.time ? `${x.time} ${x.text}` : x.text });
      return x.todo ? draggable(chip, x.todo) : chip;
    }),
    items.length > 3 && el('span', { className: 'more', textContent: `${items.length - 3}개 더` }));
    cell.onclick = () => { calDay = date; editing = null; paintCalendar(); };
    return droppable(cell, date);
  });
  $('month').replaceChildren(...heads, ...cells);

  $('day-title').textContent = longDate(calDay);
  const list = S.todos.filter((t) => t.date === calDay).sort(byTime);
  const booked = itemsOn(calDay).filter((x) => !x.todo);
  $('day-list').replaceChildren(
    ...booked.map((x) => el('p', { className: `booked ${x.kind}` }, x.time && el('b', { textContent: x.time }), x.text)),
    list.length ? el('ul', {}, ...list.map((t) => todoRow(t, true)))
      : booked.length ? '' : el('p', { className: 'empty', textContent: '이 날은 비어 있어요. 다른 날의 할 일을 끌어다 놓을 수 있어요.' }));
}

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
