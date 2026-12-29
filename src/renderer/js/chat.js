'use strict';
/* 오른쪽 비서 패널. */
function say(...nodes) {
  if (!$('hello').hidden) {
    $('hello').hidden = true;
    paintDue(); // 대화를 시작하면 마감 목록을 한 줄로 접는다
  }
  $('log').append(...nodes);
  $('log').scrollTop = $('log').scrollHeight;
}
const mine = (text) => el('div', { className: 'mine' }, el('p', { textContent: text }));
const reply = (text) => el('p', { className: 'reply', textContent: text });

function daouButton() {
  const button = el('button', { type: 'button', className: 'plain', textContent: '다우오피스 열기' });
  button.onclick = async () => {
    button.disabled = true;
    try { await seop.openDaou(); } catch (err) { say(reply(err.message)); }
    button.disabled = false;
  };
  return button;
}

function settingsButton() {
  return el('button', { type: 'button', className: 'plain', textContent: '설정 열기', onclick: () => openPage('settings') });
}

const ENGINE_NOTE = {
  model: '모델이 정리했어요. 빠진 일이 없는지 원문도 확인하세요.',
  failed: '모델이 제대로 답하지 않아서 규칙으로 골랐어요. 문장을 그대로 가져와요.',
  rule: '모델 없이 규칙으로 골랐어요. 문장을 그대로 가져와요.',
};
/** 첫 글자까지 오래 걸리면 모델을 불러오는 시간이고, 그 뒤가 길면 답을 쓰는 속도가 느린 것이다. */
const timingText = (t) => (t ? ` ${t.total.toFixed(1)}초 걸렸어요 (첫 글자까지 ${t.first.toFixed(1)}초).` : '');

/** 잘못 가렸을 때 다른 쪽으로 다시 읽는 버튼. 앞의 결과는 치운다(이미 도장을 찍은 신청서는 남긴다). */
function otherWay(label, node, run) {
  const button = el('button', { type: 'button', className: 'plain other', textContent: label });
  button.onclick = async () => {
    button.disabled = true;
    try {
      const next = await run();
      if (!node.matches('.done')) node.remove();
      button.remove();
      say(next);
    } catch (err) {
      button.disabled = false;
      say(reply(err.message));
    }
  };
  return button;
}
/** 결과와 버튼을 한 묶음으로 */
const pair = (node, button) => { const box = document.createDocumentFragment(); box.append(node, button); return box; };

/** 받은 메시지를 정리한 결과. "내일" 같은 말은 받은 날을 기준으로 세므로 받은 날을 바꾸면 다시 읽는다. */
function digestResult(text, out, day = S.today) {
  const date = el('input', { type: 'date', value: day, max: S.today });
  const received = el('label', { className: 'received' }, '메시지 받은 날 ', date);
  const node = out.items.length ? digestCard(out, received) : el('div', { className: 'reply' }, '받은 메시지로 봤는데, 할 일이나 날짜를 찾지 못했어요.');
  const button = otherWay('받은 메시지가 아니라 시킨 거예요', node, async () => commandResult(text, await seop.ask(text, true)));
  const box = pair(node, button);
  date.onchange = async () => {
    if (!date.value) return;
    date.disabled = true;
    try {
      const next = digestResult(text, await seop.digest(text, date.value), date.value);
      button.remove();
      node.replaceWith(next);
    } catch (err) {
      date.disabled = false;
      say(reply(err.message));
    }
  };
  return box;
}

function digestCard({ items, engine, timing }, received) {
  const boxes = items.map((item) => el('input', { type: 'checkbox', checked: true, ariaLabel: item.task }));
  const add = el('button', { type: 'button', className: 'go', textContent: '할 일에 추가' });
  add.onclick = async () => {
    const picked = items.filter((_, i) => boxes[i].checked);
    if (!picked.length) return;
    S.todos = await seop.addTodos(picked);
    boxes.forEach((b) => { b.disabled = true; });
    received.remove();
    card.nextElementSibling?.matches('.other') && card.nextElementSibling.remove();
    add.disabled = true;
    add.textContent = `${picked.length}개 추가했어요`;
    paint();
  };
  const card = el('article', { className: 'found' },
    el('h3', { textContent: `할 일 ${items.length}개를 찾았어요` }),
    el('ul', {}, ...items.map((item, i) => el('li', {}, el('label', {}, boxes[i],
      el('span', {}, item.task, el('small', { textContent: whenText(item) || '날짜 없음' })))))),
    received,
    el('p', { className: 'dim', textContent: ENGINE_NOTE[engine] + timingText(timing) }),
    add);
  return card;
}

