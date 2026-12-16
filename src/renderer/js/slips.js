'use strict';
/* 신청서 양식과 신청함. */
const SLIPS = {
  room: { title: '회의실 예약', form: roomForm, go: '도장 찍고 예약하기' },
  leave: { title: '휴가 신청', form: leaveForm, go: '도장 찍고 신청하기' },
};
const STATUS = { practice: '연습', handed: '다우오피스에서 마무리 필요', done: '마무리함' };

const row = (label, ...fields) => el('div', { className: 'row' }, el('span', { textContent: label }), el('div', {}, ...fields));
const seal = () => el('span', { className: 'seal', textContent: sealText(S.settings.seal) });

function roomForm({ fields, practice }) {
  const date = dateField(fields.date, '날짜');
  const start = timeField(fields.start, '시작 시간');
  const end = timeField(fields.end, '끝나는 시간');
  const people = el('input', { type: 'number', min: 1, max: 500, value: fields.people, ariaLabel: '인원', placeholder: '0' });
  const title = el('input', { type: 'text', value: fields.title, maxLength: 60, placeholder: '비워도 돼요', ariaLabel: '회의 이름' });
  const group = `room-${crypto.randomUUID()}`;
  const box = el('div', { className: 'rooms' });
  const typed = el('input', { type: 'text', maxLength: 40, placeholder: '원하는 곳 (비워도 돼요)', ariaLabel: '회의실' });
  const read = () => ({
    date: date.value, start: start.value, end: end.value, people: people.value, title: title.value,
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
        el('span', { title: r.free ? '' : '이미 차 있어요' }, r.name, el('small', { textContent: r.free ? `${r.seats}인` : '찼어요' }))));
      if (!rooms.length) nodes = [el('span', { className: 'dim', textContent: '이 인원이 들어갈 회의실이 없어요.' })];
    } catch (err) {
      nodes = [el('span', { className: 'dim', textContent: err.message })];
    }
    if (my === turn) box.replaceChildren(...nodes);
  }
  if (practice) {
    people.addEventListener('input', loadRooms);
  }

  // 시작 시간에 맞춰 길이만 고르는 버튼
  const LENGTHS = [['30분', 30], ['1시간', 60], ['2시간', 120], ['종일', 0]];
  const lengths = LENGTHS.map(([label, min]) => el('button', {
    type: 'button', textContent: label,
    onclick: () => {
      if (min) {
        const from = start.value || S.settings.workStart;
        if (!start.value) start.set(from);
        end.set(when.toHhmm(Math.min(toMin(from) + min, 23 * 60 + 59)));
      } else {
        start.set(S.settings.workStart);
        end.set(S.settings.workEnd);
      }
    },
  }));
  function changed() {
    const whole = start.value === S.settings.workStart && end.value === S.settings.workEnd;
    const gap = start.value && end.value ? toMin(end.value) - toMin(start.value) : -1;
    LENGTHS.forEach(([, min], i) => { lengths[i].ariaPressed = String(min ? gap === min : whole); });
    if (practice) loadRooms();
  }
  for (const field of [date, start, end]) field.onChange = changed;
  changed();

  return {
    read,
    problem: () => date.problem() || start.problem() || end.problem(),
    rows: [row('날짜', date.node), row('시간', start.node, '~', end.node), el('div', { className: 'lengths' }, ...lengths), row('인원', people, '명'),
      row('회의실', practice ? box : typed), row('이름', title)],
  };
}

/**
 * 하루를 한 줄로 펼친 막대. 끌어서 쉬는 시간을 고른다 (30분 단위).
 * 같은 값을 위의 시간 칸에 적을 수도 있어서, 키보드로 쓸 때는 이 막대가 없어도 된다.
 */
function dayBar(onPick) {
  const work = S.settings;
  const from = toMin(work.workStart);
  const to = toMin(work.workEnd);
  const pos = (m) => `${((Math.min(Math.max(m, from), to) - from) / (to - from)) * 100}%`;
  const place = (node, a, b) => { node.style.left = pos(a); node.style.right = `calc(100% - ${pos(b)})`; };

  const off = el('span', { className: 'off' });
  const track = el('div', { className: 'track', title: '끌어서 시간을 골라요' }, off);
  if (work.lunchStart) {
    const lunch = el('span', { className: 'lunch', textContent: '점심' });
    place(lunch, toMin(work.lunchStart), toMin(work.lunchEnd));
    track.append(lunch);
  }
  const hours = el('div', { className: 'hours' });
  for (let m = Math.ceil(from / 60) * 60; m <= to; m += 60) {
    const tick = el('span', { textContent: m / 60 > 12 ? m / 60 - 12 : m / 60 });
    tick.style.left = pos(m);
    hours.append(tick);
  }

  let anchor = null;
  const at = (event) => {
    const box = track.getBoundingClientRect();
    return from + Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1) * (to - from);
  };
  const drag = (event) => {
    const m = at(event);
    // 누른 칸과 지금 칸을 모두 덮는 30분 단위 구간
    const a = Math.max(from, Math.floor(Math.min(anchor, m) / 30) * 30);
    const b = Math.min(to, Math.max(a + 30, Math.ceil(Math.max(anchor, m) / 30) * 30));
    onPick(when.toHhmm(a), when.toHhmm(b));
  };
  track.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || track.closest('.done, .dropped')) return;
    anchor = at(event);
    track.setPointerCapture(event.pointerId);
    drag(event);
  });
  track.addEventListener('pointermove', (event) => { if (anchor !== null) drag(event); });
  for (const name of ['pointerup', 'pointercancel']) track.addEventListener(name, () => { anchor = null; });

  return {
    node: el('div', { className: 'bar', ariaHidden: 'true' }, track, hours),
    show(start, end) {
      off.hidden = !(start && end > start);
      if (!off.hidden) place(off, toMin(start), toMin(end));
    },
  };
}

