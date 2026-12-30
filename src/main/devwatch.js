'use strict';
/**
 * 깃 서버와 포테이너를 가끔 보고, 나빠진 것과 새 PR을 먼저 알린다.
 * 켜자마자 본 것은 이미 알고 있던 것으로 친다. 배포하느라 잠깐 꺼진 것은 다시 봐서 거른다.
 */
const AGAIN = 40 * 1000;
const QUIET = 60 * 60 * 1000; // 같은 것은 한 시간 안에 다시 알리지 않는다

/** 저장소 두 목록을 견줘 새로 생긴 일을 뽑는다. */
function gitNews(before, now) {
  const old = new Map(before.map((r) => [r.id, r]));
  const out = [];
  for (const r of now) {
    const was = old.get(r.id);
    if (!was) continue;
    // 커밋까지 읽은 적이 있는 저장소만 빌드를 견준다. 처음 자세히 본 것은 원래 실패해 있었을 수 있다
    if (r.level === 'bad' && was.last && was.level !== 'bad') out.push({ key: `build ${r.id}`, title: `${r.name} 빌드가 실패했어요`, body: r.last ? `${r.last.who}, ${r.last.title}` : '', page: 'repos' });
    if (r.prs > was.prs) out.push({ key: `pr ${r.id} ${r.prs}`, id: r.id, title: `${r.name}에 새 PR이 열렸어요`, body: '', page: 'repos' });
  }
  return out;
}

/** 새로 나빠진 컨테이너. 지난번에 없던 것은 배포로 새로 뜬 것일 수 있어 다음부터 본다. */
function serverNews(before, now) {
  const flat = (servers) => servers.flatMap((s) => s.items.map((i) => [`${s.id}/${i.name}`, { ...i, at: s.name }]));
  const old = new Map(flat(before));
  return flat(now).filter(([key, i]) => i.level === 'bad' && old.has(key) && old.get(key).level !== 'bad')
    .map(([key, i]) => ({ key: `box ${key}`, title: `${i.name}에 문제가 생겼어요`, body: `${i.at}, ${i.text}`, page: 'servers' }));
}

/**
 * @param git, servers { ready(), look() }
 * @param pulls (id) => 열린 PR 목록. 새 PR의 제목을 알림에 적는다
 * @param tell ({ title, body, page }) 알린다
 */
function createDevWatch({ git, servers, pulls, tell, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const kept = { git: null, servers: null };
  const told = new Map();
  let busy = false;
  const look = async (one) => ((await one.ready()) ? one.look().catch(() => null) : null);

  async function run() {
    if (busy) return;
    busy = true;
    try {
      const [repos, first] = await Promise.all([look(git), look(servers)]);
      const news = repos && kept.git ? gitNews(kept.git, repos) : [];
      let boxes = first;
      if (first && kept.servers && serverNews(kept.servers, first).length) {
        await wait(AGAIN);
        boxes = await look(servers);
        if (boxes) news.push(...serverNews(kept.servers, boxes));
      }
      if (repos) kept.git = repos;
      if (boxes) kept.servers = boxes;
      for (const n of news) {
        if (now() - (told.get(n.key) || -Infinity) < QUIET) continue;
        told.set(n.key, now());
        if (n.id) {
          const [newest] = (await pulls(n.id).catch(() => [])).sort((a, b) => b.number - a.number);
          if (newest) n.body = `#${newest.number} ${newest.title}, ${newest.who}`;
        }
        await tell(n);
      }
    } finally { busy = false; }
  }
  /** 연결을 바꾸면 처음부터 다시 본다. */
  return { run, reset: () => { kept.git = null; kept.servers = null; } };
}

module.exports = { createDevWatch, gitNews, serverNews };