/** 서버 상태 카드. 상태는 포테이너가 준 값이고, asked는 물어본 컨테이너들이다(전체를 물었으면 null). */
function serverCard({ servers, at, asked }) {
  const card = el('article', { className: 'servers' });
  const wanted = asked?.length ? new Set(asked.map((a) => `${a.server}\n${a.name}`)) : null;
  const seen = servers.map((s) => ({ ...s, items: wanted ? s.items.filter((i) => wanted.has(`${s.name}\n${i.name}`)) : s.items }))
    .filter((s) => !wanted || s.items.length);
  const all = seen.flatMap((s) => s.items);
  const count = (level) => countOf(all, level);
  const lost = seen.filter((s) => s.down);

  const row = (i) => el('li', { className: i.level }, el('b', { textContent: i.name }), el('span', { textContent: i.text }));
  const section = (s) => {
    const loud = s.items.filter((i) => wanted || i.level !== 'ok');
    const quiet = s.items.filter((i) => !loud.includes(i));
    return el('section', {},
      el('h4', {}, s.name, el('small', { textContent: s.down ? '상태를 읽지 못했어요' : countText(s.items) || '컨테이너가 없어요' })),
      loud.length > 0 && el('ul', {}, ...loud.map(row)),
      quiet.length > 0 && el('details', {}, el('summary', { textContent: `잘 돌고 있는 ${quiet.length}개 보기` }), el('ul', {}, ...quiet.map(row))));
  };

  let title;
  if (!servers.length) title = '볼 수 있는 서버가 없어요';
  else if (wanted && all.length === 1) title = { ok: '잘 돌고 있어요', bad: '문제가 있어요', off: '꺼져 있어요' }[all[0].level];
  else if (count('bad')) title = `살펴볼 것이 ${count('bad')}개 있어요`;
  else if (lost.length) title = `서버 ${lost.length}대의 상태를 읽지 못했어요`;
  else if (count('off')) title = `고장 난 것은 없고, ${count('off')}개가 꺼져 있어요`;
  else title = all.length ? '모두 잘 돌고 있어요' : '돌고 있는 컨테이너가 없어요';

  const again = el('button', { type: 'button', className: 'plain', textContent: '다시 확인' });
  again.onclick = async () => {
    again.disabled = true;
    try { card.replaceWith(serverCard({ ...await seop.serverLook(), asked })); } catch (err) {
      again.disabled = false;
      say(reply(err.message));
    }
  };
  card.append(...[
    el('h3', { textContent: title }),
    asked && !asked.length && servers.length > 0 && el('p', { className: 'dim', textContent: '물어본 것을 목록에서 찾지 못해서 전체를 보여 드려요.' }),
    ...seen.map(section),
    el('footer', {}, el('span', { className: 'dim', textContent: `${clockText(at)}에 확인` }), again,
      wanted && el('button', { type: 'button', className: 'plain', textContent: '전체 보기', onclick: () => card.replaceWith(serverCard({ servers, at, asked: null })) }),
      el('button', { type: 'button', className: 'plain', textContent: '서버 화면', onclick: () => openPage('servers') })),
  ].filter(Boolean));
  return card;
}

/** 받은함을 열고 바로 새 메시지를 확인한다. */
async function msCheck(echo = true) {
  if (echo) say(mine('Teams·메일 확인'));
  if (!S.ms.account) {
    say(reply('Teams와 메일을 읽으려면 설정 > Microsoft 365에서 먼저 로그인해 주세요.'), settingsButton());
    return;
  }
  openPage('inbox');
  $('inbox-check').click();
}

