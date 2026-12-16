'use strict';
/* global seop */
const $ = (id) => document.getElementById(id);
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

let state = null;

/** 글자는 모두 textContent로 넣는다. 받은 메시지에 섞인 HTML이 실행되지 않게 하기 위해서다. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}
const dayOf = (ymd) => WEEK[new Date(`${ymd}T12:00:00Z`).getUTCDay()];
const shortDate = (ymd) => {
  const [, m, d] = ymd.split('-').map(Number);
  return `${m}/${d} (${dayOf(ymd)})`;
};
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

function say(...nodes) {
  $('blank').hidden = true;
  $('log').append(...nodes);
  $('log').scrollTop = $('log').scrollHeight;
}
const mine = (text) => el('div', { className: 'mine' }, el('p', { textContent: text }));
const reply = (text) => el('p', { className: 'reply', textContent: text });

function daouButton() {
  const button = el('button', { type: 'button', textContent: '다우오피스 열기' });
  button.onclick = async () => {
    button.disabled = true;
    try { await seop.openDaou(); } catch (err) { say(reply(err.message)); }
    button.disabled = false;
  };
  return button;
}

// ------------------------------------------------------------------ 신청서

const row = (label, ...fields) => el('div', { className: 'row' }, el('span', { textContent: label }), el('div', {}, ...fields));

function dateInput(value, label) {
  const input = el('input', { type: 'date', value, ariaLabel: label });
  const day = el('span', { className: 'day' });
  const paint = () => {
    day.textContent = input.value ? `${dayOf(input.value)}요일` : '';
    input.classList.toggle('missing', !input.value);
  };
  input.addEventListener('input', paint);
  paint();
  return { input, day };
}
function timeInput(value, label) {
  const input = el('input', { type: 'time', value, step: 600, ariaLabel: label });
  const paint = () => input.classList.toggle('missing', !input.value);
  input.addEventListener('input', paint);
  paint();
  return input;
}

function roomForm({ fields, practice }) {
  const date = dateInput(fields.date, '날짜');
  const start = timeInput(fields.start, '시작 시간');
  const end = timeInput(fields.end, '끝나는 시간');
  const people = el('input', { type: 'number', min: 1, max: 500, value: fields.people, ariaLabel: '인원' });
  const title = el('input', { type: 'text', value: fields.title, maxLength: 60, placeholder: '비워도 돼요', ariaLabel: '회의 이름' });
  const group = `room-${crypto.randomUUID()}`;
  const box = el('div', { className: 'rooms' });
  const typed = el('input', { type: 'text', maxLength: 40, placeholder: '원하는 회의실 (비워도 돼요)', ariaLabel: '회의실' });

  const read = () => ({
    date: date.input.value, start: start.value, end: end.value, people: people.value, title: title.value,
    room: practice ? box.querySelector('input:checked')?.value || '' : typed.value,
  });
  let turn = 0;
  async function loadRooms() {
    const mineTurn = ++turn;
    const before = read().room;
    let nodes;
    try {
      const rooms = await seop.rooms(read());
      const pick = rooms.find((r) => r.free && r.name === before) || rooms.find((r) => r.free);
      nodes = rooms.map((r) => el('label', {},
        el('input', { type: 'radio', name: group, value: r.name, disabled: !r.free, checked: r === pick }),
        el('span', { textContent: `${r.name} ${r.seats}인`, title: r.free ? '' : '이미 차 있어요' })));
      if (!rooms.length) nodes = [el('span', { className: 'day', textContent: '이 인원이 들어갈 회의실이 없어요.' })];
    } catch (err) {
      nodes = [el('span', { className: 'day', textContent: err.message })];
    }
    if (mineTurn === turn) box.replaceChildren(...nodes);
  }
  if (practice) {
    for (const input of [date.input, start, end, people]) input.addEventListener('input', loadRooms);
    loadRooms();
  }
  return {
    read,
    rows: [
      row('날짜', date.input, date.day),
      row('시간', start, '~', end),
      row('인원', people, '명'),
      row('회의실', practice ? box : typed),
      row('회의 이름', title),
    ],
  };
}

function leaveForm({ fields }) {
  const start = dateInput(fields.date, '시작일');
  const end = dateInput(fields.endDate, '종료일');
  const type = el('select', { ariaLabel: '휴가 종류' },
    ...['연차', '오전 반차', '오후 반차', '병가'].map((t) => el('option', { value: t, textContent: t, selected: t === fields.type })));
  const reason = el('input', { type: 'text', value: fields.reason, maxLength: 100, placeholder: '비워도 돼요', ariaLabel: '사유' });
  const until = el('span', {}, '~ ', end.input, end.day);
  const paint = () => { until.hidden = type.value.includes('반차'); };
  type.addEventListener('input', paint);
  paint();
  return {
    read: () => ({ date: start.input.value, endDate: end.input.value, type: type.value, reason: reason.value }),
    rows: [row('종류', type), row('날짜', start.input, start.day, until), row('사유', reason)],
  };
}

const SLIPS = {
  room: { title: '회의실 예약 신청', form: roomForm, go: '도장 찍고 예약하기' },
  leave: { title: '휴가 신청서', form: leaveForm, go: '도장 찍고 신청하기' },
};

/** 네 글자는 두 줄로 새긴다. */
const sealText = (text) => (text.length > 2 ? `${text.slice(0, Math.ceil(text.length / 2))}\n${text.slice(Math.ceil(text.length / 2))}` : text);

