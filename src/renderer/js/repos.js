'use strict';
/*
 * 깃: 깃 서버(Gitea)의 저장소를 보여 준다. PR 머지와 리뷰는 비서 쪽에 신청서를 열고 도장을 받는다.
 * 이 화면을 보는 동안만 2분마다 다시 읽는다.
 */
const GIT_LEVEL = { bad: '빌드 실패', todo: '열린 PR', ok: '그 밖' };
const GIT_EVERY = 2 * 60 * 1000;
const gitNow = { list: null, at: 0, error: '', busy: false, level: '', find: '', open: new Map() }; // open: 펼친 저장소 -> 자세한 내용

function agoText(at) {
  const min = Math.max(0, Math.floor((Date.now() - at) / 60000));
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}시간 전`;
  const day = Math.floor(min / (24 * 60));
  return day < 60 ? `${day}일 전` : day < 730 ? `${Math.floor(day / 30)}개월 전` : `${Math.floor(day / 365)}년 전`;
}
const byWhom = ({ who, at }) => [who, at > 0 && agoText(at)].filter(Boolean).join(', ');
const openGit = (id, pull) => seop.gitOpen(id, pull).catch((err) => toast(err.message));

async function openPrSlip(id, number) {
  try { const slip = await seop.gitPull(id, number); postSlip(slip, slipCard(slip)); } catch (err) { toast(err.message); }
}

const moreList = (title, items) => items.length > 0 && el('section', {}, el('h4', { textContent: title }), el('ul', { className: 'commits' }, ...items));
const moreRow = (title, by, ...rest) => el('li', {}, el('span', {}, title), el('small', { textContent: by }), ...rest);

function repoMore(item, more) {
  if (!more) return el('p', { className: 'dim', textContent: '읽고 있어요.' });
  if (more.error) return el('p', { className: 'error', textContent: more.error });
  const box = document.createDocumentFragment();
  box.append(...[
    moreList('실패한 빌드', more.failed.map((name) => moreRow(name, ''))),
    moreList('열린 PR', more.pulls.map((p) => moreRow(el('button', { type: 'button', className: 'link', textContent: `#${p.number} ${p.title}`, title: '브라우저에서 열기', onclick: () => openGit(item.id, p.number) }), `${p.draft ? '초안, ' : ''}${byWhom(p)}`,
      el('button', { type: 'button', className: 'chip', textContent: '처리', title: '머지, 승인, 댓글', onclick: () => openPrSlip(item.id, p.number) })))),
    moreList(`최근 커밋 (${more.branch})`, more.commits.map((c) => moreRow(c.title, byWhom(c)))),
    moreList('다른 브랜치', more.branches.map((b) => moreRow(b.name, byWhom(b)))),
    !more.branch && el('p', { className: 'dim', textContent: '아직 커밋이 없어요.' }),
    el('div', { className: 'chips' },
      more.branch && el('button', { type: 'button', className: 'chip', textContent: '이번 주에 바뀐 내용 요약', onclick: () => askNow(`${item.name} 저장소에 이번 주에 뭐 바뀌었어?`) }),
      el('button', { type: 'button', className: 'chip', textContent: '브라우저에서 열기', onclick: () => openGit(item.id) })),
  ].filter(Boolean));
  return box;
}

async function openRepo(id) {
  const more = await seop.gitDetail(id).catch((err) => ({ error: err.message }));
  if (!gitNow.open.has(id)) return; // 읽는 사이에 접었다
  gitNow.open.set(id, more);
  paintRepos();
}

function repoRow(item) {
  const open = gitNow.open.has(item.id);
  return ledgerRow({
    key: item.id, level: item.level, state: item.text || '정상', name: item.name,
    note: item.last?.title, noteTitle: item.last ? `${item.last.branch}: ${item.last.title}` : '',
    text: [item.text, item.last?.who, item.at > 0 && agoText(item.at)].filter(Boolean).join(', '), open, more: open && repoMore(item, gitNow.open.get(item.id)),
    toggle: () => {
      if (open) gitNow.open.delete(item.id);
      else { gitNow.open.set(item.id, null); openRepo(item.id); }
      paintRepos();
    },
  });
}

/** 빌드가 깨졌거나 PR이 열린 저장소를 맨 위에 모으고, 나머지는 소유자별로 나눈다. 모두 최근에 바뀐 순서다. */
function repoGroups(rows) {
  const look = [...rows.filter((r) => r.level === 'bad'), ...rows.filter((r) => r.level === 'todo')];
  const owners = new Map();
  for (const r of rows.filter((x) => x.level === 'ok')) owners.set(r.group, [...(owners.get(r.group) || []), r]);
  return [
    ...(look.length ? [{ name: '살펴볼 것', first: true, rows: look.map(repoRow) }] : []),
    ...[...owners].map(([name, list]) => ({ name, rows: list.map(repoRow) })),
  ];
}

function paintRepos() {
  const { list, at, error, busy } = gitNow;
  $('git-at').textContent = at ? `${clockText(at)} 확인` : '';
  $('git-state').textContent = error ? `${error}${list ? ' 아래는 마지막으로 확인한 내용이에요.' : ''}` : list ? '' : '읽고 있어요.';
  $('git-state').classList.toggle('error', Boolean(error));
  $('git-check').disabled = busy;
  $('git-body').hidden = !list;
  if (!list) return;
  keepFocus('page-repos', () => {
    if (gitNow.level && !countOf(list, gitNow.level)) gitNow.level = '';
    ledgerChips($('git-levels'), list, GIT_LEVEL, gitNow.level, (level) => { gitNow.level = level; paintRepos(); });
    const words = wordsOf(gitNow.find);
    const rows = list.filter((r) => (!gitNow.level || r.level === gitNow.level) && hasWords(words, r.id, r.last?.title, r.last?.who, r.last?.branch));
    $('git-list').replaceChildren(rows.length ? ledgerGroups(repoGroups(rows))
      : el('p', { className: 'empty', textContent: list.length ? '조건에 맞는 저장소가 없어요.' : '볼 수 있는 저장소가 없어요. 깃 서버 계정의 권한을 확인해 주세요.' }));
  });
}

async function loadRepos() {
  if (gitNow.busy || !S.git.ready) return;
  gitNow.busy = true;
  paintRepos();
  try {
    const { repos, at } = await seop.gitLook();
    Object.assign(gitNow, { list: repos, at, error: '' });
    for (const id of [...gitNow.open.keys()]) {
      if (repos.some((r) => r.id === id)) openRepo(id);
      else gitNow.open.delete(id);
    }
  } catch (err) { gitNow.error = err.message; }
  gitNow.busy = false;
  paintRepos();
}
/** 연결을 바꾸면 처음부터 다시 읽는다. */
const resetRepos = () => Object.assign(gitNow, { list: null, at: 0, error: '', level: '', open: new Map() });

$('git-check').onclick = () => loadRepos();
$('git-web').onclick = () => openGit();
$('git-find').addEventListener('input', () => { gitNow.find = $('git-find').value; paintRepos(); });
setInterval(() => { if (S.git.ready && pageNow() === 'repos' && !document.hidden) loadRepos(); }, GIT_EVERY);
document.addEventListener('visibilitychange', () => {
  if (S.git.ready && pageNow() === 'repos' && !document.hidden && Date.now() - gitNow.at > GIT_EVERY) loadRepos();
});
