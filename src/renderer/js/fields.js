'use strict';
/* 글로 적는 날짜와 시간 칸. 적는 동안 어떻게 알아들었는지 아래에 보여 주고, 아이콘을 누르면 골라 넣을 수도 있다. */
const ICONS = {
  date: 'M3.5 5.5h13v11h-13zM3.5 9h13M7 3v4M13 3v4',
  time: 'M10 3a7 7 0 1 0 0 14a7 7 0 0 0 0-14ZM10 6.5V10l2.5 2',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const art = document.createElementNS(ns, 'svg');
  art.setAttribute('viewBox', '0 0 20 20');
  art.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  art.append(path);
  return art;
}

/**
 * @param read   적은 글 -> 값. 못 읽으면 null
 * @param write  값 -> 칸에 보일 글. read로 다시 읽으면 같은 값이어야 한다
 * @param step   위아래 화살표를 눌렀을 때의 다음 값
 * @param optional 비워도 되는 칸
 */
function typedField({ kind, value, label, example, read, write, step, optional = false }) {
  let now = '';
  let told = null; // 마지막으로 알린 값
  const input = el('input', { type: 'text', ariaLabel: label, placeholder: example, autocomplete: 'off', spellcheck: false });
  const native = el('input', { type: kind, tabIndex: -1, className: 'native', ariaHidden: 'true' });
  if (kind === 'time') native.step = 600;
  const pick = el('button', { type: 'button', tabIndex: -1, className: 'pick', title: '골라 넣기', ariaLabel: `${label} 골라 넣기` }, icon(kind));
  const hint = el('span', { className: 'heard', role: 'status' });
  const node = el('span', { className: `typed ${kind}` }, input, native, pick, hint);
  const field = { node, input, onChange: () => {}, onCommit: () => {} };

  const unread = () => Boolean(input.value.trim()) && !now;
  function show() {
    const typing = document.activeElement === input && input.value !== (now ? write(now) : '');
    hint.textContent = unread() ? `못 읽었어요. 예: ${example}` : typing && now ? write(now) : '';
    hint.classList.toggle('bad', unread());
    input.classList.toggle('missing', !now && (!optional || unread()));
  }
  function tell() {
    show();
    if (now === told) return;
    told = now;
    field.onChange(now);
  }
  function commit() {
    if (now) input.value = write(now);
    tell();
    field.onCommit(now);
  }
  Object.defineProperty(field, 'value', { get: () => now });
  field.set = (next) => {
    now = next || '';
    input.value = now ? write(now) : '';
    tell();
  };
  field.problem = () => (unread() ? `${label} 칸을 못 읽었어요: ${input.value.trim()}` : '');

  input.addEventListener('input', () => { now = read(input.value) || ''; tell(); });
  input.addEventListener('focus', () => input.select());
  // 이미 채워진 칸은 누르면 통째로 고른다. 안 그러면 새로 적은 글이 옛 날짜 사이에 끼어들어 옛 날짜로 읽힌다.
  input.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !now || input.value !== write(now)) return;
    event.preventDefault();
    input.focus();
    input.select();
  });
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') commit();
    const dir = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!dir) return;
    event.preventDefault();
    field.set(step(now, dir));
    field.onCommit(now);
    input.select();
  });
  pick.onclick = () => { native.value = now; native.showPicker(); };
  native.addEventListener('change', () => { field.set(native.value); field.onCommit(now); });

  now = value || '';
  told = now;
  input.value = now ? write(now) : '';
  show();
  return field;
}

/** @param onRange "24~26일"처럼 기간을 적었을 때 끝나는 날을 받는다 */
function dateField(value, label, { onRange, optional } = {}) {
  return typedField({
    kind: 'date', value, label, optional,
    example: onRange ? '12/24, 24~26일' : '12/24, 금요일',
    read(text) {
      const found = when.readDate(text, S.today);
      if (found && found.end > found.start) onRange?.(found.end);
      return found?.start;
    },
    write: (ymd) => (ymd.slice(0, 4) === S.today.slice(0, 4) ? '' : `${parts(ymd)[0]}년 `) + when.formatDate(ymd),
    step: (now, dir) => (now ? addDays(now, dir) : S.today),
  });
}

/** @param lean 오전/오후 없이 적었을 때 어느 쪽으로 볼지. 'start'는 출근, 'end'는 퇴근 */
function timeField(value, label, { lean, optional } = {}) {
  return typedField({
    kind: 'time', value, label, optional,
    example: { start: '9시, 8:30', end: '6시, 18:30' }[lean] || '3시, 15:30',
    read: (text) => when.readTime(text, lean),
    write: when.formatTime,
    step: (now, dir) => when.toHhmm((toMin(now || '09:00') + (now ? dir * 10 : 0) + 1440) % 1440),
  });
}
