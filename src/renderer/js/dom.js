'use strict';
/* 모든 화면이 같이 쓰는 도구와 상태. */
const $ = (id) => document.getElementById(id);
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

/** 메인 프로세스에서 받아 온 값. 화면은 항상 이 값만 보고 그린다. */
const S = { today: '', settings: {}, todos: [], slips: [], model: { running: false, list: [], current: '' } };

/** 글자는 모두 텍스트로 넣는다. 받은 메시지에 섞인 HTML이 실행되지 않게 하기 위해서다. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null && c !== false && c !== ''));
  return node;
}

const noon = (ymd) => new Date(`${ymd}T12:00:00Z`);
const dayOf = (ymd) => WEEK[noon(ymd).getUTCDay()];
const addDays = (ymd, n) => new Date(noon(ymd).getTime() + n * 864e5).toISOString().slice(0, 10);
const mondayOf = (ymd) => addDays(ymd, -((noon(ymd).getUTCDay() + 6) % 7));
const parts = (ymd) => ymd.split('-').map(Number);
const shortDate = (ymd) => `${parts(ymd)[1]}/${parts(ymd)[2]} (${dayOf(ymd)})`;
const longDate = (ymd) => `${parts(ymd)[1]}월 ${parts(ymd)[2]}일 ${dayOf(ymd)}요일`;
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const whenText = (item) => [item.date && shortDate(item.date), item.time].filter(Boolean).join(' ');

/** 네 글자까지 새기는 도장. 세 글자부터는 두 줄로 나눈다. */
function sealText(text) {
  const half = Math.ceil(text.length / 2);
  return text.length > 2 ? `${text.slice(0, half)}\n${text.slice(half)}` : text;
}

/** 실제로 잡힌 신청만 일정에 보인다. 연습은 신청함에만 남긴다. */
function itemsOn(date) {
  const list = S.todos.filter((t) => t.date === date && !t.done)
    .map((t) => ({ kind: 'todo', time: t.time || '', text: t.task, todo: t }));
  for (const s of S.slips) {
    if (s.status === 'practice') continue;
    const f = s.fields;
    if (s.type === 'room' && f.date === date) {
      list.push({ kind: 'room', time: f.start, text: f.title || f.room || '회의실' });
    }
    if (s.type === 'leave' && f.date <= date && date <= f.endDate) list.push({ kind: 'leave', time: '', text: f.type });
  }
  return list.sort((a, b) => (a.time || '~').localeCompare(b.time || '~'));
}

let toastTimer = 0;
function toast(text, undo) {
  $('toast-text').textContent = text;
  $('toast').hidden = false;
  $('toast-undo').hidden = !undo;
  $('toast-undo').onclick = async () => { $('toast').hidden = true; await undo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000);
}
