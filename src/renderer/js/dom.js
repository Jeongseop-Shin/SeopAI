'use strict';
/* 모든 화면이 같이 쓰는 도구와 상태. */
const $ = (id) => document.getElementById(id);
const { WEEK, addDays, mondayOf, toMin } = when;

/** Windows와 Mac에서 다르게 보여 줄 것들 */
const MAC = seop.platform === 'darwin';
document.documentElement.dataset.os = MAC ? 'mac' : 'win';
const OS = {
  hotkey: MAC ? '⌘+Shift+Space' : 'Ctrl+Shift+Space',
  noteHelp: MAC
    ? '시스템 설정 > 알림에서 SeopAI를 허용하고 집중 모드를 꺼 주세요. npm start로 켰으면 이름이 Electron으로 보여요.'
    : 'Windows 설정의 시스템 > 알림에서 SeopAI를 켜고 방해 금지를 꺼 주세요.',
  trayPause: MAC
    ? '메뉴 막대의 SeopAI 아이콘 메뉴에서도 멈출 수 있어요'
    : '작업 표시줄 오른쪽 아래 SeopAI 아이콘을 오른쪽 클릭해도 멈출 수 있어요',
  micHelp: MAC
    ? '시스템 설정 > 개인정보 보호 및 보안 > 마이크에서 SeopAI를 켜 주세요. npm start로 켰으면 터미널을 켜야 해요.'
    : 'Windows 설정 > 개인 정보 > 마이크에서 데스크톱 앱의 마이크 사용을 켜 주세요.',
};

/** 메인 프로세스에서 받아 온 값. 화면은 항상 이 값만 보고 그린다. */
const S = { today: '', settings: { problems: [], missing: {} }, todos: [], slips: [], outside: { rooms: [], leaves: [] }, away: { people: 0, list: [] }, daou: {}, ms: { ready: false, account: null, watch: {} }, inbox: [], server: { ready: false }, git: { ready: false }, model: { running: false, list: [], current: '' } };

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

/** 받침에 맞는 조사. josa('가나홀', '은는') -> 가나홀은. 숫자로 끝나도 읽는 소리에 맞춘다. */
function josa(word, pair) {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  const tail = code >= 0 && code < 11172 ? code % 28 : '0136'.includes(last) ? 1 : '178'.includes(last) ? 8 : 0;
  if (pair === '으로') return word + (tail && tail !== 8 ? '으로' : '로');
  return word + pair[tail ? 0 : 1];
}

const noon = (ymd) => new Date(`${ymd}T12:00:00Z`);
const dayOf = (ymd) => WEEK[noon(ymd).getUTCDay()];
const parts = (ymd) => ymd.split('-').map(Number);
const shortDate = (ymd) => `${parts(ymd)[1]}/${parts(ymd)[2]} (${dayOf(ymd)})`;
const longDate = (ymd) => `${parts(ymd)[1]}월 ${parts(ymd)[2]}일 ${dayOf(ymd)}요일`;
const whenText = (item) => [item.date && shortDate(item.date), item.time].filter(Boolean).join(' ');

/** 네 글자까지 새기는 도장. 세 글자부터는 두 줄로 나눈다. */
function sealText(text) {
  const half = Math.ceil(text.length / 2);
  return text.length > 2 ? `${text.slice(0, half)}\n${text.slice(half)}` : text;
}

/** 실제로 잡힌 신청과 다우오피스에서 가져온 것만 일정에 보인다. 연습과 취소한 것은 신청함에만 남긴다. */
function itemsOn(date) {
  const list = S.todos.filter((t) => t.date === date && !t.done)
    .map((t) => ({ kind: 'todo', time: t.time || '', text: t.task, todo: t }));
  for (const s of S.slips) {
    if (['practice', 'cancelled', 'unsure', 'returned'].includes(s.status)) continue;
    const f = s.fields;
    if (s.type === 'room' && f.date === date) {
      list.push({ kind: 'room', time: f.start, end: f.end, text: f.title || f.room || '회의실', where: f.title && f.room });
    }
    if (s.type === 'leave' && f.date <= date && date <= f.endDate) list.push({ kind: 'leave', time: f.start || '', end: f.end || '', text: f.type, where: s.status === 'sent' ? '결재 진행 중' : '' });
  }
  for (const r of S.outside.rooms) {
    if (r.date > date || date > r.endDate) continue;
    const first = r.date === date;
    list.push({ kind: 'room', time: first ? r.start : '', end: first ? r.end : '', text: r.title || r.room || '회의실', where: r.title && r.room });
  }
  for (const l of S.outside.leaves) {
    for (const d of l.days) if (d.date === date) list.push({ kind: 'leave', time: d.start, end: d.end, text: d.name, where: l.status === 'sent' ? '결재 진행 중' : '' });
  }
  return list.sort((a, b) => (a.time || '~').localeCompare(b.time || '~'));
}

/** 휴가 일정에 보일 것. 내 휴가가 맨 앞이고, 다른 사람은 여러 날이면 주말을 뺀다. 휴가 종류는 내 것만 안다. */
function awayOn(date) {
  const mine = itemsOn(date).filter((x) => x.kind === 'leave')
    .map((x) => ({ me: true, name: '나', part: x.text, start: x.time, end: x.end, waiting: Boolean(x.where) }));
  return [...mine, ...S.away.list.filter((a) => a.date <= date && date <= a.endDate && (a.date === a.endDate || ![0, 6].includes(when.weekday(date))))];
}

const unsaved = new Set(); // 아직 저장하지 않은 것
/** 적는 동안에는 기다렸다가, 손을 멈추면 한 번만 저장하는 함수를 만든다. */
function saveSoon(save, wait = 400) {
  let timer = 0;
  const now = () => { clearTimeout(timer); unsaved.delete(now); save(); };
  return () => { clearTimeout(timer); timer = setTimeout(now, wait); unsaved.add(now); };
}
const saveNow = () => [...unsaved].forEach((run) => run());
window.addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

let toastTimer = 0;
function toast(text, undo) {
  $('toast-text').textContent = text;
  $('toast').hidden = false;
  $('toast-undo').hidden = !undo;
  $('toast-undo').onclick = async () => { $('toast').hidden = true; await undo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000);
}