function slipCard(slip) {
  const kind = SLIPS[slip.type];
  const form = kind.form(slip);
  const spot = el('span');
  const error = el('p', { className: 'error', role: 'alert' });
  const go = el('button', { type: 'button', className: 'pen', textContent: slip.practice ? kind.go : '도장 찍고 다우오피스 열기' });
  const drop = el('button', { type: 'button', className: 'plain', textContent: '취소' });
  const card = el('article', { className: 'slip', ariaLabel: kind.title },
    el('div', { className: 'slip-head' },
      el('h2', {}, kind.title, el('small', { textContent: slip.practice ? '연습이라 실제로 신청되지 않아요' : '마무리는 다우오피스 화면에서 직접 해요' })),
      el('div', { className: 'sign' },
        el('span', { textContent: '작성' }), el('span', { textContent: '승인' }),
        el('span', { textContent: 'SeopAI' }), spot)),
    ...form.rows,
    el('div', { className: 'slip-foot' },
      el('ul', { className: 'notes' }, ...slip.notes.map((n) => el('li', { textContent: n }))),
      error,
      el('div', { className: 'actions' }, go, drop)));
  const lock = (on) => card.querySelectorAll('input, select, button').forEach((n) => {
    if (on) { n.dataset.was = n.disabled; n.disabled = true; } else n.disabled = n.dataset.was === 'true';
  });

  go.onclick = async () => {
    error.textContent = '';
    const fields = form.read();
    lock(true);
    try {
      const done = await seop.approve(slip.id, fields);
      spot.append(el('span', { className: 'seal', textContent: sealText(state.settings.seal) }));
      card.classList.add('done');
      say(reply(done.text));
    } catch (err) {
      lock(false);
      error.textContent = err.message;
    }
    $('input').focus();
  };
  drop.onclick = async () => {
    lock(true);
    await seop.cancel(slip.id);
    card.classList.add('done', 'dropped');
    say(reply('취소했어요. 아무것도 신청하지 않았어요.'));
    $('input').focus();
  };
  return card;
}

// -------------------------------------------------------------- 메시지 정리

const ENGINE_NOTE = {
  model: '로컬 모델이 정리했어요. 빠진 일이 없는지 원문도 확인하세요.',
  failed: '모델이 제대로 답하지 않아서 규칙으로 골랐어요. 문장을 그대로 가져와요.',
  rule: '모델 없이 규칙으로 골랐어요. 문장을 그대로 가져와요.',
};
const whenText = (item) => (item.date ? shortDate(item.date) : '') + (item.time ? ` ${item.time}` : '');

/** 첫 글자까지 오래 걸리면 모델을 불러오는 시간이고, 그 뒤가 길면 답을 쓰는 속도가 느린 것이다. */
const timingText = (t) => (t ? ` ${t.total.toFixed(1)}초 걸렸어요 (첫 글자까지 ${t.first.toFixed(1)}초).` : '');

function digestCard({ items, engine, timing }) {
  const boxes = items.map((item) => el('input', { type: 'checkbox', checked: true }));
  const add = el('button', { type: 'button', className: 'pen', textContent: '할 일에 추가' });
  const card = el('article', { className: 'found' },
    el('ul', {}, ...items.map((item, i) => el('li', {}, el('label', {}, boxes[i],
      el('span', { textContent: item.task }),
      whenText(item) ? el('time', { textContent: whenText(item) }) : el('span', { className: 'none', textContent: '날짜 없음' }))))),
    el('div', { className: 'slip-foot' },
      el('small', { textContent: ENGINE_NOTE[engine] + timingText(timing) }),
      add));
  add.onclick = async () => {
    const picked = items.filter((_, i) => boxes[i].checked);
    if (!picked.length) return;
    state.todos = await seop.addTodos(picked);
    boxes.forEach((b) => { b.disabled = true; });
    add.disabled = true;
    add.textContent = `${picked.length}개 추가했어요`;
    paintTodos();
  };
  return card;
}

// -------------------------------------------------------------------- 할 일

