'use strict';
/* 할 일 줄, 고치기, 지우기, 옮기기. 홈 목록과 달력이 같이 쓴다. */
let editing = null; // 고치는 중인 할 일의 id
let weekShift = 0;
let pickedDay = null; // 주간 띠에서 고른 날

function editTodo(id) {
  const todo = S.todos.find((t) => t.id === id);
  if (!todo) return;
  if (pickedDay && pickedDay !== todo.date) pickedDay = null;
  editing = id;
  paintLists();
  document.querySelector('.page:not([hidden]) .edit')?.scrollIntoView({ block: 'nearest' });
}

async function moveTodo(id, date) {
  const before = S.todos.find((t) => t.id === id);
  if (!before || before.date === date) return;
  S.todos = await seop.editTodo(id, { ...before, date });
  paint();
  toast(`${shortDate(date)}로 옮겼어요`, async () => {
    S.todos = await seop.editTodo(id, before);
    paint();
  });
}

async function removeTodos(items, event) {
  S.todos = await seop.removeTodos(items.map((t) => t.id));
  paint();
  toast(items.length > 1 ? `${items.length}개 지웠어요` : '지웠어요', async () => {
    S.todos = await seop.restoreTodos(items);
    paint();
  });
  if (event?.detail === 0) $('toast-undo').focus(); // 키보드로 지웠을 때
}

async function writeTodo(text, date) {
  S.todos = await seop.writeTodo(text, date);
  paint();
}

/** 끌어다 놓으면 그 날로 옮긴다. 키보드로는 고치기에서 날짜를 바꾸면 된다. */
function droppable(node, date) {
  node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('over'); });
  node.addEventListener('dragleave', () => node.classList.remove('over'));
  node.addEventListener('drop', (e) => {
    e.preventDefault();
    node.classList.remove('over');
    moveTodo(e.dataTransfer.getData('text/todo'), date);
  });
  return node;
}
function draggable(node, todo) {
  node.draggable = true;
  node.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/todo', todo.id);
    e.dataTransfer.effectAllowed = 'move';
    node.classList.add('dragging');
  });
  node.addEventListener('dragend', () => node.classList.remove('dragging'));
  return node;
}

/** 날짜별로 묶인 목록에서는 시간만 보여 준다. */
function todoRow(t, onDay = false) {
  if (t.id === editing) return editRow(t);
  const box = el('input', { type: 'checkbox', checked: t.done, ariaLabel: `끝냄: ${t.task}` });
  box.onchange = async () => { S.todos = await seop.setDone(t.id, box.checked); paint(); };
  const late = !t.done && t.date && t.date < S.today;
  const at = onDay ? t.time : whenText(t);
  const text = el('button', { type: 'button', className: 'text', title: '눌러서 고치기' },
    el('span', { textContent: t.task }),
    at && el('small', { className: late ? 'late' : '', textContent: at }));
  text.onclick = () => editTodo(t.id);
  const drop = el('button', { type: 'button', className: 'drop', textContent: '×', title: '지우기', ariaLabel: `지우기: ${t.task}` });
  drop.onclick = (event) => removeTodos([t], event);
  return draggable(el('li', { className: `task${t.done ? ' done' : ''}` }, box, text, drop), t);
}

function editRow(t) {
  const task = el('input', { type: 'text', value: t.task, maxLength: 200, ariaLabel: '할 일' });
  const date = dateField(t.date, '날짜', { optional: true });
  const time = timeField(t.time, '시간', { optional: true });
  const error = el('p', { className: 'error', role: 'alert' });
  const stop = () => { editing = null; paint(); };
  const form = el('form', {}, task,
    el('div', { className: 'edit-foot' }, date.node, time.node, el('span', { className: 'grow' }),
      el('button', { type: 'button', className: 'plain', textContent: '취소', onclick: stop }),
      el('button', { type: 'submit', className: 'go', textContent: '저장' })),
    error);
  form.onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = date.problem() || time.problem();
    if (error.textContent) return;
    try {
      S.todos = await seop.editTodo(t.id, { task: task.value, date: date.value, time: time.value });
      stop();
    } catch (err) { error.textContent = err.message; }
  };
  form.onkeydown = (event) => { if (event.key === 'Escape' && !event.isComposing) stop(); };
  queueMicrotask(() => { if (form.isConnected) task.focus(); });
  return el('li', { className: 'edit' }, form);
}

