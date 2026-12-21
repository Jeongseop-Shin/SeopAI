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
  model: '로컬 모델이 정리했어요. 빠진 일이 없는지 원문도 확인하세요.',
  failed: '모델이 제대로 답하지 않아서 규칙으로 골랐어요. 문장을 그대로 가져와요.',
  rule: '모델 없이 규칙으로 골랐어요. 문장을 그대로 가져와요.',
};
/** 첫 글자까지 오래 걸리면 모델을 불러오는 시간이고, 그 뒤가 길면 답을 쓰는 속도가 느린 것이다. */
const timingText = (t) => (t ? ` ${t.total.toFixed(1)}초 걸렸어요 (첫 글자까지 ${t.first.toFixed(1)}초).` : '');

function digestCard({ items, engine, timing }) {
  const boxes = items.map((item) => el('input', { type: 'checkbox', checked: true, ariaLabel: item.task }));
  const add = el('button', { type: 'button', className: 'go', textContent: '할 일에 추가' });
  add.onclick = async () => {
    const picked = items.filter((_, i) => boxes[i].checked);
    if (!picked.length) return;
    S.todos = await seop.addTodos(picked);
    boxes.forEach((b) => { b.disabled = true; });
    add.disabled = true;
    add.textContent = `${picked.length}개 추가했어요`;
    paint();
  };
  return el('article', { className: 'found' },
    el('h3', { textContent: `할 일 ${items.length}개를 찾았어요` }),
    el('ul', {}, ...items.map((item, i) => el('li', {}, el('label', {}, boxes[i],
      el('span', {}, item.task, el('small', { textContent: whenText(item) || '날짜 없음' })))))),
    el('p', { className: 'dim', textContent: ENGINE_NOTE[engine] + timingText(timing) }),
    add);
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

const mode = () => document.querySelector('input[name=mode]:checked').value;
function setMode(value) {
  document.querySelector(`input[name=mode][value=${value}]`).checked = true;
  const digest = value === 'digest';
  $('received-wrap').hidden = !digest;
  $('input').placeholder = digest ? '받은 메시지를 그대로 붙여넣으세요' : '무엇을 할까요?';
  $('send').textContent = digest ? '정리하기' : '보내기';
  grow();
}
function grow() {
  $('input').rows = Math.min(9, Math.max(mode() === 'digest' ? 5 : 2, $('input').value.split('\n').length));
}

async function answer(text, digest) {
  if (digest) {
    const out = await seop.digest(text, $('received').value);
    return out.items.length ? digestCard(out) : reply('할 일이나 날짜를 찾지 못했어요.');
  }
  const out = await seop.ask(text);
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
  if (out.kind === 'todo') {
    S.todos = out.todos;
    paint();
    return reply(`할 일에 넣었어요.\n${out.todo.task}, ${whenText(out.todo) || '날짜 없음'}`);
  }
  const node = reply(out.text);
  if (out.openDaou) node.append(daouButton());
  if (out.openSettings) node.append(settingsButton());
  return node;
}

async function submit() {
  const text = $('input').value.trim();
  if (!text || $('send').disabled) return;
  const digest = mode() === 'digest';
  $('input').value = '';
  grow();
  $('send').disabled = true;
  const base = digest ? '메시지를 읽고 있어요.' : '정리하고 있어요.';
  const waiting = el('p', { className: 'reply waiting', textContent: base });
  say(mine(text), waiting);
  const began = Date.now();
  const clock = setInterval(() => {
    const sec = Math.round((Date.now() - began) / 1000);
    waiting.textContent = `${base} ${sec}초${sec >= 5 && S.model.current ? '. 처음에는 모델을 불러오느라 더 걸려요.' : ''}`;
  }, 1000);
  let node;
  try { node = await answer(text, digest); } catch (err) { node = reply(err.message); }
  clearInterval(clock);
  waiting.remove();
  say(node);
  $('send').disabled = false;
  $('input').focus();
}

async function quick(kind) {
  if (kind === 'digest') {
    setMode('digest');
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
document.querySelectorAll('input[name=mode]').forEach((n) => n.addEventListener('change', () => { setMode(n.value); $('input').focus(); }));
document.querySelectorAll('[data-try]').forEach((n) => n.addEventListener('click', () => {
  setMode('ask');
  $('input').value = n.textContent;
  submit();
}));
document.querySelectorAll('[data-quick]').forEach((n) => n.addEventListener('click', () => quick(n.dataset.quick)));
