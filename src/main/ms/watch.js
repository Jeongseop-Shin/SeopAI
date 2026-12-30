'use strict';
/**
 * 새로 온 Teams 1:1 채팅과 받은 메일을 지켜본다.
 *
 * PC를 쓰는 중이면 10초마다, 자리를 비웠거나 잠겨 있으면 1분마다 확인한다. 메일은 1분마다.
 * 확인할 때는 "채팅별 마지막 메시지 시각" 목록만 한 번 묻고, 바뀐 채팅만 메시지를 읽는다.
 * 새 글은 한 건씩 차례로 모델에 읽혀 받은함에 넣고 알린다.
 * 여기서는 아무것도 보내거나 예약하지 않는다. 그런 일은 받은함에서 도장을 찍어야 한다.
 */
const read = require('./read');

const FAST = 10 * 1000;
const SLOW = 60 * 1000;
const MAIL = 60 * 1000;
const MERGE = 30 * 60 * 1000; // 같은 사람이 30분 안에 이어 보낸 글은 한 장으로 묶는다
const FIRST = 24 * 3600 * 1000; // 처음 켜면 하루치
const LONGEST = 3 * 24 * 3600 * 1000; // 오래 꺼 두었어도 사흘치까지만
const CHATS = 15;
const MAILS = 25;
const LIMIT = 6000;

const later = (a, b) => (Date.parse(a) >= Date.parse(b) ? a : b);

/**
 * @param graph createGraph()
 * @param me () => 로그인한 나 { id, mail }
 * @param seen { get(), save(state) } 어디까지 읽었는지
 * @param inbox { list(), put(item) } 받은함. put에 준 messages(새 원문)는 이미 있는 것이면 건너뛴다
 * @param analyze (source) => { summary, todos, meeting, reply, engine }
 * @param tell (item | { many } | { problem }) 알림
 * @param changed (what) 화면에 알린다. what: 'items' | 'state'
 * @param busy () => 'active' | 'idle' | 'locked'
 */