const byTime = (a, b) => `${a.date || '9'}${a.time || '~'}`.localeCompare(`${b.date || '9'}${b.time || '~'}`);

function paintWeek() {
  const monday = addDays(mondayOf(S.today), weekShift * 7);
  $('week').replaceChildren(...Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    const items = itemsOn(date);
    const tile = el('button', {
      type: 'button',
      className: ['day', date === S.today && 'today', date < S.today && 'past', i > 4 && 'weekend', date === pickedDay && 'picked'].filter(Boolean).join(' '),
      ariaPressed: String(date === pickedDay),
      ariaLabel: `${longDate(date)}, ${items.length}개`,
    },
    el('span', { className: 'day-head' }, el('b', { textContent: parts(date)[2] }), WEEK[(i + 1) % 7]),
    ...items.slice(0, 2).map((x) => el('span', { className: `mark ${x.kind}`, textContent: x.text })),
    items.length > 2 && el('span', { className: 'more', textContent: `${items.length - 2}개 더` }));
    tile.onclick = () => {
      pickedDay = pickedDay === date ? null : date;
      editing = null;
      paintLists();
    };
    return droppable(tile, date);
  }));
  $('week-prev').ariaLabel = '이전 주';
}

function paintTodos() {
  const { today } = S;
  const open = S.todos.filter((t) => !t.done).sort(byTime);
  const done = S.todos.filter((t) => t.done);
  const nodes = [];

  $('list-title').textContent = pickedDay ? longDate(pickedDay) : '할 일';
  $('list-all').hidden = !pickedDay;
  $('new-todo').placeholder = pickedDay ? '이 날 할 일' : '예: 금요일까지 견적서 보내기';

  if (pickedDay) {
    const list = S.todos.filter((t) => t.date === pickedDay).sort(byTime);
    nodes.push(list.length ? el('ul', {}, ...list.map((t) => todoRow(t, true))) : el('p', { className: 'empty', textContent: '이 날은 비어 있어요.' }));
  } else {
    const weekend = addDays(mondayOf(today), 6);
    const groups = [
      ['지났어요', (t) => t.date && t.date < today, 'late'],
      ['오늘', (t) => t.date === today],
      ['이번 주', (t) => t.date > today && t.date <= weekend],
      ['그 뒤', (t) => t.date && t.date > weekend],
      ['날짜 없음', (t) => !t.date],
    ];
    for (const [name, test, cls = ''] of groups) {
      const list = open.filter(test);
      if (list.length) nodes.push(el('h3', { className: cls }, name, el('span', { textContent: list.length })), el('ul', {}, ...list.map((t) => todoRow(t, name === '오늘'))));
    }
    if (!open.length) {
      nodes.push(el('p', { className: 'empty', textContent: done.length ? '남은 일이 없어요. 건물 불도 다 꺼졌어요.' : '할 일을 적으면 건물 창문에 불이 켜져요. 끝낼 때마다 하나씩 꺼져요.' }));
    }
    if (done.length) {
      const wasOpen = $('todos').querySelector('details')?.open;
      nodes.push(el('details', { open: Boolean(wasOpen) },
        el('summary', { textContent: `끝낸 일 ${done.length}개` }),
        el('ul', {}, ...done.map((t) => todoRow(t))),
        el('button', { type: 'button', className: 'plain', textContent: '끝낸 일 지우기', onclick: (e) => removeTodos(done, e) })));
    }
  }
  $('todos').replaceChildren(...nodes);
}

$('week-prev').onclick = () => { weekShift -= 1; paintWeek(); };
$('week-next').onclick = () => { weekShift += 1; paintWeek(); };
$('list-all').onclick = () => { pickedDay = null; paintLists(); };
$('add-todo').addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = $('new-todo').value.trim();
  if (!text) return;
  $('new-todo').value = '';
  await writeTodo(text, pickedDay);
});
