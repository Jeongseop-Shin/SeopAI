'use strict';
/*
 * 마감 전광판. 오늘 화면의 한 줄과 비서 위 목록이 같은 것을 보여 준다.
 * 일주일 안이면 노랑, 사흘 안이면 빨강, 지났으면 사이렌과 새빨간 칸.
 */
const DUE = { within: 7, near: 3 };
let boardOpen = null; // 사람이 접거나 편 상태. 건드리지 않았으면 대화를 시작할 때 접는다

const daysLeft = (date) => Math.round((noon(date) - noon(S.today)) / 864e5);
function dueSoon() {
  return S.todos.filter((t) => !t.done && t.date && daysLeft(t.date) <= DUE.within).sort(byTime).map((t) => {
    const n = daysLeft(t.date);
    const late = n < 0;
    return {
      todo: t,
      tone: late ? 'due-over' : n <= DUE.near ? 'due-near' : 'due-week',
      label: late ? '🚨' : n === 0 ? '오늘' : n === 1 ? '내일' : `D-${n}`,
      when: late ? `${-n}일 지남` : n < 2 && t.time ? t.time : shortDate(t.date),
    };
  });
}

/** 할 일을 고칠 수 있는 곳으로 간다. */
function openDue(id) {
  if (pageNow() !== 'home') openPage('home');
  pickedDay = null;
  editTodo(id);
}

function paintDueLine(list) {
  const line = $('due-line');
  line.hidden = !list.length;
  if (!list.length) return;
  const tile = (tone, head, text, title, onclick) => el('button', { type: 'button', className: `due ${tone}`, title, onclick },
    el('b', { textContent: head }), el('span', { textContent: text }));
  const toList = () => { pickedDay = null; paintLists(); $('todos').scrollIntoView({ block: 'start' }); };
  const over = list.filter((d) => d.tone === 'due-over');
  // 지난 일이 많아도 오늘과 내일 것이 밀려나지 않게 한 칸으로 묶는다
  const tiles = over.length > 1
    ? [tile('due-over', `🚨 ${over.length}개 지남`, `${over[0].todo.task} 외 ${over.length - 1}개`, over.map((d) => d.todo.task).join('\n'), toList)]
    : [];
  for (const d of over.length > 1 ? list.slice(over.length) : list) {
    tiles.push(tile(d.tone, d.tone === 'due-over' ? `🚨 ${d.when}` : d.label, d.todo.task, `${d.todo.task}, ${whenText(d.todo)}`, () => openDue(d.todo.id)));
  }
  const room = Math.max(2, Math.floor((line.clientWidth - 126) / 112));
  if (tiles.length > room) {
    const hidden = tiles.length - room + 1;
    tiles.splice(room - 1, hidden, tile('due-rest', `+${hidden}`, '더 보기', '', toList));
  }
  $('due-line-count').textContent = list.length;
  $('due-line-items').replaceChildren(...tiles);
}

function paintBoard(list) {
  const board = $('board');
  board.hidden = !list.length;
  if (!list.length) return;
  const open = boardOpen ?? !$('hello').hidden;
  board.classList.toggle('open', open);
  $('board-top').ariaExpanded = String(open);

  const over = list.filter((d) => d.tone === 'due-over');
  const next = list.find((d) => d.tone !== 'due-over');
  $('board-top').replaceChildren(...(open ? [el('b', { textContent: '마감' }), el('i', { textContent: list.length })] : [
    over.length && el('b', { className: 'due-over', textContent: `🚨 ${over.length}` }),
    ...(next ? [el('b', { className: next.tone, textContent: next.label }), el('span', { textContent: next.todo.task })]
      : [el('span', { textContent: over[0].todo.task })]),
    list.length - over.length > 1 && next && el('small', { textContent: `외 ${list.length - over.length - 1}개` }),
  ].filter(Boolean)));
  $('board-items').hidden = !open;
  $('board-items').replaceChildren(...list.map(({ todo, tone, label, when: at }) => {
    const box = el('input', { type: 'checkbox', className: 'tick', ariaLabel: `끝냄: ${todo.task}` });
    box.onchange = async () => {
      S.todos = await seop.setDone(todo.id, true);
      paint();
      toast('끝냈어요', async () => { S.todos = await seop.setDone(todo.id, false); paint(); });
    };
    return el('li', { className: tone }, box,
      el('button', { type: 'button', title: '눌러서 고치기', onclick: () => openDue(todo.id) },
        el('b', { textContent: label }), el('span', { textContent: todo.task }), el('small', { textContent: at })));
  }));
}

function paintDue() {
  const list = dueSoon();
  paintDueLine(list);
  paintBoard(list);
}
$('board-top').onclick = () => { boardOpen = !$('board').classList.contains('open'); paintDue(); };
window.addEventListener('resize', () => paintDueLine(dueSoon()));