function createWatch({ graph, me, seen, inbox, analyze, tell, changed, busy, newId, now = Date.now }) {
  let on = false;
  let timer = null;
  let ticking = null;
  let mailAt = 0;
  let working = false;
  const queue = [];
  const state = { running: false, lastAt: 0, every: FAST, problem: '', reading: 0 };

  async function tick() {
    const started = new Date(now()).toISOString();
    const m = await me();
    let s = seen.get();
    if (s.who !== m.id || !s.floor) s = { who: m.id, floor: new Date(now() - FIRST).toISOString(), chats: {}, mail: '', mailIds: [] };
    const oldest = new Date(Math.max(Date.parse(s.floor), now() - LONGEST)).toISOString();
    const sources = [];

    const recent = await graph.recent();
    let chats = 0;
    for (const c of recent.filter((x) => x.chatType === 'oneOnOne' && x.last)) {
      const since = s.chats[c.id] ? later(s.chats[c.id], oldest) : oldest;
      if (Date.parse(c.last) <= Date.parse(since)) continue;
      if (chats >= CHATS) { s.chats[c.id] = c.last; continue; } // 너무 많으면 최근 것만 읽고 나머지는 넘긴다
      chats += 1;
      const messages = await graph.messages(c.id, since);
      const newest = messages.reduce((a, x) => (x.createdDateTime ? later(x.createdDateTime, a) : a), since);
      // 지운 글처럼 목록에 안 나오는 변화만 있었으면 다음에 또 읽지 않도록 시각만 옮긴다.
      s.chats[c.id] = messages.length ? newest : c.last;
      const found = read.chatSource(messages, m, since, null);
      if (found) sources.push({ ...found, chatId: c.id, key: `teams:${c.id}` });
    }

    if (now() - mailAt >= MAIL) {
      // 늦게 도착한 메일을 놓치지 않게 5분 겹쳐 읽고, 이미 본 것은 번호로 거른다.
      const since = s.mail ? new Date(Math.max(Date.parse(s.mail) - 5 * 60 * 1000, Date.parse(oldest))).toISOString() : oldest;
      const mails = await graph.mails(since);
      let count = 0;
      for (const x of mails) {
        if (s.mailIds.includes(x.id)) continue;
        s.mailIds.push(x.id);
        const found = read.mailSource(x, m);
        if (found && count < MAILS) {
          count += 1;
          sources.push({ ...found, mailId: x.id, link: x.webLink || '', key: `mail:${x.id}` });
        }
      }
      s.mailIds = s.mailIds.slice(-300);
      s.mail = started;
      mailAt = now();
    }

    s.floor = started;
    const ids = Object.keys(s.chats);
    if (ids.length > 300) for (const id of ids.sort((a, b) => Date.parse(s.chats[a]) - Date.parse(s.chats[b])).slice(0, ids.length - 300)) delete s.chats[id];
    // 읽음으로 적기 전에 받은함에 먼저 넣어 둔다. 정리하다 앱이 꺼져도 다음에 켜면 이어서 정리한다.
    sources.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const quiet = sources.length >= 3;
    for (const source of sources) {
      const job = place(source);
      if (job) queue.push({ ...job, quiet });
    }
    if (sources.length) changed('items');
    seen.save(s);
    pump();
  }

  /** 받은함에 "읽는 중" 카드를 놓는다. 같은 사람이 이어 보낸 글이면 아직 처리 안 한 카드에 합친다. 이미 받은 글뿐이면 null */
  function place(source) {
    let src = source;
    let id = newId();
    const open = src.chatId && inbox.list().find((i) => i.status === 'new' && i.chatId === src.chatId && !i.replied
      && Date.parse(src.at) - Date.parse(i.at) < MERGE);
    if (open) {
      id = open.id;
      src = { ...src, text: `${open.text}\n${src.text}`.slice(-LIMIT), count: (open.count || 1) + src.count };
    }
    const first = src.text.split('\n').find((l) => l.trim() && !/^제목:/.test(l)) || '';
    inbox.put({
      ...(open || {}),
      id,
      key: src.key,
      kind: src.kind,
      who: src.who,
      title: src.title || '',
      chatId: src.chatId || '',
      mailId: src.mailId || '',
      address: src.address || '',
      link: src.link || '',
      at: src.at,
      date: src.date,
      text: src.text,
      messages: source.messages,
      count: src.count,
      summary: open?.summary || first.slice(0, 60),
      todos: open?.todos || [],
      meeting: open?.meeting || null,
      reply: open?.reply || '',
      engine: 'waiting',
      status: 'new',
      replied: false,
    });
    const kept = inbox.list().find((i) => i.id === id);
    return kept ? { id, src: { ...src, text: kept.text } } : null;
  }

  /** 줄 선 글을 하나씩 모델에 읽힌다. */
  async function pump() {
    if (working) return;
    working = true;
    let many = 0;
    try {
      while (queue.length) {
        state.reading = queue.length;
        changed('state');
        const { id, src, quiet } = queue.shift();
        const item = await handle(id, src);
        if (!item) continue;
        if (quiet) many += 1;
        else tell(item);
      }
    } finally {
      working = false;
      state.reading = 0;
      changed('state');
      if (many) tell({ many });
    }
  }

  /** 모델로 읽어 카드를 채운다. 그 사이 사용자가 지운 카드면 건너뛴다. */
  async function handle(id, src) {
    let result;
    try {
      result = await analyze(src);
    } catch {
      result = { summary: src.text.split('\n')[0].slice(0, 60), todos: [], meeting: null, reply: '', engine: 'failed' };
    }
    const now_ = inbox.list().find((i) => i.id === id);
    if (!now_) return null;
    // 읽는 사이에 같은 사람이 또 보내 글이 더 붙었으면, 그 글로 다시 읽을 차례가 줄에 있다.
    const item = { ...now_, ...result };
    if (now_.text !== src.text) item.engine = 'waiting';
    inbox.put(item);
    changed('items');
    return now_.text === src.text ? item : null;
  }

  function plan(delay) {
    clearTimeout(timer);
    if (on) timer = setTimeout(run, delay);
  }

  /** 한 번 확인한다. 이미 확인 중이면 그것을 기다린다. */
  function run() {
    ticking ??= (async () => {
      let next = busy() === 'active' ? FAST : SLOW;
      try {
        await tick();
        state.problem = '';
        state.lastAt = now();
      } catch (err) {
        if (err.login) {
          stop();
          state.problem = err.message;
          changed('state');
          tell({ problem: err.message });
          return;
        }
        state.problem = err.message;
        next = SLOW; // 인터넷이 끊겼거나 거절당했으면 천천히 다시 해 본다
      }
      state.every = next;
      changed('state');
      plan(next);
    })().finally(() => { ticking = null; });
    return ticking;
  }

  function start() {
    if (on) return;
    on = true;
    state.running = true;
    state.problem = '';
    mailAt = 0;
    // 지난번에 정리하다 만 카드를 이어서 정리한다.
    for (const i of inbox.list().filter((x) => x.engine === 'waiting')) {
      if (!queue.some((q) => q.id === i.id)) queue.push({ id: i.id, src: { ...i, key: i.key }, quiet: true });
    }
    pump();
    plan(0);
  }
  function stop() {
    on = false;
    state.running = false;
    clearTimeout(timer);
  }

  return {
    start,
    stop,
    /** 지금 바로 확인. 자동 확인을 꺼 두었어도 한 번은 한다. */
    now: () => { mailAt = 0; clearTimeout(timer); return run(); },
    /** 자리로 돌아오면 기다리지 않고 바로 확인한다. */
    wake: () => { if (on && state.every === SLOW && !state.problem) plan(0); },
    state: () => ({ ...state }),
    idle: () => !working && !ticking,
  };
}

module.exports = { createWatch, FAST, SLOW };