const SPANS = [['day', '종일'], ['am', '오전'], ['pm', '오후'], ['time', '시간 지정']];

function leaveForm({ fields }) {
  const work = S.settings;
  let spanEnd = ''; // 시작일 칸에 "24~26일"처럼 적었을 때의 끝나는 날
  let span = fields.span;
  const date = dateField(fields.date, '시작일', { onRange: (last) => { spanEnd = last; } });
  const last = dateField(fields.endDate, '종료일');
  const start = timeField(fields.start, '시작 시간');
  const end = timeField(fields.end, '끝나는 시간');
  const kind = el('select', { ariaLabel: '휴가 종류' },
    ...['연차', '병가'].map((t) => el('option', { value: t, textContent: t, selected: t === fields.kind })));
  const reason = el('input', { type: 'text', value: fields.reason, maxLength: 100, placeholder: '비워도 돼요', ariaLabel: '사유' });
  const note = el('p', { className: 'tally', role: 'status' });
  const until = row('까지', last.node);
  const clock = row('시간', start.node, '~', end.node);

  const group = `span-${crypto.randomUUID()}`;
  const choices = SPANS.map(([value]) => el('input', { type: 'radio', name: group, value }));
  const picker = el('div', { className: 'spans', role: 'radiogroup', ariaLabel: '쉬는 시간' },
    ...SPANS.map(([, label], i) => el('label', {}, choices[i], el('span', { textContent: label }))));

  const read = () => ({
    kind: kind.value, span, reason: reason.value, date: date.value,
    endDate: span === 'day' ? last.value : date.value, start: start.value, end: end.value,
  });
  let quiet = false; // 코드가 시간 칸을 채우는 동안에는 구간을 다시 고르지 않는다
  /** 시간이 반차와 딱 맞으면 그 버튼을 켠다. */
  const follow = () => {
    const found = start.value && end.value ? timeoff.spanOf(start.value, end.value, work) : 'time';
    span = found === 'day' ? 'time' : found;
    show();
  };
  const bar = dayBar((a, b) => { fill(a, b); follow(); });
  function fill(a, b) {
    quiet = true;
    start.set(a);
    end.set(b);
    quiet = false;
  }
  function show() {
    choices.forEach((c) => { c.checked = c.value === span; });
    until.hidden = span !== 'day';
    clock.hidden = span === 'day';
    const all = timeoff.rangeOf('day', work);
    bar.show(span === 'day' ? all.start : start.value, span === 'day' ? all.end : end.value);
    const name = span === 'day' || end.value > start.value
      ? timeoff.nameOf(kind.value, span === 'day' ? 'day' : timeoff.spanOf(start.value, end.value, work), start.value, end.value, work) : '';
    const cut = span !== 'day' && last.value > date.value ? ' 시간을 고르면 첫날 하루만 신청돼요.' : '';
    const text = timeoff.summary(read(), work) + cut;
    note.replaceChildren(...(text ? [name && el('b', { textContent: name }), text].filter(Boolean) : []));
  }

  choices.forEach((c) => c.addEventListener('change', () => {
    span = c.value;
    if (span === 'am' || span === 'pm') {
      const r = timeoff.rangeOf(span, work);
      fill(r.start, r.end);
    } else if (span === 'time') {
      // 퇴근 전 두 시간에서 시작한다. 이미 시간을 정해 뒀으면 그대로 둔다.
      if (!start.value || timeoff.spanOf(start.value, end.value, work) !== 'time') fill(when.toHhmm(Math.max(toMin(work.workStart), toMin(work.workEnd) - 120)), work.workEnd);
      start.input.focus();
    }
    show();
  }));
  for (const field of [start, end]) {
    field.onChange = () => { if (!quiet) follow(); };
  }
  kind.addEventListener('input', show);
  last.onChange = show;
  date.onChange = show;

  let before = date.value;
  date.input.addEventListener('input', () => { if (!/~|-|부터/.test(date.input.value)) spanEnd = ''; });
  date.onCommit = (day) => {
    if (!day) return;
    // 하루짜리였으면 종료일도 같이 움직이고, 기간이었으면 그대로 둔다. 기간을 적었으면 종일로 바꾼다.
    if (spanEnd > day) { span = 'day'; last.set(spanEnd); }
    else if (!last.value || last.value < day || last.value === before) last.set(day);
    before = day;
    spanEnd = '';
    show();
  };
  show();
  return {
    read,
    problem: () => date.problem() || (span === 'day' ? last.problem() : start.problem() || end.problem()),
    rows: [row('종류', kind), row('날짜', date.node), until, picker, clock, bar.node, note, row('사유', reason)],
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
    error.textContent = form.problem();
    if (error.textContent) return;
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
  if (f.endDate > f.date) return [f.type, `${shortDate(f.date)} ~ ${shortDate(f.endDate)}`];
  return [f.type, f.start ? `${shortDate(f.date)} ${f.start}~${f.end}` : shortDate(f.date)];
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
