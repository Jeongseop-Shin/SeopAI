'use strict';
/**
 * 깃 서버(Gitea)에서 저장소 상태를 읽는다: 최근 커밋, 열린 PR, 자동 빌드 결과.
 * 토큰을 다루고 요청을 보내는 일은 reader.js가 한다. 바꾸는 일은 맨 아래 act 하나뿐이고, 도장을 찍었을 때만 부른다.
 */
const { missing } = require('./company');
const { createReader } = require('./reader');
const { mask } = require('./mask');

const PAGE = 50; // Gitea가 한 번에 주는 최대
const MOST = 300;
const CLOSELY = 60; // 최근에 바뀐 이만큼만 커밋과 빌드까지 본다. 나머지는 바뀐 날짜만 보여 준다
const AT_ONCE = 6;
const ID = /^(?!.*\.\.)[\w.-]+\/[\w.-]+$/;

/** 한꺼번에 너무 많이 묻지 않게 나눠서 한다. */
async function each(list, run) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
    while (next < list.length) { const n = next; next += 1; out[n] = await run(list[n]); }
  }));
  return out;
}

const text = (value, most = 100) => String(value || '').slice(0, most);
const time = (value) => { const at = Date.parse(value); return at > 0 ? at : 0; };
const firstLine = (message) => text(String(message || '').trim().split('\n')[0], 200);
const personOf = (user) => text(user?.full_name || user?.login, 60);

/** bad: 자동 빌드 실패, todo: 열린 PR이 있음, ok: 그 밖 */
function judge({ prs, build }) {
  const broken = build === 'failure' || build === 'error';
  return {
    level: broken ? 'bad' : prs ? 'todo' : 'ok',
    text: [broken && '빌드 실패', build === 'pending' && '빌드 중', prs > 0 && `열린 PR ${prs}`].filter(Boolean).join(', '),
  };
}

const ACTIONS = { merge: 'merge', approve: 'APPROVED', comment: 'COMMENT', reject: 'REQUEST_CHANGES' };
const REFUSED = {
  403: '토큰이나 계정에 쓰기 권한이 없어요. 깃 서버에서 repository 권한을 읽음 및 쓰기(Read and Write)로 고른 토큰을 새로 만들어 설정 > 깃에 넣어 주세요.',
  404: 'PR을 찾지 못했어요. 이미 닫혔거나 볼 권한이 없을 수 있어요.',
  405: '지금은 머지할 수 없어요. 충돌이 있거나, 승인이나 빌드 통과가 더 필요할 수 있어요. 깃 서버에서 확인해 주세요.',
  409: 'PR을 여신 뒤에 새 커밋이 올라왔거나 충돌이 생겼어요. 바뀐 내용을 다시 보고 해 주세요.',
  422: '깃 서버가 받아 주지 않았어요. 내가 올린 PR은 스스로 승인할 수 없어요.',
  423: '보관된 저장소라 바꿀 수 없어요.',
};

const toBranch = (b) => ({ name: text(b.name), sha: text(b.commit?.id, 64), title: firstLine(b.commit?.message), who: text(b.commit?.author?.name || b.commit?.author?.username, 60), at: time(b.commit?.timestamp) });
const toCommit = (c) => ({ sha: text(c.sha, 10), title: firstLine(c.commit?.message), who: personOf(c.author) || text(c.commit?.author?.name, 60), at: time(c.commit?.author?.date) });
const toPull = (p) => ({ number: Number(p.number), title: text(p.title, 200), who: personOf(p.user), at: time(p.created_at), draft: Boolean(p.draft) });

