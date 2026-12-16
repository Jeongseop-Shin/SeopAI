'use strict';
/* 신청서 양식과 신청함. */
const SLIPS = {
  room: { title: '회의실 예약', form: roomForm, go: '도장 찍고 예약하기' },
  leave: { title: '휴가 신청', form: leaveForm, go: '도장 찍고 신청하기' },
};
const STATUS = { practice: '연습', handed: '다우오피스에서 마무리 필요', done: '마무리함' };

const row = (label, ...fields) => el('div', { className: 'row' }, el('span', { textContent: label }), el('div', {}, ...fields));
const seal = () => el('span', { className: 'seal', textContent: sealText(S.settings.seal) });

function dateInput(value, label) {
  const input = el('input', { type: 'date', value, ariaLabel: label });
  const day = el('span', { className: 'dim' });
  const show = () => {
    day.textContent = input.value ? `${dayOf(input.value)}요일` : '';
    input.classList.toggle('missing', !input.value);
  };
  input.addEventListener('input', show);
  show();
  return { input, day };
}
function timeInput(value, label) {
  const input = el('input', { type: 'time', value, step: 600, ariaLabel: label });
  const show = () => input.classList.toggle('missing', !input.value);
  input.addEventListener('input', show);
  show();
  return input;
}

function roomForm({ fields, practice }) {
  const date = dateInput(fields.date, '날짜');
  const start = timeInput(fields.start, '시작 시간');
  const end = timeInput(fields.end, '끝나는 시간');
  const people = el('input', { type: 'number', min: 1, max: 500, value: fields.people, ariaLabel: '인원', placeholder: '0' });
  const title = el('input', { type: 'text', value: fields.title, maxLength: 60, placeholder: '비워도 돼요', ariaLabel: '회의 이름' });
  const group = `room-${crypto.randomUUID()}`;
  const box = el('div', { className: 'rooms' });
  const typed = el('input', { type: 'text', maxLength: 40, placeholder: '원하는 곳 (비워도 돼요)', ariaLabel: '회의실' });
  const read = () => ({
    date: date.input.value, start: start.value, end: end.value, people: people.value, title: title.value,
    room: practice ? box.querySelector('input:checked')?.value || '' : typed.value,
  });

  let turn = 0;
  async function loadRooms() {
    const my = ++turn;
    const before = read().room;
    let nodes;
    try {
      const rooms = await seop.rooms(read());
      const pick = rooms.find((r) => r.free && r.name === before) || rooms.find((r) => r.free);
      nodes = rooms.map((r) => el('label', {},
        el('input', { type: 'radio', name: group, value: r.name, disabled: !r.free, checked: r === pick }),
        el('span', { title: r.free ? '' : '이미 차 있어요' }, r.name, el('small', { textContent: r.free ? `${r.seats}인` : '사용 중' }))));
      if (!rooms.length) nodes = [el('span', { className: 'dim', textContent: '이 인원이 들어갈 회의실이 없어요.' })];
    } catch (err) {
      nodes = [el('span', { className: 'dim', textContent: err.message })];
    }
    if (my === turn) box.replaceChildren(...nodes);
  }
  if (practice) {
    for (const input of [date.input, start, end, people]) input.addEventListener('input', loadRooms);
    loadRooms();
  }
  return {
    read,
    rows: [row('날짜', date.input, date.day), row('시간', start, '~', end), row('인원', people, '명'),
      row('회의실', practice ? box : typed), row('이름', title)],
  };
}

function leaveForm({ fields }) {
  const start = dateInput(fields.date, '시작일');
  const end = dateInput(fields.endDate, '종료일');
  const type = el('select', { ariaLabel: '휴가 종류' },
    ...['연차', '오전 반차', '오후 반차', '병가'].map((t) => el('option', { value: t, textContent: t, selected: t === fields.type })));
  const reason = el('input', { type: 'text', value: fields.reason, maxLength: 100, placeholder: '비워도 돼요', ariaLabel: '사유' });
  const until = row('까지', end.input, end.day);
  const show = () => { until.hidden = type.value.includes('반차'); };
  type.addEventListener('input', show);
  show();
  start.input.addEventListener('change', () => {
    if (end.input.value && end.input.value >= start.input.value) return;
    end.input.value = start.input.value;
    end.input.dispatchEvent(new Event('input'));
  });
  return {
    read: () => ({ date: start.input.value, endDate: end.input.value, type: type.value, reason: reason.value }),
    rows: [row('종류', type), row('날짜', start.input, start.day), until, row('사유', reason)],
  };
}