let editing = null; // 고치는 중인 할 일의 id
let undoTimer = 0;

function todoRow(t) {
  const box = el('input', { type: 'checkbox', checked: t.done, ariaLabel: `끝냄: ${t.task}` });
  box.onchange = async () => { state.todos = await seop.setDone(t.id, box.checked); paintTodos(); };
  const text = el('button', { type: 'button', className: 'text', title: '눌러서 고치기' },
    t.task, whenText(t) && el('small', { textContent: whenText(t) }));
  text.onclick = () => { editing = t.id; paintTodos(); };
  const drop = el('button', { type: 'button', className: 'drop', textContent: '×', title: '지우기', ariaLabel: `지우기: ${t.task}` });
  drop.onclick = (event) => removeTodos([t], event);
  return el('li', { className: 'todo' }, box, text, drop);
}

function editRow(t) {
  const task = el('input', { type: 'text', value: t.task, maxLength: 200, ariaLabel: '할 일' });
  const date = el('input', { type: 'date', value: t.date || '', ariaLabel: '날짜' });
  const time = el('input', { type: 'time', value: t.time || '', ariaLabel: '시간' });
  const error = el('p', { className: 'error', role: 'alert' });
  const stop = () => { editing = null; paintTodos(); };
  const cancel = el('button', { type: 'button', className: 'plain', textContent: '취소', onclick: stop });
  const form = el('form', {}, task, el('div', { className: 'when' }, date, time), error,
    el('div', { className: 'actions' }, el('button', { type: 'submit', className: 'pen', textContent: '저장' }), cancel));
  form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      state.todos = await seop.editTodo(t.id, { task: task.value, date: date.value, time: time.value });
      stop();
    } catch (err) { error.textContent = err.message; }
  };
  form.onkeydown = (event) => { if (event.key === 'Escape' && !event.isComposing) stop(); };
  queueMicrotask(() => task.focus());
  return el('li', { className: 'edit' }, form);
}

async function removeTodos(items, event) {
  state.todos = await seop.removeTodos(items.map((t) => t.id));
  paintTodos();
  $('undo-text').textContent = items.length > 1 ? `${items.length}개 지웠어요` : '지웠어요';
  $('undo').hidden = false;
  $('undo-go').onclick = async () => {
    state.todos = await seop.restoreTodos(items);
    $('undo').hidden = true;
    paintTodos();
  };
  if (event.detail === 0) $('undo-go').focus(); // 키보드로 지웠을 때
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { $('undo').hidden = true; }, 8000);
}

$('add-todo').addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = $('new-todo').value.trim();
  if (!text) return;
  $('new-todo').value = '';
  state.todos = await seop.writeTodo(text);
  paintTodos();
});

function paintTodos() {
  const { today } = state;
  const weekend = addDays(today, (7 - new Date(`${today}T12:00:00Z`).getUTCDay()) % 7);
  const groups = [
    ['지났어요', (t) => t.date && t.date < today, 'late'],
    ['오늘', (t) => t.date === today],
    ['이번 주', (t) => t.date > today && t.date <= weekend],
    ['그 뒤', (t) => t.date && t.date > weekend],
    ['날짜 없음', (t) => !t.date],
  ];
  const line = (t) => (t.id === editing ? editRow(t) : todoRow(t));
  const open = state.todos.filter((t) => !t.done)
    .sort((a, b) => `${a.date || '9'}${a.time || ''}`.localeCompare(`${b.date || '9'}${b.time || ''}`));
  const done = state.todos.filter((t) => t.done);

  const nodes = groups.flatMap(([name, test, cls]) => {
    const list = open.filter(test);
    return list.length ? [el('h3', { textContent: name, className: cls || '' }), el('ul', {}, ...list.map(line))] : [];
  });
  if (!open.length) nodes.push(el('p', { className: 'empty', textContent: '위에 직접 적거나, 받은 메시지를 정리하면 여기에 날짜순으로 쌓여요.' }));
  if (done.length) {
    const clear = el('button', { type: 'button', className: 'plain', textContent: '끝낸 일 지우기' });
    clear.onclick = (event) => removeTodos(done, event);
    const wasOpen = $('todos').querySelector('details')?.open;
    nodes.push(el('details', { open: Boolean(wasOpen) }, el('summary', { textContent: `끝낸 일 ${done.length}개` }), el('ul', {}, ...done.map(line)), clear));
  }
  $('todos').replaceChildren(...nodes);
}

// -------------------------------------------------------------------- 입력

