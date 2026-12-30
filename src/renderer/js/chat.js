'use strict';
/* 오른쪽 비서 패널. */
function say(...nodes) {
  if ($('log').hidden) showPast(false);
  if (!$('hello').hidden) {
    $('hello').hidden = true;
    paintDue(); // 대화를 시작하면 마감 목록을 한 줄로 접는다
  }
  $('log').append(...nodes);
  $('log').scrollTop = $('log').scrollHeight;
}
const mine = (text) => el('div', { className: 'mine' }, el('p', { textContent: text }));
const reply = (text) => el('p', { className: 'reply', textContent: text });

/* 대화 한 줄: { id, role, kind, body, card, slip }. 이 모양 그대로 저장해서, 앱을 껐다 켜도 다시 그린다.
   kind: text(말), answer(찾아보고 한 답), digest(받은 메시지 정리), slip(신청서), server, git */
const stored = ({ kind = 'text', body = '', card = null, slip }) => ({ kind, body, card, slip: slip?.id || '' });

/** 저장된 한 줄을 그린다. swap은 이 줄을 다른 내용으로 바꾼다. */
function draw(m, swap) {
  const { card, body } = m;
  if (m.role === 'user') return [mine(body)];
  if (m.kind === 'slip') return [slipBrief(m)];
  if (m.kind === 'answer') return [answerCard({ seen: [], links: [], ...card, text: body })];
  if (card && m.kind === 'digest') return digestNodes(m, swap);
  if (card && m.kind === 'server') return [serverCard(card, swap)];
  if (card && m.kind === 'git') return [gitCard(card)];
  const node = reply(body);
  if (card?.openDaou) node.append(daouButton());
  if (card?.openSettings) node.append(settingsButton());
  if (card?.openServer) node.append(el('button', { type: 'button', className: 'plain', textContent: '포테이너 열기', onclick: () => seop.openServer() }));
  return [node];
}
/** 한 줄을 화면에 놓는다. @param made 이미 만들어 둔 것(쓰는 중인 신청서 등)이 있으면 그것을 놓는다 */
function put(m, made, extra) {
  const box = el('div', { className: 'talk-row' });
  const swap = (next, node) => {
    Object.assign(m, { card: null, slip: null }, next);
    box.replaceChildren(...(node ? [node] : draw(m, swap)));
    seop.chatEdit(m.id, stored(m)).catch(console.error);
  };
  box.append(...(made ? [made] : draw(m, swap)), ...(extra ? [extra(m, box, swap)] : []));
  say(box);
}
/** 한 줄을 더하고 저장한다. */
function post(m, made, extra) {
  const next = { id: crypto.randomUUID(), role: 'assistant', kind: 'text', ...m };
  put(next, made, extra);
  seop.chatAdd({ id: next.id, role: next.role, ...stored(next) }).catch(console.error);
}
/** 신청서를 열고 대화에 남긴다. */
const postSlip = (slip, made) => post({ kind: 'slip', body: SLIPS[slip.type].title, slip }, made);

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
function otherWay(label, m, box, swap, run) {
  const button = el('button', { type: 'button', className: 'plain other', textContent: label });
  button.onclick = async () => {
    button.disabled = true;
    try {
      const { m: next, made } = await run();
      if (box().querySelector('.slip.done')) {
        button.remove();
        post(next, made);
        return;
      }
      if (m.slip) await seop.cancel(m.slip.id); // 화면에서 사라지는 신청서를 남겨 두지 않는다
      swap(next, made);
    } catch (err) {
      button.disabled = false;
      say(reply(err.message));
    }
  };
  return button;
}

/** 받은 메시지를 정리한 결과 */
const digestTalk = (text, { items, engine, timing }, day = S.today) => ({
  kind: 'digest', body: items.length ? `할 일 ${items.length}개를 찾았어요` : '받은 메시지로 봤는데, 할 일이나 날짜를 찾지 못했어요.', card: { text, items, engine, timing, day },
});
/** "내일" 같은 말은 받은 날을 기준으로 세므로 받은 날을 바꾸면 다시 읽는다. */
function digestNodes(m, swap) {
  const { text, day, items, added } = m.card;
  if (added) return [digestCard(m, swap)];
  const date = el('input', { type: 'date', value: day, max: S.today });
  const received = el('label', { className: 'received' }, '메시지 받은 날 ', date);
  const node = items.length ? digestCard(m, swap, received) : el('div', { className: 'reply' }, m.body);
  date.onchange = async () => {
    if (!date.value) return;
    date.disabled = true;
    try { swap(digestTalk(text, await seop.digest(text, date.value), date.value)); } catch (err) {
      date.disabled = false;
      say(reply(err.message));
    }
  };
  return [node, otherWay('받은 메시지가 아니라 시킨 거예요', m, () => node.parentElement, swap, async () => talkOf(await seop.ask(text, true)))];
}