const NOISE = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|composer\.lock|Cargo\.lock|go\.sum)$|\.(?:min\.(?:js|css)|map|svg|snap)$/i;
/** 바뀐 코드를 모델이 읽을 만큼만 줄인다. 자동으로 만든 파일은 이름만 남기고, 큰 파일은 앞부분만 남긴다. */
function shortDiff(diff, most = 7500) {
  const files = String(diff).split(/^(?=diff --git )/m).filter((f) => f.startsWith('diff --git ')).map((raw) => {
    const name = raw.match(/^diff --git "?a\/.*?"? "?b\/(.*?)"?$/m)?.[1] || '이름 모름';
    const lines = raw.split('\n');
    const count = (mark) => lines.filter((l) => l[0] === mark && !l.startsWith(mark.repeat(3))).length;
    return { name, add: count('+'), del: count('-'), body: lines.slice(Math.max(0, lines.findIndex((l) => l.startsWith('@@')))).join('\n'), quiet: NOISE.test(name) || /^Binary files|^GIT binary patch/m.test(raw) };
  });
  const head = files.slice(0, 40).map((f) => `${f.name} (+${f.add} -${f.del})`).join('\n') + (files.length > 40 ? `\n외 ${files.length - 40}개` : '');
  const shown = files.filter((f) => !f.quiet && f.add + f.del > 0);
  const each1 = Math.max(600, Math.floor(most / Math.max(1, shown.length)));
  let left = most;
  const parts = [];
  for (const f of shown) {
    if (left < 200) break;
    const body = f.body.slice(0, Math.min(each1, left));
    left -= body.length;
    parts.push(`--- ${f.name}\n${body}${body.length < f.body.length ? '\n(줄임)' : ''}`);
  }
  return { files: files.length, head, text: mask(`${head}\n\n${parts.join('\n')}`) };
}

