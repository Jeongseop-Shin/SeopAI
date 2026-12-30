'use strict';
/* 서버와 깃 화면이 같이 쓰는 목록: 상태로 거르고, 묶음별로 한 줄씩 보여 주고, 누르면 펼친다. */
const countOf = (items, level) => items.filter((i) => i.level === level).length;
const clockText = (at) => new Date(at).toTimeString().slice(0, 5);
const wordsOf = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);
const hasWords = (words, ...fields) => words.every((w) => fields.join(' ').toLowerCase().includes(w));

/** 상태로 거르는 버튼들. 하나도 없는 상태는 그리지 않는다. */
function ledgerChips(node, items, names, now, pick) {
  node.replaceChildren(...['', ...Object.keys(names)].filter((level) => !level || countOf(items, level)).map((level) => {
    const button = el('button', { type: 'button', className: level, ariaPressed: String(now === level) }, level ? names[level] : '전체', el('small', { textContent: level ? countOf(items, level) : items.length }));
    button.dataset.key = `level/${level}`;
    button.onclick = () => pick(level);
    return button;
  }));
}

/** 한 줄. more는 펼쳤을 때만 넘긴다. */
function ledgerRow({ key, level, state, name, note, noteTitle = '', text, open, toggle, more }) {
  const row = el('button', { type: 'button', ariaExpanded: String(open) },
    el('i', { title: state }), el('b', { textContent: name }), note && el('small', { textContent: note, title: noteTitle }), el('span', { textContent: text }));
  row.dataset.key = key;
  row.onclick = toggle;
  return el('li', { className: level }, row, more && el('div', { className: 'ledger-more' }, more));
}

/** 묶음 이름은 왼쪽, 줄은 오른쪽. groups: [{ name, first, rows }], first면 눈에 띄게 */
const ledgerGroups = (groups) => el('div', { className: 'ledger-groups' }, ...groups.map((g) => el('div', { className: g.first ? 'ledger-group first' : 'ledger-group' },
  el('h3', { textContent: g.name }), el('ul', {}, ...g.rows))));

const factList = (facts) => el('dl', {}, ...facts.filter(Boolean).map(([name, value]) => el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }))));

/** 다시 그려도 키보드 위치를 지킨다. */
function keepFocus(page, draw) {
  const key = document.activeElement?.dataset?.key;
  draw();
  if (key) document.querySelector(`#${page} [data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