/** @param received 받은 날을 고치는 칸. 이미 할 일에 넣었으면 없다 */
function digestCard(m, swap, received) {
  const { items, engine, timing, added } = m.card;
  const boxes = items.map((item, i) => el('input', { type: 'checkbox', checked: !added || added.includes(i), disabled: Boolean(added), ariaLabel: item.task }));
  const add = el('button', { type: 'button', className: 'go', disabled: Boolean(added), textContent: added ? `${added.length}개 추가했어요` : '할 일에 추가' });
  add.onclick = async () => {
    const picked = items.map((_, i) => i).filter((i) => boxes[i].checked);
    if (!picked.length) return;
    add.disabled = true;
    try { S.todos = await seop.addTodos(picked.map((i) => items[i])); } catch (err) {
      add.disabled = false;
      say(reply(err.message));
      return;
    }
    swap({ card: { ...m.card, added: picked } });
    paint();
  };
  return el('article', { className: 'found' },
    el('h3', { textContent: `할 일 ${items.length}개를 찾았어요` }),
    el('ul', {}, ...items.map((item, i) => el('li', {}, el('label', {}, boxes[i],
      el('span', {}, item.task, el('small', { textContent: whenText(item) || '날짜 없음' })))))),
    received,
    el('p', { className: 'dim', textContent: ENGINE_NOTE[engine] + timingText(timing) }),
    add);
}

/** 서버 상태 카드. 상태는 포테이너가 준 값 그대로다. */
function serverCard({ servers, at }, swap) {
  const card = el('article', { className: 'report' });
  const all = servers.flatMap((s) => s.items);
  const count = (level) => countOf(all, level);
  const lost = servers.filter((s) => s.down);

  const row = (i) => el('li', { className: i.level }, el('b', { textContent: i.name }), el('span', { textContent: i.text }));
  const section = (s) => {
    const loud = s.items.filter((i) => i.level !== 'ok');
    const quiet = s.items.filter((i) => !loud.includes(i));
    return el('section', {},
      el('h4', {}, s.name, el('small', { textContent: s.down ? '상태를 읽지 못했어요' : countText(s.items) || '컨테이너가 없어요' })),
      loud.length > 0 && el('ul', {}, ...loud.map(row)),
      quiet.length > 0 && el('details', {}, el('summary', { textContent: `잘 돌고 있는 ${quiet.length}개 보기` }), el('ul', {}, ...quiet.map(row))));
  };

  let title;
  if (!servers.length) title = '볼 수 있는 서버가 없어요';
  else if (count('bad')) title = `살펴볼 것이 ${count('bad')}개 있어요`;
  else if (lost.length) title = `서버 ${lost.length}대의 상태를 읽지 못했어요`;
  else if (count('off')) title = `고장 난 것은 없고, ${count('off')}개가 꺼져 있어요`;
  else title = all.length ? '모두 잘 돌고 있어요' : '돌고 있는 컨테이너가 없어요';

  const again = el('button', { type: 'button', className: 'plain', textContent: '다시 확인' });
  again.onclick = async () => {
    again.disabled = true;
    try { swap({ card: await seop.serverLook() }); } catch (err) {
      again.disabled = false;
      say(reply(err.message));
    }
  };
  card.append(...[
    el('h3', { textContent: title }),
    ...servers.map(section),
    el('footer', {}, el('span', { className: 'dim', textContent: `${clockText(at)}에 확인` }), again,
      el('button', { type: 'button', className: 'plain', textContent: '서버 화면', onclick: () => openPage('servers') })),
  ].filter(Boolean));
  return card;
}

/** 깃 상태 카드 */
function gitCard({ repos, at }) {
  const look = [...repos.filter((r) => r.level === 'bad'), ...repos.filter((r) => r.level === 'todo')];
  const rest = repos.filter((r) => r.level === 'ok');
  const list = (title, rows) => rows.length > 0 && el('section', {}, title && el('h4', { textContent: title }), el('ul', {}, ...rows));
  const row = (r) => el('li', { className: r.level }, el('b', { textContent: r.name }), el('span', { textContent: [r.text, r.last?.title, byWhom({ who: r.last?.who, at: r.at })].filter(Boolean).join(', ') }));
  const title = !repos.length ? '볼 수 있는 저장소가 없어요' : look.length ? `살펴볼 저장소가 ${look.length}개 있어요` : '살펴볼 저장소가 없어요';
  return el('article', { className: 'report' },
    el('h3', { textContent: title }),
    list('', look.slice(0, 8).map(row)), list('최근에 바뀐 곳', rest.slice(0, 5).map(row)),
    el('footer', {}, el('span', { className: 'dim', textContent: `${clockText(at)}에 확인` }), el('button', { type: 'button', className: 'plain', textContent: '깃 화면', onclick: () => openPage('repos') })));
}

