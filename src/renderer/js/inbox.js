'use strict';
/*
 * 받은함: 자동으로 읽어 정리한 Teams 1:1 채팅과 메일.
 * 카드에서는 할 일 넣기와 "다 봤어요"만 바로 되고, 답장과 회의실은 신청서를 열어 도장을 찍게 한다.
 */
const cards = new Map(); // id -> { sig, node }. 바뀌지 않은 카드는 그대로 둬서 고르던 체크가 사라지지 않게 한다.

function atText(iso) {
  const d = new Date(iso);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return ymd === S.today ? hm : `${shortDate(ymd)} ${hm}`;
}

const spanOf = (m) => [m.date && shortDate(m.date), m.start && (m.end ? `${m.start}~${m.end}` : m.start)].filter(Boolean).join(' ') || '날짜와 시간은 못 찾았어요';

function mailCard(item) {
  const waiting = item.engine === 'waiting';
  const error = el('p', { className: 'error', role: 'alert' });
  const fail = (err) => { error.textContent = err.message; };
  const button = (textContent, onclick, className = 'plain') => el('button', { type: 'button', className, textContent, onclick });

  // 원문은 세 줄만 보이고, 누르면 다 펼친다.
  const body = item.text.replace(/^제목:.*\n+/, '');
  const orig = el('p', { className: 'orig', textContent: body });
  const long = body.split('\n').length > 3 || body.length > 150;
  const more = button('원문 펼치기', () => {
    const open = orig.classList.toggle('open');
    more.textContent = open ? '원문 접기' : '원문 펼치기';
  });

  const added = new Set(item.added || []);
  const boxes = item.todos.map((t) => el('input', { type: 'checkbox', checked: !added.has(t.task), disabled: added.has(t.task), ariaLabel: t.task }));
  const addTodos = button('할 일에 넣기', async () => {
    const picks = boxes.map((b, n) => (b.checked && !b.disabled ? n : -1)).filter((n) => n >= 0);
    if (!picks.length) return;
    try {
      const out = await seop.inboxTodos(item.id, picks);
      S.todos = out.todos;
      S.inbox = out.inbox;
      toast(`할 일 ${picks.length}개를 넣었어요`);
      paint();
    } catch (err) { fail(err); }
  }, 'go');

  const reply = async () => {
    error.textContent = '';
    try {
      const slip = await seop.inboxSlip(item.id, 'reply');
      const card = slipCard(slip);
      post({ role: 'user', body: `${item.who}님에게 ${item.kind === 'mail' ? '메일 ' : ''}답장` });
      postSlip(slip, card);
      card.querySelector('textarea').focus();
    } catch (err) { fail(err); }
  };
  const room = async () => {
    error.textContent = '';
    try {
      const slip = await seop.inboxSlip(item.id, 'room');
      const card = (await roomChoice(slip)) || slipCard(slip);
      post({ role: 'user', body: `${item.who}님과 회의실 잡기` });
      postSlip(slip, card);
    } catch (err) { fail(err); }
  };
  const copy = async () => {
    await seop.copyText(item.reply);
    toast('답장 초안을 복사했어요. Outlook에서 붙여넣어 보내세요.');
  };
  const done = button(item.status === 'done' ? '안 본 것으로' : '다 봤어요', async () => {
    try {
      S.inbox = await seop.inboxDone(item.id, item.status !== 'done');
      paintInbox();
    } catch (err) { fail(err); }
  });

  return el('article', { className: `mailcard ${item.kind} ${item.status}${waiting ? ' waiting' : ''}`, id: `inbox-${item.id}` },
    el('header', {},
      el('span', { className: 'from', textContent: item.kind === 'teams' ? 'Teams' : '메일' }),
      el('b', { textContent: item.who }),
      el('span', { className: 'dim', textContent: [atText(item.at), item.count > 1 && `글 ${item.count}개`].filter(Boolean).join(', ') }),
      item.replied && el('span', { className: 'replied', textContent: '답장함' })),
    item.kind === 'mail' && item.title && el('p', { className: 'subject', textContent: item.title }),
    el('h3', { textContent: item.summary || '(내용 없음)' }),
    waiting && el('p', { className: 'reading', textContent: '모델이 읽고 있어요. 할 일과 답장 초안을 곧 채워요.' }),
    el('div', { className: 'orig-wrap' }, orig, long && more),
    !waiting && item.todos.length > 0 && el('section', { className: 'part' },
      el('h4', { textContent: '할 일' }),
      el('ul', {}, ...item.todos.map((t, n) => el('li', {}, el('label', {}, boxes[n],
        el('span', {}, t.task, el('small', { textContent: [whenText(t) || '날짜 없음', added.has(t.task) && '넣음'].filter(Boolean).join(', ') })))))),
      boxes.some((b) => !b.disabled) && addTodos),
    !waiting && item.meeting && el('section', { className: 'part' },
      el('h4', { textContent: '회의 요청' }),
      el('p', { textContent: spanOf(item.meeting) }),
      button('회의실 잡기', room, 'go')),
    !waiting && item.reply && el('section', { className: 'part' },
      el('h4', { textContent: '답장 초안' }),
      el('blockquote', { textContent: item.reply }),
      button(item.replied ? '한 번 더 답장하기' : '답장하기', reply, 'go'), item.kind === 'mail' && button('초안 복사', copy)),
    !waiting && !item.reply && !item.replied && button('직접 답장 쓰기', reply),
    el('footer', {}, error, done));
}