function createGitea({ file, lock }) {
  const reader = createReader({ file, lock, name: '깃 서버', place: '깃', address: 'gitUrl', headers: (token) => ({ Authorization: `token ${token}` }) });

  /** 볼 수 있는 저장소들, 최근에 바뀐 것부터 */
  async function all(url, token) {
    const out = [];
    let full = 0;
    for (let page = 1; out.length < MOST; page += 1) {
      let got;
      try {
        got = await reader.get(url, token, `v1/repos/search?sort=updated&order=desc&archived=false&limit=${PAGE}&page=${page}`);
      } catch (err) {
        if (err.status === 403) throw Object.assign(new Error('이 토큰으로는 저장소를 볼 수 없어요. 토큰을 만들 때 repository 권한을 읽음(Read)으로 골라 주세요.'), { login: true });
        throw err.status === 404 ? reader.wrong() : err;
      }
      if (!Array.isArray(got?.data)) throw reader.wrong();
      out.push(...got.data);
      full = full || got.data.length; // 서버가 한 번에 주는 양을 더 줄여 뒀을 수 있다
      if (!got.data.length || got.data.length < full) break;
    }
    return out.filter((r) => ID.test(r.full_name)).map((r) => ({
      id: r.full_name, name: text(r.name), group: text(r.full_name.split('/')[0]),
      prs: Number(r.open_pr_counter) || 0, at: time(r.updated_at),
    }));
  }

  /** 그사이 지워진 저장소는 없는 것으로 본다. Gitea는 빈 저장소에 빈 목록 대신 null을 준다. */
  async function some(url, token, where, none = []) {
    try {
      const got = await reader.get(url, token, `v1/repos/${where}`);
      return got && Array.isArray(got) === Array.isArray(none) ? got : none;
    } catch (err) {
      if (err.login || (err.offline && !err.late)) throw err; // 저장소 하나가 느리다고 전체를 멈추지 않는다
      return none;
    }
  }
  /** Gitea는 최근에 커밋한 브랜치부터 준다. */
  const branches = async (url, token, id, limit) => (await some(url, token, `${id}/branches?limit=${limit}`)).map(toBranch).sort((a, b) => b.at - a.at);
  const build = (url, token, id, sha) => (sha ? some(url, token, `${id}/commits/${encodeURIComponent(sha)}/status`, {}) : {});

  return {
    ready: reader.ready,
    forget: reader.forget,

    /** 토큰이 맞는지 물어보고 맞을 때만 저장한다. @returns 볼 수 있는 저장소 수 */
    async connect(url, token) {
      const key = reader.clean(url, token);
      const found = await all(url, key);
      await reader.keep(url, key);
      return found.length;
    },

    /** 저장소마다 가장 최근 커밋(어느 브랜치든), 열린 PR 수, 빌드 결과 */
    async look(url, closely = CLOSELY) {
      const token = await reader.token(url);
      const list = await all(url, token);
      const close = await each(list.slice(0, closely), async (repo) => {
        const [last] = await branches(url, token, repo.id, 5);
        const { state = '' } = await build(url, token, repo.id, last?.sha);
        return { ...repo, ...judge({ prs: repo.prs, build: state }), last: last ? { title: last.title, who: last.who, branch: last.name } : null, at: last?.at || repo.at };
      });
      return [...close, ...list.slice(closely).map((repo) => ({ ...repo, ...judge(repo), last: null }))].sort((a, b) => b.at - a.at);
    },

    /** 저장소 하나를 자세히: 열린 PR, 실패한 빌드, 최근에 바뀐 브랜치의 커밋 */
    async detail(url, id) {
      if (!ID.test(id)) throw new Error('없는 저장소예요.');
      const token = await reader.token(url);
      const [found, pulls] = await Promise.all([
        branches(url, token, id, 20),
        some(url, token, `${id}/pulls?state=open&sort=recentupdate&limit=10`),
      ]);
      const [last, ...others] = found;
      const [status, commits] = await Promise.all([
        build(url, token, id, last?.sha),
        last ? some(url, token, `${id}/commits?sha=${encodeURIComponent(last.name)}&limit=8&stat=false&verification=false&files=false`) : [],
      ]);
      const failed = (Array.isArray(status.statuses) ? status.statuses : []).filter((s) => ['failure', 'error'].includes(s.status)).map((s) => text(s.context));
      return {
        id, name: text(id.split('/')[1]), group: text(id.split('/')[0]), branch: last?.name || '',
        ...judge({ prs: pulls.length, build: status.state }),
        failed: [...new Set(failed)].slice(0, 5), pulls: pulls.map(toPull), commits: commits.map(toCommit),
        branches: others.slice(0, 5).map(({ sha, ...rest }) => rest),
      };
    },

    /** 볼 수 있는 저장소 이름들. 빠르게 훑을 때 쓴다. */
    names: async (url) => all(url, await reader.token(url)),

    /**
     * 며칠 사이에 올라온 커밋. 모든 브랜치를 본다.
     * @param id 저장소. 안 주면 그동안 바뀐 저장소를 모두 본다(최대 20개)
     * @param who 이 사람이 올린 것만
     */
    async commits(url, { id = '', days = 7, who = '' }) {
      if (id && !ID.test(id)) throw new Error('없는 저장소예요.');
      const token = await reader.token(url);
      const since = Date.now() - Math.min(Math.max(days, 1), 365) * 24 * 60 * 60 * 1000;
      const ids = id ? [id] : (await all(url, token)).filter((r) => r.at >= since).slice(0, 20).map((r) => r.id);
      const found = await each(ids, async (repo) => {
        const seen = new Map();
        for (const b of (await branches(url, token, repo, 20)).filter((x) => x.at >= since).slice(0, 5)) {
          const list = await some(url, token, `${repo}/commits?sha=${encodeURIComponent(b.name)}&since=${encodeURIComponent(new Date(since).toISOString())}&limit=50&stat=false&verification=false&files=false`);
          for (const c of list.map(toCommit)) if (c.at >= since && !seen.has(c.sha)) seen.set(c.sha, { repo, branch: b.name, ...c });
        }
        return [...seen.values()];
      });
      const key = who.replace(/\s/g, '').toLowerCase();
      return found.flat().filter((c) => !key || c.who.replace(/\s/g, '').toLowerCase().includes(key)).sort((a, b) => b.at - a.at);
    },

    /** 열린 PR. id를 안 주면 PR이 열린 저장소를 모두 본다(최대 20개) */
    async pulls(url, id = '') {
      if (id && !ID.test(id)) throw new Error('없는 저장소예요.');
      const token = await reader.token(url);
      const ids = id ? [id] : (await all(url, token)).filter((r) => r.prs).slice(0, 20).map((r) => r.id);
      return (await each(ids, async (repo) => (await some(url, token, `${repo}/pulls?state=open&sort=recentupdate&limit=20`)).map((p) => ({ repo, ...toPull(p) })))).flat();
    },

    /** PR 하나 */
    async pull(url, id, number) {
      if (!ID.test(id) || !Number.isInteger(number) || number < 1) throw new Error('없는 PR이에요.');
      const p = await reader.get(url, await reader.token(url), `v1/repos/${id}/pulls/${number}`).catch((err) => { throw err.status === 404 ? new Error(`${id}에 #${number} PR이 없어요.`) : err; });
      return {
        repo: id, ...toPull(p), body: mask(text(p.body, 1500)), open: p.state === 'open' && !p.merged, merged: Boolean(p.merged), mergeable: Boolean(p.mergeable),
        from: text(p.head?.ref), into: text(p.base?.ref), sha: text(p.head?.sha, 64), files: Number(p.changed_files) || 0, add: Number(p.additions) || 0, del: Number(p.deletions) || 0,
      };
    },

    /** 바뀐 코드. what은 커밋 번호("a1b2c3d")나 PR 번호("#12") */
    async change(url, id, what) {
      const pull = /^#?(\d{1,6})$/.exec(what);
      const sha = !pull && /^[0-9a-f]{7,64}$/i.exec(what);
      if (!ID.test(id) || (!pull && !sha)) throw new Error('커밋 번호나 PR 번호를 알 수 없어요.');
      const where = pull ? `pulls/${pull[1]}` : `git/commits/${sha[0]}`;
      const raw = await reader.bytes(url, await reader.token(url), `v1/repos/${id}/${where}.diff`).catch((err) => { throw err.status === 404 ? new Error(`${id}에 ${what}이 없어요.`) : err; });
      return shortDiff(raw.toString('utf8'));
    },

    /** 저장소의 파일이나 폴더. 폴더면 안에 든 이름들을 준다. */
    async file(url, id, where = '') {
      const parts = where.split('/').filter((p) => p && p !== '.');
      if (!ID.test(id) || parts.includes('..')) throw new Error('없는 파일이에요.');
      const got = await reader.get(url, await reader.token(url), `v1/repos/${id}/contents/${parts.map(encodeURIComponent).join('/')}`).catch((err) => { throw err.status === 404 ? new Error('그런 파일이 없어요.') : err; });
      if (Array.isArray(got)) return { folder: got.map((f) => `${text(f.name, 200)}${f.type === 'dir' ? '/' : ''}`).slice(0, 200) };
      if (got?.encoding !== 'base64') throw new Error('글로 된 파일이 아니에요.');
      const body = Buffer.from(got.content || '', 'base64');
      if (body.subarray(0, 2000).includes(0)) throw new Error('글로 된 파일이 아니에요.');
      return { text: mask(body.toString('utf8').slice(0, 8000)), cut: body.length > 8000 };
    },

    /**
     * PR을 머지하거나 리뷰를 남긴다. 도장을 찍었을 때만 부른다.
     * @param sha 사람이 본 PR의 마지막 커밋. 그 뒤에 새 커밋이 올라왔으면 깃 서버가 머지를 거절한다
     */
    async act(url, { id, number, action, note = '', sha = '' }) {
      if (!ID.test(id) || !Number.isInteger(number) || number < 1 || !Object.hasOwn(ACTIONS, action)) throw new Error('없는 PR이에요.');
      const token = await reader.token(url);
      const where = `v1/repos/${id}/pulls/${number}`;
      let sending = false;
      const send = (to, body) => { sending = true; return reader.send(url, token, `${where}/${to}`, body); };
      try {
        if (action === 'merge') {
          const repo = await reader.get(url, token, `v1/repos/${id}`);
          const style = ['merge', 'rebase', 'rebase-merge', 'squash', 'fast-forward-only'].includes(repo.default_merge_style) ? repo.default_merge_style : 'merge';
          await send('merge', { do: style, head_commit_id: sha });
        } else await send('reviews', { event: ACTIONS[action], body: note, commit_id: sha });
      } catch (err) {
        if (err.offline && sending) throw Object.assign(new Error('보내다가 연결이 끊겨서 됐는지 모르겠어요. 깃 서버에서 확인해 주세요.'), { unsure: true });
        throw REFUSED[err.status] ? new Error(REFUSED[err.status]) : err;
      }
    },

    /** 브라우저로 열 주소 */
    page(url, id = '', pull = 0) {
      if (!url) throw new Error(missing('gitUrl'));
      if (!id) return url;
      if (!ID.test(id)) throw new Error('없는 저장소예요.');
      return `${url}/${id}${Number.isInteger(pull) && pull > 0 ? `/pulls/${pull}` : ''}`;
    },
  };
}

module.exports = { createGitea, judge, shortDiff };
