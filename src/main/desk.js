'use strict';
/**
 * 비서가 스스로 찾아볼 때 쓰는 도구들(helper.js가 부른다). 모두 읽기만 한다.
 * PR을 머지하거나 리뷰하는 도구는 신청서를 열 뿐이고, 사용자가 그 말을 직접 했을 때만 내준다.
 */
const WANTS_PR = /머지|병합|합쳐|승인|리뷰|댓글|코멘트|변경\s?요청|반려/;
const VAGUE = /^(?:.{0,2}|수정(?:함|사항)?|변경|작업|커밋|임시|테스트|fix(?:es|ed)?|update[ds]?|wip|temp|test|commit)[.!~\s\d]*$/i;
const PR_ACTS = ['merge', 'approve', 'comment', 'reject'];

const BROKEN = /error|fatal|exception|traceback|panic|killed|refused|denied|오류|실패/i;

const two = (n) => String(n).padStart(2, '0');
const WEEK = '일월화수목금토';
function clock(at) {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}(${WEEK[d.getDay()]}) ${two(d.getHours())}:${two(d.getMinutes())}`;
}
const plain = (s) => String(s || '').toLowerCase().replace(/[\s_\-./]/g, '');
const words = (s) => String(s || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
const hasAny = (list, ...fields) => !list.length || list.some((w) => fields.join(' ').toLowerCase().includes(w));

/** 모델이 부른 이름으로 하나를 고른다. 여럿이거나 없으면 모델이 다시 고르게 이유를 알려 준다. */
function pickByName(list, said, namesOf, kind) {
  const key = plain(said);
  if (!key) throw new Error(`${kind} 이름을 적어야 한다.`);
  const exact = list.filter((i) => namesOf(i).some((n) => plain(n) === key));
  const near = exact.length ? exact : list.filter((i) => namesOf(i).some((n) => plain(n).includes(key)));
  if (near.length === 1) return near[0];
  if (near.length) throw new Error(`"${said}"에 맞는 ${kind}가 여럿이다: ${near.slice(0, 12).map((i) => namesOf(i).at(-1)).join(', ')}. 하나를 골라 다시 부른다.`);
  throw new Error(`"${said}"라는 ${kind}는 없다. 목록에 있는 이름으로 다시 부른다.`);
}

/** 로그는 끝이 중요하다. 마지막 부분을 남기고, 그 앞의 오류 줄도 몇 개 챙긴다. 시각은 이 PC의 시간으로 바꾼다. */
function logTail(raw, query = '') {
  const find = words(query);
  const lines = raw.split('\n').filter((l) => l.trim() && hasAny(find, l))
    .map((l) => l.replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.?\d*Z /, (_, t) => `${clock(`${t}Z`).slice(5)} `).slice(0, 400));
  const tail = [];
  let size = 0;
  while (lines.length && size < 6000) { const l = lines.pop(); tail.unshift(l); size += l.length + 1; }
  const errors = lines.filter((l) => BROKEN.test(l)).slice(-12);
  return `${errors.length ? `앞쪽의 오류 줄:\n${errors.join('\n').slice(0, 2000)}\n\n마지막 로그:\n` : ''}${tail.join('\n')}`;
}

/** 회의 정리는 여러 모양의 칸으로 되어 있다. 글만 꺼내 한 줄씩 적는다. */
function flat(value) {
  if (typeof value === 'string') return value ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((v) => (v && typeof v === 'object' ? [`- ${Object.values(v).filter((x) => typeof x === 'string' && x).join(', ')}`] : flat(v).map((x) => `- ${x}`)));
  return value && typeof value === 'object' ? Object.values(value).flatMap(flat) : [];
}

/**
 * @param git { ready, names, commits, pulls, pull, change, file } 주소를 이미 채운 함수들
 * @param servers { ready, look, why, usage, logs }
 * @param mine { todos, inbox, schedule, meetings, meeting, chats } 이 PC에 있는 것. chats는 전에 묻고 답한 것 [{ q, a, at }]
 * @param openPull (pull, action, note) => 신청서
 */
function createDesk({ git, servers, mine, openPull, now = Date.now }) {
  const NAMES_FOR = 2 * 60 * 1000;
  let kept = { at: 0, list: [] };
  async function repoList() {
    if (now() - kept.at > NAMES_FOR) kept = { list: await git.names(), at: now() };
    return kept.list;
  }
  const repoOf = async (said) => pickByName(await repoList(), said, (r) => [r.name, r.id], '저장소').id;
  const boxes = async () => (await servers.look()).flatMap((s) => (s.down ? [] : s.items.map((i) => ({ ...i, server: s.id, at: s.name }))));
  const boxOf = async (said) => pickByName(await boxes(), said, (i) => [i.name, `${i.at}/${i.name}`], '컨테이너');
  const pullLine = (p) => `${clock(p.at)} | ${p.repo} #${p.number}${p.draft ? ' (초안)' : ''} | ${p.who} | ${p.title}`;
  const repoLink = (id) => ({ text: id.split('/')[1], id });

  const commitLine = (c) => `${clock(c.at)} | ${c.repo} | 브랜치 ${c.branch} | ${c.who} | ${c.sha} | ${c.title}`;
  /** 문제가 있는 컨테이너면 이름이 비슷한 저장소에 최근 올라온 커밋을 같이 준다. 원인을 짚을 때 빠뜨리지 않게. */
  async function recentFor(i) {
    try {
      if (!(await git.ready())) return '';
      const key = plain(`${i.group} ${i.name}`);
      const near = (await repoList()).filter((r) => plain(r.name).length > 2 && key.includes(plain(r.name))).slice(0, 2);
      if (!near.length) return '\n\n이 컨테이너의 코드가 어느 저장소에 있는지는 이름으로 알 수 없다.';
      const list = (await Promise.all(near.map((r) => git.commits({ id: r.id, days: 7, who: '' })))).flat().slice(0, 8);
      // 가장 최근 것은 코드까지 붙여서, 정말 원인인지 바로 보게 한다
      const codes = await Promise.all(list.slice(0, 2).map(async (x) => { const d = await git.change(x.repo, x.sha).catch(() => null); return d ? `\n${x.sha}의 바뀐 코드:\n${d.text.slice(0, 1200)}` : ''; }));
      return `\n\n관련 있어 보이는 저장소(${near.map((r) => r.id).join(', ')})의 최근 7일 커밋:\n${list.map(commitLine).join('\n') || '없음'}${codes.join('')}`;
    } catch { return ''; }
  }

  const gitTools = [
    {
      name: 'commits', args: 'repo, person, days', what: '올라온 커밋. repo를 비우면 모든 저장소를 본다. person은 올린 사람. days는 며칠 전부터인지(오늘만은 1, 어제부터는 2, 이번 주는 7, 비우면 7)',
      label: (a) => `${a.repo || '모든 저장소'}의 ${a.person ? `${a.person}님 ` : ''}커밋`,
      async run(a) {
        const id = a.repo ? await repoOf(a.repo) : '';
        const list = await git.commits({ id, days: a.days || 7, who: a.person || '' });
        const lines = list.slice(0, 80).map(commitLine);
        // "수정"처럼 제목만으로 알 수 없는 커밋은 바뀐 코드를 조금 붙인다. 목록을 뒤에 둬야 모델이 나머지 커밋을 빠뜨리지 않는다
        const codes = [];
        const vague = list.filter((c) => VAGUE.test(c.title)).slice(0, 3);
        for (const c of vague) {
          const diff = await git.change(c.repo, c.sha).catch(() => null);
          if (diff) codes.push(`(참고) ${c.sha}의 바뀐 코드:\n${diff.text.slice(0, 1200)}\n\n`);
        }
        return { text: list.length ? `${codes.join('')}커밋은 모두 ${list.length}개다.\n${lines.join('\n')}` : `최근 ${a.days || 7}일 동안 해당하는 커밋이 없다.`, links: [...new Set(list.map((c) => c.repo))].slice(0, 4).map(repoLink) };
      },
    },
    {
      name: 'pulls', args: 'repo', what: '열린 PR 목록. repo를 비우면 모든 저장소',
      label: (a) => `${a.repo || '모든 저장소'}의 열린 PR`,
      async run(a) {
        const id = a.repo ? await repoOf(a.repo) : '';
        const list = await git.pulls(id);
        // 저장소 하나를 물었으면 무엇을 하는 PR인지도 준다
        const about = id ? await Promise.all(list.slice(0, 4).map((p) => git.pull(id, p.number).then((x) => `\n#${p.number} 설명: ${String(x.body || '없음').slice(0, 600)}`, () => ''))) : [];
        return { text: list.length ? list.map(pullLine).join('\n') + about.join('') : '열린 PR이 없다.', links: list.slice(0, 4).map((p) => ({ text: `${p.repo.split('/')[1]} #${p.number}`, id: p.repo, pull: p.number })) };
      },
    },
    {
      name: 'change', args: 'repo, id', what: '실제로 바뀐 코드. id는 커밋 번호나 PR 번호("#12"). PR이면 설명도 준다',
      label: (a) => `${a.repo || ''} ${a.id || ''}의 바뀐 코드`.trim(),
      async run(a) {
        const id = await repoOf(a.repo);
        const what = String(a.id || '');
        const diff = await git.change(id, what);
        const number = /^#?\d{1,6}$/.test(what) ? Number(what.replace('#', '')) : 0;
        const p = number ? await git.pull(id, number) : null;
        const about = p ? `${pullLine(p)}\n${p.from} -> ${p.into}, ${p.open ? (p.mergeable ? '머지할 수 있음' : '충돌이 있거나 아직 머지할 수 없음') : p.merged ? '이미 머지됨' : '닫힘'}\n설명: ${p.body || '없음'}\n` : '';
        return { text: `${about}바뀐 파일 ${diff.files}개\n${diff.text}`, links: [p ? { text: `${id.split('/')[1]} #${number}`, id, pull: number } : repoLink(id)] };
      },
    },
    {
      name: 'file', args: 'repo, path', what: '저장소의 파일 내용이나 폴더 안의 이름들. path를 비우면 맨 위 폴더. 프로젝트가 무엇인지는 README.md를 본다',
      label: (a) => `${a.repo || ''}의 ${a.path || '파일 목록'}`,
      async run(a) {
        const id = await repoOf(a.repo);
        const got = await git.file(id, a.path || '');
        const readme = got.folder?.find((n) => /^readme(\.\w+)?$/i.test(n)); // 저장소가 무엇인지 묻는 일이 많다
        const intro = readme && !a.path ? await git.file(id, readme).then((r) => `\n\n${readme}의 앞부분:\n${r.text.slice(0, 2500)}`, () => '') : '';
        return { text: got.folder ? got.folder.join('\n') + intro : `${got.text}${got.cut ? '\n(뒤는 줄임)' : ''}`, links: [repoLink(id)] };
      },
    },
  ];

  const pullTool = {
    name: 'pr_slip', args: 'repo, id, action, text', what: `PR을 머지하거나 리뷰하는 신청서를 연다. 사용자가 그렇게 시켰을 때만 쓴다. id는 PR 번호. action은 ${PR_ACTS.join(', ')} 중 하나(머지, 승인, 댓글, 변경 요청). text는 남길 말`,
    label: (a) => `${a.repo || ''} ${a.id || ''} PR`,
    async run(a) {
      const number = Number(String(a.id || '').replace('#', ''));
      const p = await git.pull(await repoOf(a.repo), number);
      if (!p.open) throw new Error(`#${number}은 ${p.merged ? '이미 머지됐다' : '닫혀 있다'}.`);
      return { slip: openPull(p, PR_ACTS.includes(a.action) ? a.action : 'comment', a.text || '') };
    },
  };

  const serverTools = [
    {
      name: 'containers', args: 'query', what: '서버와 컨테이너의 지금 상태. query로 이름을 거를 수 있다',
      label: (a) => (a.query ? `"${a.query}" 컨테이너 상태` : '서버 상태'),
      async run(a) {
        const find = words(a.query);
        const text = (await servers.look()).map((s) => `[${s.name}]${s.down ? ' 상태를 읽지 못함' : ''}\n${s.items.filter((i) => hasAny(find, i.name, i.group, i.image)).map((i) => `${i.name} | ${i.text} | ${i.image}${i.ports.length ? ` | 포트 ${i.ports.join(', ')}` : ''}`).join('\n')}`).join('\n\n');
        return { text, links: [{ text: '서버 화면', page: 'servers' }] };
      },
    },
    {
      name: 'container', args: 'name', what: '컨테이너 하나가 언제 왜 멈췄는지, 몇 번 다시 켜졌는지, 자체 점검 결과, CPU와 메모리. 이상이 있으면 로그 끝부분도 준다',
      label: (a) => `${a.name || ''}의 상태`,
      async run(a) {
        const i = await boxOf(a.name);
        const w = await servers.why(i.server, i.id);
        const use = i.running ? await servers.usage(i.server, i.id).catch(() => null) : null;
        const log = i.level === 'ok' ? '' : logTail(await servers.logs(i.server, i.id, 200).catch(() => '')).slice(-3500);
        const mb = (n) => `${Math.round(n / 1048576)}MB`;
        return { text: [
          `${i.at}/${i.name}: ${i.text}`, `이미지: ${i.image}`, `켜진 때: ${w.started ? clock(`${w.started}Z`) : '없음'}`, w.finished && `마지막으로 멈춘 때: ${clock(`${w.finished}Z`)}`,
          `끝난 번호: ${w.exitCode}${w.exitCode === 137 ? ' (강제로 꺼짐)' : ''}`, `메모리 부족으로 꺼짐: ${w.outOfMemory ? '예' : '아니오'}`, w.error && `도커가 적은 오류: ${w.error}`,
          `다시 켜진 횟수: ${w.restarts}`, w.policy && `재시작 규칙: ${w.policy}`, w.health && `자체 점검 결과: ${w.health}`,
          use && `CPU: 서버 전체의 ${use.cpu.toFixed(1)}%, 메모리: ${mb(use.memory)}${use.limit ? ` / ${mb(use.limit)}` : ''}`,
        log && `\n마지막 로그:\n${log}`,
        ].filter(Boolean).join('\n') + (i.level === 'ok' ? '' : await recentFor(i)), links: [{ text: '서버 화면', page: 'servers' }] };
      },
    },
    {
      name: 'logs', args: 'name, query', what: '컨테이너의 마지막 로그. query를 적으면 그 말이 든 줄만 더 멀리까지 찾는다',
      label: (a) => `${a.name || ''}의 로그`,
      async run(a) {
        const i = await boxOf(a.name);
        const log = logTail(await servers.logs(i.server, i.id, a.query ? 1000 : 300), a.query);
        return { text: (log || '로그가 없다.') + (i.level === 'ok' && !BROKEN.test(log) ? '' : await recentFor(i)), links: [{ text: '서버 화면', page: 'servers' }] };
      },
    },
  ];

  const myTools = [
    {
      name: 'todos', what: '내 할 일 목록', label: () => '할 일',
      run: async () => ({ text: mine.todos().map((t) => `${t.done ? '[끝남]' : '[남음]'} ${[t.date, t.time].filter(Boolean).join(' ') || '날짜 없음'} | ${t.task}`).slice(-150).join('\n') || '할 일이 없다.' }),
    },
    {
      name: 'schedule', what: '내 회의실 예약과 휴가', label: () => '일정',
      run: async () => ({ text: mine.schedule().join('\n') || '예약한 회의실과 휴가가 없다.' }),
    },
    {
      name: 'search', args: 'query, person, days', what: '받은 Teams와 메일, 회의록, 할 일, 일정, 전에 비서에게 묻고 받은 답을 한꺼번에 찾는다. 누가 뭐라고 했는지, 무엇을 언제로 정했는지, 왜 그랬는지 물으면 이것부터 쓴다. query는 찾을 낱말들, person은 보낸 사람',
      label: (a) => `${a.person ? `${a.person}님에게 받은 메시지` : `"${a.query || '전체'}"를 메시지, 회의록, 할 일에서`}`,
      async run(a) {
        const find = words(a.query).filter((w) => w.length > 1);
        const since = a.days ? now() - a.days * 86400000 : 0;
        const count = (list, text) => { const all = plain(text); return list.filter((w) => all.includes(plain(w))).length; };
        const hits = (...fields) => count(find, fields.join(' '));
        // 낱말이 많이 맞는 것부터. 사람만 물었으면 최근 것부터
        const best = (list, most) => list.filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, most).map((x) => x.text);
        const mail = mine.inbox().filter((i) => (!a.person || plain(i.who).includes(plain(a.person))) && Date.parse(i.at) >= since).map((i) => ({
          score: hits(i.who, i.title, i.summary, i.text) + (a.person ? 1 : 0) + (find.length || a.person ? 0 : 1),
          text: `${clock(i.at)} | ${i.kind === 'mail' ? '메일' : 'Teams'} | ${i.who} | ${i.title || i.summary || ''}\n${String(i.text || '').slice(0, 500)}`,
        }));
        const meets = mine.meetings().map((m) => {
          const full = mine.meeting(m.id);
          const notes = flat(m.notes).join('\n');
          const said = (full?.lines || []).map((l) => l.text);
          // 정리에 맞는 줄이 있으면 그 줄의 낱말로도 찾는다. 이유는 정리에 없고 말로만 나온 때가 많다
          const near = [...new Set([...find, ...flat(m.notes).filter((l) => hits(l)).flatMap(words).filter((w) => w.length > 1)])];
          const at = said.map((t, n) => [count(near, t), n]).filter(([k]) => k).sort((x, y) => y[0] - x[0]).slice(0, 4).map(([, n]) => said.slice(Math.max(0, n - 1), n + 2).join(' '));
          return { score: hits(m.title, notes, said.join(' ')), text: `회의 ${m.id} | ${m.date} | ${m.title || '제목 없음'}\n정리: ${notes.slice(0, 700)}\n나온 말: ${at.join(' / ').slice(0, 900)}` };
        });
        const rows = [
          ['받은 메시지', best(mail, 8)], ['회의록', best(meets, 4)],
          ['할 일', best(mine.todos().map((t) => ({ score: hits(t.task), text: `${t.done ? '[끝남]' : '[남음]'} ${t.date || '날짜 없음'} | ${t.task}` })), 10)],
          ['일정', best(mine.schedule().map((l) => ({ score: hits(l), text: l })), 10)],
          ['전에 묻고 받은 답(지금은 달라졌을 수 있다)', best(a.person ? [] : mine.chats().filter((c) => c.at >= since).map((c) => ({ score: hits(c.q, c.a), text: `${clock(c.at)} | 물음: ${c.q.slice(0, 200)}\n답: ${c.a.slice(0, 500)}` })), 3)],
        ];
        const found = rows.filter(([, list]) => list.length);
        return {
          text: found.length ? found.map(([name, list]) => `[${name}]\n${list.join('\n')}`).join('\n\n') : '받은 메시지, 회의록, 할 일, 일정, 지난 대화 어디에도 없다. 낱말을 바꿔 다시 찾거나, 없다고 답한다.',
          links: found.flatMap(([name]) => ({ '받은 메시지': [{ text: '받은함', page: 'inbox' }], 회의록: [{ text: '회의록', page: 'meet' }] }[name] || [])),
        };
      },
    },
    {
      name: 'meetings', what: '회의록 전체 목록과 짧은 정리', label: () => '회의록 목록',
      async run() {
        const list = mine.meetings().map((m) => ({ ...m, brief: flat(m.notes).join(' ') }));
        return { text: list.length ? list.slice(0, 25).map((m) => `${m.id} | ${m.date} | ${m.title || '제목 없음'} | ${m.brief.slice(0, 250)}`).join('\n') : '회의록이 없다.', links: [{ text: '회의록', page: 'meet' }] };
      },
    },
    {
      name: 'meeting', args: 'id, query', what: '회의 하나의 정리와 실제로 한 말. id는 search나 meetings에서 본 것. query를 적으면 그 말이 나온 곳을 준다', label: () => '회의 내용',
      async run(a) {
        const m = mine.meeting(a.id);
        if (!m) throw new Error('그런 회의가 없다. meetings로 번호를 먼저 본다.');
        const find = words(a.query);
        const near = new Set();
        m.lines.forEach((l, n) => { if (find.length && hasAny(find, l.text)) for (let k = n - 2; k <= n + 2; k += 1) near.add(k); });
        const said = (near.size ? m.lines.filter((_, n) => near.has(n)) : m.lines.slice(-60)).map((l) => l.text).join('\n').slice(0, 5000);
        return { text: `${m.date} ${m.title || ''}\n정리:\n${flat(m.notes).join('\n').slice(0, 3000)}\n\n${near.size ? '그 말이 나온 곳' : '마지막에 한 말'}:\n${said}`, links: [{ text: '회의록', page: 'meet' }] };
      },
    },
  ];

  /** 질문에 맞는 도구와, 모델이 알고 시작할 이름들 */
  return async function desk(question) {
    const tools = [...myTools];
    const facts = [`지금: ${clock(now())}`];
    const add = async (one, name, place, more, list) => {
      if (!(await one.ready())) { facts.push(`${name}: 연결하지 않았다. 물으면 설정 > ${place}에서 연결하라고 답한다.`); return; }
      try { facts.push(await list()); tools.push(...more); } catch (err) { facts.push(`${name}: 지금 읽지 못한다(${err.message}). 물으면 이 이유를 답한다.`); }
    };
    await Promise.all([
      add(git, '깃 서버', '깃', [...gitTools, ...(WANTS_PR.test(question) ? [pullTool] : [])], async () => `저장소(최근에 바뀐 순서): ${(await repoList()).slice(0, 150).map((r) => r.id).join(', ') || '없음'}`),
      add(servers, '포테이너', '서버 상태', serverTools, async () => `컨테이너: ${(await boxes()).slice(0, 200).map((i) => `${i.at}/${i.name}${i.level === 'ok' ? '' : `(${i.level === 'bad' ? '이상' : '꺼짐'})`}`).join(', ') || '없음'}`),
    ]);
    facts.push('비서가 따로 시키면 하는 일: 회의실 예약, 휴가 신청, Teams와 메일 보내기, 할 일 추가, PR 머지와 리뷰. 모두 사용자가 도장을 찍어야 실행된다. 서버를 켜고 끄는 일은 하지 않는다.');
    return { tools, facts: facts.join('\n') };
  };
}

module.exports = { createDesk, pickByName, logTail, flat };
