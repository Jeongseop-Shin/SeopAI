'use strict';
/* 신청서 양식과 신청함. */
const SLIPS = {
  room: { title: '회의실 예약', form: roomForm, go: '도장 찍고 예약하기' },
  leave: { title: '휴가 신청', form: leaveForm, go: '도장 찍고 신청하기' },
};
const STATUS = {
  practice: '연습', booked: '예약됨', cancelled: '취소함', unsure: '예약됐는지 확인 필요', handed: '다우오피스에서 마무리 필요', done: '마무리함',
  sent: '결재 진행 중', approved: '승인됨', returned: '반려됨',
};
const statusOf = (s) => (s.type === 'leave' && s.status === 'unsure' ? '올라갔는지 확인 필요' : STATUS[s.status]);

const row = (label, ...fields) => el('div', { className: 'row' }, el('span', { textContent: label }), el('div', {}, ...fields));
const seal = () => el('span', { className: 'seal', textContent: sealText(S.settings.seal) });

function roomForm({ fields, practice }) {
  const date = dateField(fields.date, '날짜');
  const start = timeField(fields.start, '시작 시간');
  const end = timeField(fields.end, '끝나는 시간');
  const people = el('input', { type: 'number', min: 1, max: 500, value: fields.people, ariaLabel: '인원', placeholder: '0' });
  const title = el('input', { type: 'text', value: fields.title, maxLength: 100, placeholder: '예: 주간 회의', ariaLabel: '목적' });
  const visitGroup = `visit-${crypto.randomUUID()}`;
  const visits = [['내부미팅', '내부'], ['외부손님미팅', '외부 손님']].map(([value, label]) => {
    const input = el('input', { type: 'radio', name: visitGroup, value, checked: value === (fields.visit || '내부미팅') });
    return el('label', {}, input, el('span', { textContent: label }));
  });
  const visit = el('div', { className: 'spans two', role: 'radiogroup', ariaLabel: '내부 외부 구분' }, ...visits);
  const group = `room-${crypto.randomUUID()}`;
  const box = el('div', { className: `rooms${practice ? '' : ' wide'}` });
  const read = () => ({
    date: date.value, start: start.value, end: end.value, people: people.value, title: title.value,
    visit: visit.querySelector('input:checked').value, roomId: box.querySelector('input:checked')?.value || '', said: fields.said || '',
  });

  const hintText = (text) => el('span', { className: 'dim', textContent: text });
  let turn = 0;
  let timer = 0;
  let picked = ''; // 사람이 직접 고른 방. 시간을 바꿔도 비어 있으면 그대로 둔다
  let missed = ''; // 쓰고 싶었는데 이미 찬 방
  let full = false; // 그 시간에 빈 방이 하나도 없는지
  const guide = el('div', { className: 'near', role: 'status' });

  /** 왜 그 방을 못 쓰는지, 대신 무엇을 할 수 있는지 알려 준다. */
  function showGuide({ rooms, near = [] }) {
    const busy = rooms.filter((r) => !r.free);
    const want = busy.find((r) => r.id === missed);
    const now = rooms.find((r) => r.id === box.querySelector('input:checked')?.value);
    const times = full ? near : want?.near || [];
    const text = [];
    if (full) {
      text.push(el('b', { textContent: '그 시간엔 모든 회의실이 사용 중이에요.' }),
        times.length ? ' 이 시간은 비어 있어요.' : ' 다른 날짜나 시간으로 바꿔 주세요.');
    } else if (want) {
      text.push(el('b', { textContent: `${josa(want.short, '은는')} 이미 예약돼 있어요. (${want.note})` }),
        now ? ` ${josa(now.short, '으로')} 골라 뒀어요.` : '', times.length ? ` 꼭 ${josa(want.short, '을를')} 쓰려면 이 시간이 비어 있어요.` : ' 이 방은 다른 시간에도 빈 데가 없어요.');
    } else if (busy.length) {
      text.push(`${busy.length}곳은 이미 예약돼 있어서 빈 회의실로 골라 뒀어요.`);
    }
    guide.hidden = !text.length;
    guide.replaceChildren(...text, el('div', {}, ...times.map((t) => el('button', {
      type: 'button', title: t.room, textContent: `${t.start}~${t.end}`,
      onclick: () => { if (!full) picked = want.id; start.set(t.start); end.set(t.end); },
    }))));
  }
  async function loadRooms() {
    const my = ++turn;
    let nodes;
    let out = null;
    try {
      out = await seop.rooms(read());
      if (my !== turn || box.closest('.done, .dropped')) return;
      const { rooms } = out;
      const isFree = (id) => rooms.some((r) => r.free && r.id === id);
      const keep = isFree(picked) ? picked : out.pick;
      // 직접 고른 방, 글에서 말한 방, 방금까지 골라져 있던 방 순서로 본다. 그 방이 찼으면 그 이야기를 한다.
      const shown = read().roomId;
      const wish = picked ? [picked] : out.asked?.length ? out.asked : shown ? [shown] : [];
      missed = missed && rooms.some((r) => !r.free && r.id === missed) ? missed : '';
      if (wish.length && !wish.some(isFree)) [missed] = wish;
      else if (wish.some(isFree)) missed = '';
      nodes = rooms.map((room) => el('label', {
        onclick: (event) => {
          if (room.free) return;
          event.preventDefault();
          missed = room.id;
          showGuide(out);
        },
      }, el('input', { type: 'radio', name: group, value: room.id, disabled: !room.free, checked: room.id === keep, onchange: () => { picked = room.id; missed = ''; showGuide(out); } }),
      el('span', {}, room.name, room.note && el('small', { textContent: room.note }))));
      if (out.login) {
        const go = el('button', { type: 'button', className: 'go', textContent: '다우오피스 로그인', onclick: () => seop.login().catch((err) => box.replaceChildren(hintText(err.message))) });
        nodes = [hintText('로그인하면 빈 회의실이 나와요.'), go];
      } else if (!rooms.length) nodes = [hintText('이 인원이 들어갈 회의실이 없어요.')];
      else nodes.unshift(guide);
      full = Boolean(rooms.length) && !out.pick;
    } catch (err) {
      if (my !== turn || box.closest('.done, .dropped')) return;
      full = false;
      nodes = [hintText(err.message)];
    }
    box.replaceChildren(...nodes);
    if (nodes[0] === guide) showGuide(out);
  }
  /** 글자를 치는 동안 다우오피스에 계속 묻지 않도록 잠깐 기다렸다 한 번만 묻는다. */
  function askRooms() {
    clearTimeout(timer);
    if (!date.value || !start.value || !(end.value > start.value)) {
      turn += 1;
      box.replaceChildren(hintText('날짜와 시간을 정하면 빈 회의실이 나와요.'));
      return;
    }
    if (!practice && !box.children.length) box.replaceChildren(hintText('빈 회의실을 찾고 있어요.'));
    timer = setTimeout(loadRooms, practice ? 0 : 300);
  }
  people.addEventListener('input', askRooms);
  document.addEventListener('daou-ready', askRooms);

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
    askRooms();
  }
  for (const field of [date, start, end]) field.onChange = changed;
  changed();

  return {
    read,
    again: () => { picked = read().roomId || picked; askRooms(); }, // 방금 남이 먼저 잡았으면 다시 읽어서 알려 준다
    problem: () => date.problem() || start.problem() || end.problem() || (full ? '그 시간엔 모든 회의실이 사용 중이에요. 다른 시간을 골라 주세요.' : ''),
    rows: [row('날짜', date.node), row('시간', start.node, '~', end.node), el('div', { className: 'lengths' }, ...lengths), row('인원', people, '명'),
      row('회의실', box), row('구분', visit), row('목적', title)],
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

const LEAVES = ['연차', '공가', '경조사', '병가']; // 연습 모드에서 고르는 종류. 실제로는 다우오피스 목록을 쓴다

function leaveForm({ fields, practice }) {
  const work = S.settings;
  let spanEnd = ''; // 시작일 칸에 "24~26일"처럼 적었을 때의 끝나는 날
  let span = fields.span;
  const date = dateField(fields.date, '시작일', { onRange: (last) => { spanEnd = last; } });
  const last = dateField(fields.endDate, '종료일');
  const start = timeField(fields.start, '시작 시간');
  const end = timeField(fields.end, '끝나는 시간');
  const kind = el('select', { ariaLabel: '휴가 종류' });
  function fillKinds(names) {
    const now = kind.value || fields.kind;
    const all = names.includes(now) ? names : [...names, now];
    kind.replaceChildren(...all.map((t) => el('option', { value: t, textContent: t, selected: t === now })));
  }
  fillKinds(practice ? LEAVES : [fields.kind]);
  const reason = el('input', { type: 'text', value: fields.reason, maxLength: 100, placeholder: '비워도 돼요', ariaLabel: '사유' });
  const note = el('p', { className: 'tally', role: 'status' });
  const warns = el('ul', { className: 'warns' });
  const line = el('div', { className: 'line' });
  const lineRow = row('결재선', line);
  const rest = el('p', { className: 'rest', title: '결재 중인 휴가까지 뺀 값이에요' });
  const restRow = row('잔여', rest);
  lineRow.hidden = practice;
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
    plan();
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
    // 실제로 낼 때는 공휴일까지 뺀 날수를 다우오피스 달력으로 센다.
    const { plan } = info || {};
    const whole = plan && span === 'day' && last.value > date.value ? `${plan.total} 신청돼요.` : timeoff.summary(read(), work);
    const text = whole + cut;
    note.replaceChildren(...(text ? [name && el('b', { textContent: name }), text].filter(Boolean) : []));
    warns.replaceChildren(...(plan?.warn || []).map((w) => el('li', { textContent: w })));
    showLeft();
  }

  // 실제로 낼 때만: 다우오피스에서 종류, 결재선, 쉬는 날을 읽어 온다.
  let info = null;
  let busy = !practice;
  let failed = '';
  let turn = 0;
  let timer = 0;
  const separate = () => Boolean(info?.types) && !info.type; // 병가처럼 따로 양식이 있는 휴가
  const dim = (text) => el('span', { className: 'dim', textContent: text });
  function showLine() {
    if (failed) line.replaceChildren(dim(failed));
    else if (!info) line.replaceChildren(dim('지난 휴가의 결재선을 찾고 있어요.'));
    else if (info.login) {
      const error = el('span', { className: 'dim' });
      line.replaceChildren(dim('로그인하면 결재선과 남은 연차가 나와요.'),
        el('button', { type: 'button', className: 'go', textContent: '다우오피스 로그인', onclick: () => seop.login().catch((err) => { error.textContent = err.message; }) }), error);
    } else if (separate()) line.replaceChildren(dim(`${kind.value}는 다우오피스에 따로 양식이 있어서 직접 써야 해요.`));
    else if (!info.line) line.replaceChildren(dim('지난 휴가가 없어서 결재선을 몰라요. 결재 문서까지 만들고 창을 열어 드릴게요.'));
    else {
      line.replaceChildren(el('ol', { title: '가장 최근에 낸 휴가와 똑같이 넣어요' }, ...info.line.people.map((p) => el('li', { title: p.dept },
        el('b', { textContent: p.name }), [p.title, p.type === 'AGREEMENT' && '합의'].filter(Boolean).join(' ')))));
    }
    lineRow.closest('.slip')?.dispatchEvent(new Event('leave-info'));
  }
  /** 지금 남은 연차와, 이걸 내면 얼마나 남는지 */
  function showLeft() {
    const { plan: p, type } = info || {};
    restRow.hidden = type?.remain == null;
    if (restRow.hidden) return;
    const next = type.next ? ` ${shortDate(type.next.date)}에 ${type.next.text} 생길 예정이에요.` : '';
    const text = p?.now && p.left ? `, 이걸 내면 ${p.left} 남아요.` : ''; // 모자라면 위에 따로 알린다
    rest.replaceChildren(...(p && !p.now ? [`다음 연차에서 나가요.${next}`]
      : [el('b', { textContent: type.remainText }), `${text}${p?.later ? ' 내년 날짜는 다음 연차에서 나가요.' : ''}`]));
  }
  /** 올린 뒤에 다우오피스가 새로 계산한 값으로 바꾼다. 바로 안 바뀔 수 있어서 몇 번 다시 본다. */
  async function settled() {
    const before = info?.type?.remain;
    if (practice || before == null || !info.plan?.now) return;
    rest.replaceChildren('다시 확인하고 있어요.');
    let type = null;
    for (let i = 0; i < 5; i += 1) {
      type = (await seop.leave({ kind: kind.value }, true).catch(() => null))?.type || type;
      if (type && type.remain !== before) break;
      await new Promise((done) => { setTimeout(done, 1500); });
    }
    rest.replaceChildren(...(type ? [el('b', { textContent: type.remainText }), ' 남았어요.'] : ['다우오피스에서 확인해 주세요.']));
  }
  let fresh = true; // 신청서를 새로 열었거나 다른 휴가를 올렸으면 기억해 둔 값을 쓰지 않는다
  async function askLeave() {
    const my = ++turn;
    let next = null;
    let error = '';
    try { next = await seop.leave(read(), fresh); fresh = false; } catch (err) { error = err.message; }
    if (my !== turn || lineRow.closest('.done, .dropped')) return;
    info = next;
    failed = error;
    busy = false;
    if (info?.types) fillKinds([...new Set([...info.types.map((t) => t.name), '병가'])]);
    show();
    showLine();
  }
  function plan() {
    if (practice) return;
    turn += 1;
    busy = true;
    if (info) info = { ...info, plan: null };
    clearTimeout(timer);
    timer = setTimeout(askLeave, 300);
  }
  if (!practice) {
    for (const name of ['daou-ready', 'leave-sent']) {
      document.addEventListener(name, () => { if (!lineRow.closest('.done, .dropped')) { fresh = true; plan(); } });
    }
  }

  choices.forEach((c) => c.addEventListener('change', () => {
    span = c.value;
    plan();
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
    field.onChange = () => { if (!quiet) { plan(); follow(); } };
  }
  kind.addEventListener('input', () => { plan(); show(); });
  last.onChange = () => { plan(); show(); };
  date.onChange = () => { plan(); show(); };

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
  showLine();
  plan();
  return {
    separate,
    sent: settled,
    again: plan,
    /** 다우오피스 답을 기다린다. 그 사이에 못 본 결재선이나 주의할 점이 나왔으면 한 번 더 보게 한다. */
    settle: async () => {
      if (practice || !busy) return '';
      const first = !info?.types;
      for (let i = 0; i < 300 && busy; i += 1) await new Promise((next) => { setTimeout(next, 50); });
      if (busy) return '다우오피스가 아직 답하지 않아요. 잠시 뒤에 다시 눌러 주세요.';
      return info?.types && (first || info.plan?.warn.length) ? '위 내용을 확인하고 다시 눌러 주세요.' : '';
    },
    read: () => ({ ...read(), lineKey: info?.lineKey || '' }),
    problem: () => {
      const typed = date.problem() || (span === 'day' ? last.problem() : start.problem() || end.problem());
      if (typed || practice) return typed;
      if (failed) return failed;
      if (info?.login) return '먼저 다우오피스에 로그인해 주세요.';
      return separate() ? '' : info.problem;
    },
    rows: [row('종류', kind), row('날짜', date.node), until, picker, clock, bar.node, note, warns, restRow, row('사유', reason), lineRow],
  };
}

function slipCard(slip) {
  const kind = SLIPS[slip.type];
  const form = kind.form(slip);
  const error = el('p', { className: 'error', role: 'alert' });
  const spot = el('span', { className: 'spot' });
  const go = el('button', { type: 'button', className: 'stamp' }, spot, el('span', { textContent: kind.go }));
  const drop = el('button', { type: 'button', className: 'plain', textContent: '취소' });
  /** 도장을 찍으면 무슨 일이 일어나는지 미리 알려 준다. */
  function promise() {
    if (slip.practice) return '연습, 실제로 신청되지 않아요';
    if (slip.type === 'room') return '도장을 찍으면 실제로 예약돼요';
    if (form.separate()) return '마무리는 다우오피스에서 직접';
    return slip.auto ? '도장을 찍으면 결재요청까지 올라가요' : '결재요청은 직접 눌러요';
  }
  const card = el('article', { className: `slip ${slip.type}`, ariaLabel: `${kind.title} 신청서` },
    el('header', {}, el('h3', { textContent: kind.title }),
      el('small', { textContent: promise() })),
    el('div', { className: 'rows' }, ...form.rows),
    slip.notes.length > 0 && el('ul', { className: 'notes' }, ...slip.notes.map((n) => el('li', { textContent: n }))),
    el('footer', {}, error, el('div', { className: 'stub' }, go, drop)));
  card.addEventListener('leave-info', () => {
    card.querySelector('header small').textContent = promise();
    if (!go.disabled) go.lastChild.textContent = form.separate() ? '도장 찍고 다우오피스 열기' : kind.go;
  });
  const lock = (on) => card.querySelectorAll('input, select, button').forEach((n) => {
    if (on) { n.dataset.was = n.disabled; n.disabled = true; } else n.disabled = n.dataset.was === 'true';
  });

  go.onclick = async () => {
    error.textContent = '';
    go.disabled = true;
    const wait = await form.settle?.();
    go.disabled = false;
    error.textContent = form.problem() || wait || '';
    if (error.textContent) return;
    const fields = form.read();
    const label = go.lastChild.textContent;
    if (!slip.practice && slip.type === 'room') go.lastChild.textContent = '예약하고 있어요. 10초쯤 걸려요.';
    else if (!slip.practice && !form.separate()) go.lastChild.textContent = '신청하고 있어요. 30초쯤 걸려요.';
    lock(true);
    try {
      const done = await seop.approve(slip.id, fields);
      spot.append(seal());
      card.classList.add('done');
      say(reply(done.text));
      form.sent?.();
      if (slip.type === 'leave') document.dispatchEvent(new Event('leave-sent'));
      await refresh();
    } catch (err) {
      lock(false);
      go.lastChild.textContent = label;
      error.textContent = err.message;
      form.again?.(); // 그 사이에 바뀐 것이 있을 수 있으니 다시 읽는다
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
  const error = el('p', { className: 'error', role: 'alert' });
  const button = (textContent, onclick, className = 'plain') => el('button', { type: 'button', className, textContent, onclick });
  const ahead = s.type === 'room' && s.fields.date >= S.today;

  function buttons() {
    const list = [];
    if (['handed', 'unsure', 'done'].includes(s.status)) {
      list.push(button(s.status === 'done' ? '마무리 취소' : '마무리했어요', async () => { S.slips = await seop.setSlipDone(s.id, s.status !== 'done'); paint(); }));
    }
    if (s.docId) {
      list.push(button('결재 문서 보기', async () => { error.textContent = ''; try { await seop.openSlip(s.id); } catch (err) { error.textContent = err.message; } }));
    }
    // 아직 남은 예약의 기록을 지우면 취소된 줄 알 수 있어서, 먼저 예약을 취소하게 한다.
    if (s.status === 'booked' && ahead) list.push(button('예약 취소', confirmCancel));
    else list.push(button('기록 지우기', async () => { S.slips = await seop.removeSlip(s.id); paint(); }));
    actions.replaceChildren(...list);
  }
  function confirmCancel() {
    const yes = button('예약 취소하기', async () => {
      error.textContent = '';
      yes.disabled = no.disabled = true;
      yes.textContent = '취소하고 있어요';
      try {
        S.slips = await seop.cancelBooking(s.id);
        paint();
        toast('다우오피스 예약을 취소했어요');
      } catch (err) {
        error.textContent = err.message;
        buttons();
      }
    }, 'go');
    const no = button('그대로 두기', buttons);
    actions.replaceChildren(el('span', { className: 'ask', textContent: '실제 예약이 취소돼요.' }), no, yes);
  }
  buttons();
  return el('article', { className: `record ${s.type} ${s.status}` },
    seal(),
    el('div', {},
      el('p', { className: 'kind', textContent: SLIPS[s.type].title }),
      el('h3', { textContent: name }),
      el('p', { textContent: [time, ...more.map((get) => get(s.fields))].filter(Boolean).join(', ') }),
      el('p', { className: 'state', textContent: statusOf(s) }), error),
    actions);
}

function paintSlips() {
  $('slips').replaceChildren(...(S.slips.length ? S.slips.map(recordCard)
    : [el('p', { className: 'empty', textContent: '아직 도장을 찍은 신청서가 없어요. 오른쪽 비서에게 "금요일 3시 회의실 잡아줘"라고 시켜 보세요.' })]));
  $('recent').replaceChildren(...(S.slips.length ? S.slips.slice(0, 4).map((s) => {
    const [name, time] = slipLine(s);
    return el('button', { type: 'button', className: `recent ${s.type}`, onclick: () => openPage('slips') },
      el('b', { textContent: name }), el('span', { textContent: time }), el('small', { textContent: statusOf(s) }));
  }) : [el('p', { className: 'empty', textContent: '도장을 찍으면 여기에 남아요.' })]));
}