const mode = () => document.querySelector('input[name=mode]:checked').value;
function setMode(value) {
  document.querySelector(`input[name=mode][value=${value}]`).checked = true;
  const digest = value === 'digest';
  $('received-wrap').hidden = !digest;
  $('input').placeholder = digest ? '받은 메시지를 그대로 붙여넣으세요' : '예: 금요일 3시 6명 회의실 잡아줘';
  $('send').textContent = digest ? '정리하기' : '보내기';
  grow();
}
function grow() {
  const input = $('input');
  input.rows = Math.min(8, Math.max(mode() === 'digest' ? 4 : 1, input.value.split('\n').length));
}

async function submit() {
  const text = $('input').value.trim();
  if (!text || $('send').disabled) return;
  const digest = mode() === 'digest';
  $('input').value = '';
  grow();
  $('send').disabled = true;
  const waiting = el('p', { className: 'reply waiting', textContent: digest ? '메시지를 읽고 있어요.' : '정리하고 있어요.' });
  say(mine(text), waiting);
  const base = waiting.textContent;
  const began = Date.now();
  const clock = setInterval(() => {
    const sec = Math.round((Date.now() - began) / 1000);
    waiting.textContent = `${base} ${sec}초${sec >= 5 && state.model.current ? '. 처음에는 모델을 불러오느라 더 걸려요.' : ''}`;
  }, 1000);
  let node;
  try {
    if (digest) {
      const out = await seop.digest(text, $('received').value);
      node = out.items.length ? digestCard(out) : reply('할 일이나 날짜를 찾지 못했어요.');
    } else {
      const out = await seop.ask(text);
      node = out.kind === 'slip' ? slipCard(out.slip) : reply(out.text);
      if (out.openDaou) node.append(daouButton());
    }
  } catch (err) {
    node = reply(err.message);
  }
  clearInterval(clock);
  waiting.remove();
  say(node);
  $('send').disabled = false;
  $('input').focus();
}

$('composer').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
$('input').addEventListener('input', grow);
$('input').addEventListener('keydown', (event) => {
  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키라서 보내지 않는다.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submit();
});
document.querySelectorAll('input[name=mode]').forEach((n) => n.addEventListener('change', () => { setMode(n.value); $('input').focus(); }));
document.querySelectorAll('[data-try]').forEach((n) => n.addEventListener('click', () => {
  setMode(n.dataset.try);
  if (n.dataset.try === 'ask') { $('input').value = n.textContent; submit(); } else $('input').focus();
}));

// -------------------------------------------------------------------- 설정

function paintStatus() {
  const { model, settings } = state;
  const brain = model.current ? `로컬 모델 ${model.current}` : model.running ? '로컬 모델 없음, 규칙으로만 읽는 중' : 'Ollama 꺼짐, 규칙으로만 읽는 중';
  $('status').textContent = settings.practice ? `${brain}, 연습 모드` : brain;
}
async function refresh() {
  state = await seop.state();
  paintStatus();
  if (!editing) paintTodos(); // 고치던 내용이 날아가지 않게 한다
}

$('open-settings').onclick = async () => {
  await refresh();
  const { settings, model } = state;
  $('set-practice').checked = settings.practice;
  $('set-url').value = settings.daouUrl;
  $('set-seal').value = settings.seal;
  $('set-model').replaceChildren(...(model.list.length
    ? model.list.map((m) => el('option', { value: m, textContent: m, selected: m === model.current }))
    : [el('option', { value: '', textContent: model.running ? '설치된 로컬 모델이 없어요' : 'Ollama가 꺼져 있어요' })]));
  $('set-model').disabled = !model.list.length;
  $('model-help').textContent = model.running ? '메시지가 밖으로 나가지 않게 클라우드 모델은 목록에서 뺐어요.' : 'Ollama를 켜고 설정을 다시 열면 목록이 나와요.';
  $('settings-error').textContent = '';
  $('settings').showModal();
};
$('settings-close').onclick = () => $('settings').close();
$('open-daou').onclick = async () => {
  $('settings-error').textContent = '';
  try { await seop.openDaou(); } catch (err) { $('settings-error').textContent = err.message; }
};
$('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const patch = { practice: $('set-practice').checked, daouUrl: $('set-url').value, seal: $('set-seal').value };
  if (!$('set-model').disabled) patch.model = $('set-model').value;
  try {
    await seop.saveSettings(patch);
    await refresh();
    $('settings').close();
  } catch (err) {
    $('settings-error').textContent = err.message;
  }
});

// -------------------------------------------------------------------- 시작

function paintToday() {
  const [, m, d] = state.today.split('-').map(Number);
  $('blank-date').textContent = `${m}월 ${d}일 ${dayOf(state.today)}요일`;
  $('received').value = state.today;
}
seop.onFocusInput(async () => {
  $('input').focus();
  const before = state?.today;
  await refresh();
  if (state.today !== before) paintToday(); // 켜 둔 채로 날이 바뀐 경우
});
refresh().then(() => {
  paintToday();
  setMode('ask');
  $('input').focus();
});