/** 화면 위 한 줄: 지금 지켜보는 중인지 */
function watchText() {
  const { ready, account, watch = {} } = S.ms;
  if (!ready || !account) return '설정 > Microsoft 365에서 로그인하면 자동으로 확인을 시작해요.';
  if (watch.problem) return watch.problem;
  if (!S.settings.msWatch) return '자동 확인을 꺼 뒀어요. 지금 확인을 누르면 한 번 확인해요.';
  if (!watch.running) return '자동 확인을 준비하고 있어요.';
  const last = watch.lastAt ? `, 마지막 확인 ${new Date(watch.lastAt).toTimeString().slice(0, 8)}` : '';
  const reading = watch.reading ? `, ${watch.reading}건 읽는 중` : '';
  return `${watch.every > 30000 ? '자리를 비운 동안 1분' : '10초'}마다 확인하고 있어요${last}${reading}.`;
}

function paintInbox() {
  const fresh = S.inbox.filter((i) => i.status === 'new');
  const old = S.inbox.filter((i) => i.status !== 'new');
  const node = (item) => {
    const sig = JSON.stringify([item, S.today]);
    const had = cards.get(item.id);
    if (had?.sig === sig) return had.node;
    const made = mailCard(item);
    cards.set(item.id, { sig, node: made });
    return made;
  };
  $('inbox').replaceChildren(...(fresh.length ? fresh.map(node)
    : [el('p', { className: 'empty', textContent: S.ms.account ? '새로 온 메시지를 다 봤어요.' : '아직 읽은 메시지가 없어요.' })]));
  $('inbox-done').replaceChildren(...old.slice(0, 50).map(node));
  $('inbox-old').hidden = !old.length;
  $('inbox-old-count').textContent = old.length;
  $('inbox-badge').textContent = fresh.length > 99 ? '99+' : String(fresh.length);
  $('inbox-badge').hidden = !fresh.length;
  $('inbox-state').textContent = watchText();
  for (const id of cards.keys()) if (!S.inbox.some((i) => i.id === id)) cards.delete(id);
}

/** 알림을 누르면 그 카드로 간다. */
function showInboxItem(id) {
  openPage('inbox');
  if (!id) return;
  const card = $(`inbox-${id}`);
  if (!card) return;
  card.scrollIntoView({ block: 'center' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
}

$('inbox-check').onclick = async () => {
  $('inbox-check').disabled = true;
  $('inbox-state').textContent = '확인하고 있어요.';
  try {
    S.ms.watch = await seop.msCheckNow();
  } catch (err) {
    toast(err.message);
  }
  $('inbox-check').disabled = false;
  paintInbox();
};