function slipCard(slip) {
  const kind = SLIPS[slip.type];
  const form = kind.form(slip);
  const error = el('p', { className: 'error', role: 'alert' });
  const spot = el('span', { className: 'spot' });
  const go = el('button', { type: 'button', className: 'stamp' }, spot,
    el('span', { textContent: slip.practice ? kind.go : '도장 찍고 다우오피스 열기' }));
  const drop = el('button', { type: 'button', className: 'plain', textContent: '취소' });
  const card = el('article', { className: `slip ${slip.type}`, ariaLabel: `${kind.title} 신청서` },
    el('header', {}, el('h3', { textContent: kind.title }),
      el('small', { textContent: slip.practice ? '연습, 실제로 신청되지 않아요' : '마무리는 다우오피스에서 직접' })),
    el('div', { className: 'rows' }, ...form.rows),
    slip.notes.length > 0 && el('ul', { className: 'notes' }, ...slip.notes.map((n) => el('li', { textContent: n }))),
    el('footer', {}, error, el('div', { className: 'stub' }, go, drop)));
  const lock = (on) => card.querySelectorAll('input, select, button').forEach((n) => {
    if (on) { n.dataset.was = n.disabled; n.disabled = true; } else n.disabled = n.dataset.was === 'true';
  });

  go.onclick = async () => {
    error.textContent = '';
    const fields = form.read();
    lock(true);
    try {
      const done = await seop.approve(slip.id, fields);
      spot.append(seal());
      card.classList.add('done');
      say(reply(done.text));
      await refresh();
    } catch (err) {
      lock(false);
      error.textContent = err.message;
    }
    $('input').focus();
  };
  drop.onclick = async () => {
    lock(true);
    await seop.cancel(slip.id);
    card.classList.add('dropped');
    say(reply('취소했어요. 아무것도 신청하지 않았어요.'));
    $('input').focus();
  };
  return card;
}

// ------------------------------------------------------------------ 신청함

function slipLine(s) {
  const f = s.fields;
  if (s.type === 'room') return [f.title || f.room || '회의실', `${shortDate(f.date)} ${f.start}~${f.end}`];
  return [f.type, f.endDate > f.date ? `${shortDate(f.date)} ~ ${shortDate(f.endDate)}` : shortDate(f.date)];
}

function recordCard(s) {
  const [name, time] = slipLine(s);
  const more = s.type === 'room' ? [f => f.title && f.room, f => f.people && `${f.people}명`] : [f => f.reason];
  const actions = el('div', { className: 'actions' });
  if (s.status !== 'practice') {
    actions.append(el('button', {
      type: 'button', className: 'plain', textContent: s.status === 'done' ? '마무리 취소' : '마무리했어요',
      onclick: async () => { S.slips = await seop.setSlipDone(s.id, s.status !== 'done'); paint(); },
    }));
  }
  actions.append(el('button', {
    type: 'button', className: 'plain', textContent: '기록 지우기',
    onclick: async () => { S.slips = await seop.removeSlip(s.id); paint(); },
  }));
  return el('article', { className: `record ${s.type} ${s.status}` },
    seal(),
    el('div', {},
      el('p', { className: 'kind', textContent: SLIPS[s.type].title }),
      el('h3', { textContent: name }),
      el('p', { textContent: [time, ...more.map((get) => get(s.fields))].filter(Boolean).join(', ') }),
      el('p', { className: 'state', textContent: STATUS[s.status] })),
    actions);
}

function paintSlips() {
  $('slips').replaceChildren(...(S.slips.length ? S.slips.map(recordCard)
    : [el('p', { className: 'empty', textContent: '아직 도장을 찍은 신청서가 없어요. 오른쪽 비서에게 "금요일 3시 회의실 잡아줘"라고 시켜 보세요.' })]));
  $('recent').replaceChildren(...(S.slips.length ? S.slips.slice(0, 4).map((s) => {
    const [name, time] = slipLine(s);
    return el('button', { type: 'button', className: `recent ${s.type}`, onclick: () => openPage('slips') },
      el('b', { textContent: name }), el('span', { textContent: time }), el('small', { textContent: STATUS[s.status] }));
  }) : [el('p', { className: 'empty', textContent: '도장을 찍으면 여기에 남아요.' })]));
}
