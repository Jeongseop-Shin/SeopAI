'use strict';
/*
 * 서버: 포테이너의 컨테이너 목록을 보기 전용으로 보여 준다. 켜고 끄는 버튼은 두지 않는다.
 * 이 화면을 보는 동안만 30초마다 다시 확인한다. 사용량은 줄을 펼쳤을 때 그 컨테이너만 묻는다.
 */
const LEVEL = { ok: '정상', bad: '이상', off: '꺼짐' };
const SRV_EVERY = 30 * 1000;
const srv = { servers: null, at: 0, error: '', busy: false, server: 0, level: '', find: '', open: new Map() }; // open: 펼친 줄 -> 사용량

const countOf = (items, level) => items.filter((i) => i.level === level).length;
const countText = (items) => ['bad', 'off', 'ok'].filter((l) => countOf(items, l)).map((l) => `${LEVEL[l]} ${countOf(items, l)}`).join(', ');
const clockText = (at) => new Date(at).toTimeString().slice(0, 5);
const sizeText = (bytes) => (bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(bytes >= 10 * 2 ** 30 ? 0 : 1)}GB` : `${Math.round(bytes / 2 ** 20)}MB`);
const keyOf = (server, item) => `${server.id}/${item.id}`;

/** 위쪽 탭. 서버가 하나뿐이면 고를 것이 없어서 그리지 않는다. */
function serverTabs(list) {
  if (list.length < 2) return [];
  return [{ id: 0, name: '모든 서버', items: [] }, ...list].map((server) => {
    const bad = countOf(server.items, 'bad');
    const tab = el('button', { type: 'button', ariaPressed: String(srv.server === server.id) }, server.name,
      bad > 0 && el('i', { textContent: bad, title: `이상 ${bad}개` }),
      server.down && el('i', { textContent: '!', title: '상태를 읽지 못했어요' }));
    tab.dataset.key = `tab/${server.id}`;
    tab.onclick = () => { srv.server = server.id; paintServers(); };
    return tab;
  });
}

function detailOf(item, usage) {
  const pair = (name, value) => el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }));
  const use = (text) => (!item.running ? '켜져 있을 때만 나와요' : usage?.error ? '읽지 못했어요' : usage ? text(usage) : '재고 있어요');
  return el('dl', {},
    pair('CPU', use((u) => `서버 전체의 ${u.cpu < 10 ? u.cpu.toFixed(1) : Math.round(u.cpu)}%`)),
    pair('메모리', use((u) => `${sizeText(u.memory)}${u.limit ? ` / ${sizeText(u.limit)}` : ''}`)),
    pair('포트', item.ports.join(', ') || '밖으로 연 포트 없음'),
    pair('이미지', item.image),
    pair('ID', item.id));
}

async function measure(server, item) {
  const key = keyOf(server, item);
  if (!item.running) return;
  const usage = await seop.serverUsage(server.id, item.id).catch((err) => ({ error: err.message }));
  if (!srv.open.has(key)) return; // 재는 사이에 접었다
  srv.open.set(key, usage);
  paintServers();
}

/** 컨테이너 한 줄. 누르면 사용량과 세부 내용이 펼쳐진다. */
function serverRow(server, item) {
  const key = keyOf(server, item);
  const open = srv.open.has(key);
  const ports = [...new Set(item.ports.map((p) => p.split(' ')[0]))];
  const row = el('button', { type: 'button', ariaExpanded: String(open) },
    el('i', { title: LEVEL[item.level] }),
    el('b', { textContent: item.name }),
    ports.length > 0 && el('small', { textContent: `:${ports.slice(0, 3).join(' :')}${ports.length > 3 ? ` 외 ${ports.length - 3}개` : ''}`, title: '밖으로 연 포트' }),
    el('span', { textContent: item.text.replace(/^켜진 지 (.+)$/, '$1째') }));
  row.dataset.key = key;
  row.onclick = () => {
    if (open) srv.open.delete(key);
    else { srv.open.set(key, null); measure(server, item); }
    paintServers();
  };
  return el('li', { className: item.level }, row, open && detailOf(item, srv.open.get(key)));
}

/** 이상한 것을 맨 위에 모으고, 나머지는 묶음별로 나눈다. 묶음이 없는 것은 맨 아래. */
function groupsOf(rows) {
  const groups = new Map();
  for (const i of rows) {
    const name = i.level === 'bad' ? '살펴볼 것' : i.group || '묶음 없음';
    const rank = i.level === 'bad' ? 0 : i.group ? 1 : 2;
    const id = `${rank}/${name}`;
    if (!groups.has(id)) groups.set(id, { name, rank, rows: [] });
    groups.get(id).rows.push(i);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

function paintServers() {
  const list = srv.servers;
  $('srv-at').textContent = srv.at ? `${clockText(srv.at)} 확인` : '';
  $('srv-state').textContent = srv.error ? `${srv.error}${srv.at ? ' 아래는 마지막으로 확인한 내용이에요.' : ''}` : list ? '' : '확인하고 있어요.';
  $('srv-state').classList.toggle('error', Boolean(srv.error));
  $('srv-check').disabled = srv.busy;
  $('srv-body').hidden = !list;
  if (!list) return;

  const focused = document.activeElement?.dataset?.key; // 다시 그려도 키보드 위치를 지킨다
  if (!list.some((s) => s.id === srv.server)) srv.server = 0;
  $('srv-tabs').replaceChildren(...serverTabs(list));

  const here = list.filter((s) => !srv.server || s.id === srv.server);
  const all = here.flatMap((s) => s.items);
  if (srv.level && !countOf(all, srv.level)) srv.level = '';
  $('srv-levels').replaceChildren(...['', 'bad', 'off', 'ok'].filter((level) => !level || countOf(all, level)).map((level) => {
    const button = el('button', { type: 'button', className: level, ariaPressed: String(srv.level === level) }, level ? LEVEL[level] : '전체', el('small', { textContent: level ? countOf(all, level) : all.length }));
    button.dataset.key = `level/${level}`;
    button.onclick = () => { srv.level = level; paintServers(); };
    return button;
  }));

  const words = srv.find.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (i) => (!srv.level || i.level === srv.level) && words.every((w) => `${i.name} ${i.group} ${i.image} ${i.ports.join(' ')}`.toLowerCase().includes(w));
  const picky = srv.level || words.length;
  const shown = here.map((s) => ({ ...s, rows: s.items.filter(fits) })).filter((s) => s.rows.length || (s.down && !picky));
  const spec = ({ host }) => [host.cpu && `CPU ${host.cpu}코어`, host.memory && `메모리 ${sizeText(host.memory)}`].filter(Boolean).join(', ');
  $('srv-list').replaceChildren(...shown.map((s) => el('section', {},
    el('h2', {}, s.name, el('small', { textContent: spec(s) })),
    s.down ? el('p', { className: 'empty', textContent: '이 서버는 상태를 읽지 못했어요. 꺼져 있거나 포테이너와 연결이 끊겼을 수 있어요.' })
      : el('div', { className: 'srv-groups' }, ...groupsOf(s.rows).map((g) => el('div', { className: g.rank ? 'srv-group' : 'srv-group bad' },
        el('h3', { textContent: g.name }), el('ul', {}, ...g.rows.map((i) => serverRow(s, i)))))))));
  if (!shown.length) $('srv-list').append(el('p', { className: 'empty', textContent: all.length ? '조건에 맞는 컨테이너가 없어요.' : '볼 수 있는 컨테이너가 없어요. 포테이너 계정의 권한을 확인해 주세요.' }));
  if (focused) document.querySelector(`#page-servers [data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

async function loadServers() {
  if (srv.busy || !S.server.ready) return;
  srv.busy = true;
  paintServers();
  try {
    Object.assign(srv, await seop.serverLook(), { error: '' });
    const now = new Map(srv.servers.flatMap((s) => s.items.map((i) => [keyOf(s, i), [s, i]])));
    for (const key of [...srv.open.keys()]) {
      if (now.has(key)) measure(...now.get(key));
      else srv.open.delete(key); // 새로 만들어져서 ID가 바뀌었다
    }
  } catch (err) {
    srv.error = err.message;
  }
  srv.busy = false;
  paintServers();
}

$('srv-check').onclick = loadServers;
$('srv-portainer').onclick = () => seop.openServer().catch((err) => toast(err.message));
$('srv-find').addEventListener('input', () => { srv.find = $('srv-find').value; paintServers(); });
setInterval(() => { if (pageNow() === 'servers' && !document.hidden) loadServers(); }, SRV_EVERY);
document.addEventListener('visibilitychange', () => {
  if (pageNow() === 'servers' && !document.hidden && Date.now() - srv.at > SRV_EVERY) loadServers();
});