/** 스스로 찾아보고 한 답. 무엇을 보고 답했는지와, 직접 볼 수 있는 곳을 같이 둔다. */
function answerCard({ text, seen, links, openDaou }) {
  const go = (l) => el('button', { type: 'button', className: 'chip', textContent: l.text, onclick: () => (l.page ? openPage(l.page) : openGit(l.id, l.pull)) });
  return el('div', { className: 'reply answer' },
    el('p', { textContent: text }),
    links.length > 0 && el('div', { className: 'chips' }, ...links.map(go)),
    seen.length > 0 && el('details', {}, el('summary', { textContent: `${seen.length}가지를 찾아봤어요` }), el('ul', {}, ...seen.map((t) => el('li', { textContent: t })))),
    openDaou && daouButton());
}
/** 다른 화면의 버튼이 비서에게 대신 물어본다. */
function askNow(text) {
  if ($('send').disabled) { toast('비서가 아직 앞의 질문을 찾아보고 있어요.'); return; }
  $('input').value = text;
  submit();
}

/** 받은함을 열고 바로 새 메시지를 확인한다. */
async function msCheck(echo = true) {
  if (echo) post({ role: 'user', body: 'Teams·메일 확인' });
  if (!S.ms.account) {
    post({ body: NO_MS, card: { openSettings: true } });
    return;
  }
  openPage('inbox');
  $('inbox-check').click();
}
const NO_MS = 'Teams와 메일을 읽으려면 설정 > Microsoft 365에서 먼저 로그인해 주세요.';

/** 지금 앱이 다시 시작돼도 끊기는 일이 없는지. 쓰던 글과 신청서는 저장돼 있어서 괜찮다. */
function isIdle() {
  saveNow();
  return !$('new-todo').value.trim() && !$('send').disabled && !editing && !$('page-settings').checkVisibility();
}

const HINT = '시킬 일을 적거나, 받은 메시지를 붙여넣으세요';
function grow() {
  $('input').rows = Math.min(9, Math.max(2, $('input').value.split('\n').length));
}

/** 비서의 답을 대화 한 줄로 바꾼다. @returns { m, made } made는 저장된 모양이 아니라 바로 쓸 수 있게 만든 것 */
async function talkOf(out) {
  if (out.kind === 'slip') {
    const { slip } = out;
    return { m: { kind: 'slip', body: SLIPS[slip.type].title, slip }, made: (slip.type === 'room' && await roomChoice(slip)) || slipCard(slip) };
  }
  if (out.kind === 'inbox') {
    if (!S.ms.account) return { m: { body: NO_MS, card: { openSettings: true } } };
    setTimeout(() => msCheck(false), 0);
    return { m: { body: '받은함에서 새 메시지를 확인할게요. 자동 확인이 켜져 있으면 따로 시키지 않아도 정리돼요.' } };
  }
  if (out.kind === 'server') return { m: { kind: 'server', body: '서버 상태', card: { servers: out.servers, at: out.at } } };
  if (out.kind === 'git') return { m: { kind: 'git', body: '깃 상태', card: { repos: out.repos, at: out.at } } };
  if (out.kind === 'answer') return { m: { kind: 'answer', body: out.text, card: { seen: out.seen, links: out.links, openDaou: out.openDaou } } };
  if (out.kind === 'todo') {
    S.todos = out.todos;
    paint();
    return { m: { body: `할 일에 넣었어요.\n${out.todo.task}, ${whenText(out.todo) || '날짜 없음'}` } };
  }
  const { openDaou, openSettings, openServer } = out;
  return { m: { body: out.text, card: openDaou || openSettings || openServer ? { openDaou, openSettings, openServer } : null } };
}

/** 시킨 말인지 받은 메시지인지는 앱이 알아서 가린다. */
async function answer(text) {
  const out = await seop.ask(text);
  if (out.kind === 'digest') { post(digestTalk(text, out)); return; }
  const { m, made } = await talkOf(out);
  // 짧은 말은 헷갈릴 일이 없다. 길거나 알아듣지 못했을 때만 바꿀 길을 보여 준다
  const lost = out.kind === 'text' && !out.openSettings && !out.openServer && !out.clear;
  const plain = out.kind === 'todo' || out.kind === 'inbox' || (!lost && text.length <= 40 && !text.includes('\n'));
  post(m, made, !plain && ((it, box, swap) => otherWay('시킨 게 아니라 받은 메시지예요', it, () => box, swap, async () => ({ m: digestTalk(text, await seop.digest(text, S.today)) }))));
}

let onStep = () => {}; // 비서가 무엇을 찾는지 기다리는 줄에 적는다
seop.onAskStep((label) => onStep(label));