/** 지금 앱이 다시 시작돼도 잃을 게 없는지. 쓰던 글이나 아직 안 옮긴 것이 있으면 false */
function isIdle() {
  return !$('input').value.trim() && !$('new-todo').value.trim() && !$('send').disabled && !editing && !$('page-settings').checkVisibility()
    && ![...document.querySelectorAll('.found .go')].some((b) => !b.disabled);
}

const HINT = '시킬 일을 적거나, 받은 메시지를 붙여넣으세요';
function grow() {
  $('input').rows = Math.min(9, Math.max(2, $('input').value.split('\n').length));
}

/** 시킨 말인지 받은 메시지인지는 앱이 알아서 가린다. */
async function answer(text) {
  const out = await seop.ask(text);
  if (out.kind === 'digest') return digestResult(text, out);
  const node = await commandResult(text, out);
  // 짧은 말은 헷갈릴 일이 없다. 길거나 알아듣지 못했을 때만 바꿀 길을 보여 준다
  const lost = out.kind === 'text' && !out.openSettings && !out.openServer;
  if (out.kind === 'todo' || out.kind === 'inbox' || (!lost && text.length <= 40 && !text.includes('\n'))) return node;
  return pair(node, otherWay('시킨 게 아니라 받은 메시지예요', node, async () => digestResult(text, await seop.digest(text, S.today))));
}

async function commandResult(text, out) {
  if (out.kind === 'slip') return (out.slip.type === 'room' && await roomChoice(out.slip)) || slipCard(out.slip);
  if (out.kind === 'inbox') {
    if (!S.ms.account) {
      const node = reply('Teams와 메일을 읽으려면 설정 > Microsoft 365에서 먼저 로그인해 주세요.');
      node.append(settingsButton());
      return node;
    }
    setTimeout(() => msCheck(false), 0);
    return reply('받은함에서 새 메시지를 확인할게요. 자동 확인이 켜져 있으면 따로 시키지 않아도 정리돼요.');
  }
  if (out.kind === 'server') return serverCard(out);
  if (out.kind === 'todo') {
    S.todos = out.todos;
    paint();
    return reply(`할 일에 넣었어요.\n${out.todo.task}, ${whenText(out.todo) || '날짜 없음'}`);
  }
  const node = reply(out.text);
  if (out.openDaou) node.append(daouButton());
  if (out.openSettings) node.append(settingsButton());
  if (out.openServer) node.append(el('button', { type: 'button', className: 'plain', textContent: '포테이너 열기', onclick: () => seop.openServer() }));
  return node;
}

async function submit() {
  const text = $('input').value.trim();
  if (!text || $('send').disabled) return;
  $('input').value = '';
  $('input').placeholder = HINT;
  grow();
  $('send').disabled = true;
  const base = '읽고 있어요.';
  const waiting = el('p', { className: 'reply waiting', textContent: base });
  say(mine(text), waiting);
  const began = Date.now();
  const clock = setInterval(() => {
    const sec = Math.round((Date.now() - began) / 1000);
    waiting.textContent = `${base} ${sec}초${sec >= 5 && S.model.current ? '. 처음에는 모델을 불러오느라 더 걸려요.' : ''}`;
  }, 1000);
  let node;
  try { node = await answer(text); } catch (err) { node = reply(err.message); }
  clearInterval(clock);
  waiting.remove();
  say(node);
  $('send').disabled = false;
  $('input').focus();
}

async function quick(kind) {
  if (kind === 'digest') {
    $('input').placeholder = '받은 메시지를 그대로 붙여넣으세요';
    $('input').focus();
    return;
  }
  if (kind === 'ms') {
    msCheck();
    return;
  }
  const card = slipCard(await seop.blankSlip(kind));
  say(card);
  card.querySelector('input, select').focus();
}

$('composer').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
$('input').addEventListener('input', grow);
$('input').addEventListener('keydown', (event) => {
  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키라서 보내지 않는다.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submit();
});
document.querySelectorAll('[data-try]').forEach((n) => n.addEventListener('click', () => {
  $('input').value = n.textContent;
  submit();
}));
document.querySelectorAll('[data-quick]').forEach((n) => n.addEventListener('click', () => quick(n.dataset.quick)));