async function submit() {
  const text = $('input').value.trim();
  if (!text || $('send').disabled) return;
  $('input').value = '';
  $('input').placeholder = HINT;
  grow();
  keepInput();
  setBusy(true);
  let base = '읽고 있어요.';
  const waiting = el('p', { className: 'reply waiting', textContent: base });
  post({ role: 'user', body: text });
  say(waiting);
  const began = Date.now();
  let stepped = false;
  const tick = () => {
    const sec = Math.round((Date.now() - began) / 1000);
    waiting.textContent = `${base} ${sec}초${!stepped && sec >= 5 && S.model.current ? '. 처음에는 모델을 불러오느라 더 걸려요.' : ''}`;
  };
  const clock = setInterval(tick, 1000);
  onStep = (label) => { base = `${label} 보고 있어요.`; stepped = true; tick(); };
  try { await answer(text); } catch (err) { post({ body: err.message }); }
  clearInterval(clock);
  onStep = () => {};
  waiting.remove();
  setBusy(false);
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
  const slip = await seop.blankSlip(kind);
  const card = slipCard(slip);
  postSlip(slip, card);
  card.querySelector('input, select').focus();
}

$('composer').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
const keepInput = saveSoon(() => seop.keepInput($('input').value).catch(console.error));
$('input').addEventListener('input', () => { grow(); keepInput(); });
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

// ---------------------------------------------------------------- 지난 대화

/** 비서가 답하는 동안에는 대화를 바꾸지 않는다. 답이 다른 대화에 들어가지 않게 하기 위해서다. */
function setBusy(on) {
  for (const id of ['send', 'chat-new', 'chat-past']) $(id).disabled = on;
}
const dayAt = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** 저장된 대화를 다시 그린다. 쓰다 만 신청서는 마지막 것만 펼쳐 두고, 나머지는 눌러서 이어 쓴다. */
function showTalk(list) {
  $('log').replaceChildren($('hello'));
  $('hello').hidden = false;
  const last = new Map(list.map((m) => [m.slip?.id, m])); // 회의실을 고르면서 같은 신청서가 두 번 나왔으면 뒤의 것만
  const open = list.findLast((m) => m.slip?.status === 'draft');
  let day = '';
  for (const m of list) {
    if (m.slip && last.get(m.slip.id) !== m) continue;
    const on = dayAt(m.at);
    if (on !== day && on !== S.today) say(el('p', { className: 'talk-day', textContent: longDate(on) }));
    else if (on !== day && day) say(el('p', { className: 'talk-day', textContent: '오늘' }));
    day = on;
    put(m, m === open ? slipCard(m.slip) : null);
  }
  paintDue();
}
function showPast(open) {
  $('chat-list').hidden = !open;
  $('log').hidden = open;
  $('chat-past').ariaExpanded = String(open);
  $('chat-past').textContent = open ? '돌아가기' : '지난 대화';
}
function paintPast({ list, current }) {
  const row = (c) => {
    const drop = el('button', { type: 'button', className: 'drop', textContent: '×', title: '지우기', ariaLabel: `지우기: ${c.title || '제목 없음'}` });
    drop.onclick = async () => {
      if (drop.textContent === '×') { // 되돌릴 수 없으니 한 번 더 묻는다
        drop.textContent = '지울까요?';
        setTimeout(() => { drop.textContent = '×'; }, 4000);
        return;
      }
      try {
        paintPast(await seop.chatRemove(c.id));
        if (c.id === current) showTalk([]);
      } catch (err) { toast(err.message); }
    };
    return el('li', { className: c.id === current ? 'now' : '' },
      el('button', { type: 'button', onclick: async () => { showTalk(await seop.chatOpen(c.id)); showPast(false); $('log').scrollTop = $('log').scrollHeight; } },
        el('b', { textContent: c.title || '제목 없음' }), el('small', { textContent: agoText(c.at) })), drop);
  };
  $('chat-list').replaceChildren(list.length ? el('ul', {}, ...list.map(row)) : el('p', { className: 'empty', textContent: '아직 나눈 대화가 없어요.' }));
}
$('chat-past').onclick = async () => {
  if (!$('chat-list').hidden) { showPast(false); return; }
  saveNow();
  try { paintPast(await seop.chatList()); showPast(true); } catch (err) { toast(err.message); }
};
$('chat-new').onclick = async () => {
  saveNow();
  await seop.chatNew();
  showTalk([]);
  showPast(false);
  $('input').focus();
};
/** 켤 때 한 번: 지난번에 보던 대화와 쓰다 만 글 */
async function loadTalk() {
  const { talk, input } = await seop.chatLoad();
  if (talk.length) showTalk(talk);
  if (input && !$('input').value) {
    $('input').value = input;
    grow();
  }
}
