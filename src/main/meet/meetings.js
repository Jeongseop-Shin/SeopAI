'use strict';
/**
 * 회의록: 받아 적는 회의 하나와 지난 회의들.
 *
 * 확정된 문장은 나오는 대로 바로 파일에 적는다. 앱이 중간에 꺼져도 거기까지는 남고,
 * 다음에 켜면 "끊긴 회의"로 보여서 이어서 정리할 수 있다. 소리는 저장하지 않는다.
 * 회의 중에는 몇 분마다 지금까지를 정리하고, 끝나면 전체를 한 번 더 정리한다.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROLL = 3 * 60 * 1000; // 회의 중 정리 간격
const ROLL_LINES = 3; // 새 문장이 이만큼은 있어야 다시 정리한다
const PIECE = 6000; // 긴 기록을 다시 정리할 때 한 번에 넘기는 글자 수

/** 긴 기록을 앞에서부터 PIECE 글자씩 나눈다. */
function pieces(lines) {
  const out = [[]];
  let size = 0;
  for (const l of lines) {
    if (size > PIECE) { out.push([]); size = 0; }
    out.at(-1).push(l);
    size += l.text.length + 8;
  }
  return out.filter((p) => p.length);
}

/**
 * @param dir 회의 파일을 둘 폴더
 * @param hear (model) => Promise<(on) => 받아 적기> (ear.js의 open). 모델을 여느라 몇 초 걸린다
 * @param summarize (lines, { before, all, base }) => 정리
 * @param answer (question, lines) => 답
 * @param send (event) 화면에 알린다
 */
function createMeetings({ dir, hear, summarize, answer, send, newId, now = Date.now, today }) {
  const file = (id) => path.join(dir, `${String(id).replace(/[^\w-]/g, '')}.json`);
  const read = (id) => { try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; } };
  function write(m) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file(m.id)}.tmp`, JSON.stringify(m));
    fs.renameSync(`${file(m.id)}.tmp`, file(m.id));
  }

  let live = null; // { m, tx, paused, rolled, rolling, timer }
  let opening = false; // 모델을 여는 중

  /** 지난 회의 목록. 기록 본문은 빼고 가볍게. */
  function list() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { /* 아직 없다 */ }
    return names.map((n) => read(n.slice(0, -5))).filter(Boolean)
      .map(({ lines, ...rest }) => ({ ...rest, count: lines.length }))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  const brief = () => (live ? {
    id: live.m.id, paused: live.paused, seconds: live.tx.seconds(), rolling: Boolean(live.rolling), stopping: Boolean(live.stopping), dirty: Boolean(live.dirty),
  } : null);
  const tell = (type, more = {}) => send({ type, live: brief(), ...more });

  /** 처음부터 정리한다. 길면 앞에서부터 나눠서 이어 붙인다. */
  async function fresh(m) {
    let notes = null;
    for (const piece of pieces(m.lines)) notes = await summarize(piece, { before: notes, all: m.lines, base: m.date });
    return { ...notes, at: now(), added: m.notes?.added || [] }; // 새 정리에는 stale이 없다
  }

  /** 지금까지를 정리한다. 회의 중에는 새 문장만 더하고, 다른 회의로 바뀌었으면 결과를 버린다. */
  async function roll(final = false) {
    const cur = live;
    if (!cur || cur.rolling) return cur?.rolling;
    const fresh = cur.m.lines.slice(cur.rolled);
    if (!fresh.length || (!final && fresh.length < ROLL_LINES)) return null;
    const upto = cur.m.lines.length;
    cur.rolling = (async () => {
      tell('state');
      try {
        const notes = await summarize(fresh, { before: cur.m.notes, all: cur.m.lines, base: cur.m.date });
        if (live !== cur) return; // 그 사이에 회의가 끝나 다른 회의가 됐다
        cur.m.notes = { ...notes, at: now(), added: cur.m.notes?.added || [] };
        cur.rolled = upto;
        write(cur.m);
        tell('notes', { notes: cur.m.notes });
      } catch (err) {
        tell('error', { message: `정리하지 못했어요. ${err.message}` });
      } finally {
        cur.rolling = null;
        tell('state');
      }
    })();
    return cur.rolling;
  }

  return {
    list,
    get: (id) => read(id),
    current: () => (live ? { ...live.m, live: brief() } : null),

    /** 받아 적기 시작 */
    async start({ title, model = 'accurate' }) {
      if (live || opening) throw new Error('이미 받아 적고 있어요.');
      opening = true;
      let listen;
      try { listen = await hear(model); } finally { opening = false; }
      let told = false;
      const tx = listen({
        partial: (text) => tell('partial', { text }),
        line: (l) => {
          if (!live) return;
          live.m.lines.push(l);
          write(live.m); // 꺼져도 남게 바로 적는다
          tell('line', { line: l });
        },
        trouble: (err) => {
          if (told) return; // 문장마다 되풀이하지 않는다
          told = true;
          tell('error', { message: `받아 적다가 문제가 생겼어요. ${err.message}` });
        },
      });
      const m = {
        id: newId(),
        title: String(title || '').trim().slice(0, 80) || `${today().slice(5).replace('-', '월 ')}일 회의`,
        date: today(),
        startedAt: now(),
        endedAt: null,
        seconds: 0,
        status: 'live',
        model, // 어느 음성 모델로 받아 적었는지. 두 모델을 견줘 볼 때 쓴다
        lines: [],
        notes: null,
      };
      write(m);
      live = { m, tx, paused: false, rolled: 0, rolling: null, timer: setInterval(() => roll(false), ROLL) };
      live.timer.unref?.();
      tell('state');
      return { ...m, live: brief() };
    },

    /** 소리 0.1초 분량. 일시정지 중이면 버린다. */
    feed(chunk) {
      if (!live || live.paused || live.stopping) return;
      live.tx.feed(chunk);
    },

    pause(on) {
      if (!live || live.stopping) return brief();
      const was = live.paused;
      live.paused = Boolean(on);
      if (live.paused && !was) live.tx.cut(); // 말하던 문장은 여기서 끊는다
      tell('state');
      return brief();
    },

    /**
     * 받아 적은 문장 하나를 지운다. 번호와 글이 둘 다 맞아야 지운다(그 사이에 문장이 늘었을 수 있다).
     * 이미 정리에 들어간 문장이면, 회의 중에는 끝낼 때 처음부터 다시 정리하고, 끝난 회의는 다시 정리하라고 표시한다.
     */
    removeLine(id, index, text) {
      const mine = live?.m.id === id;
      const m = mine ? live.m : read(id);
      if (!m) throw new Error('없는 회의예요.');
      const i = Number(index);
      if (!Number.isInteger(i) || m.lines[i]?.text !== String(text)) throw new Error('지울 문장을 찾지 못했어요. 다시 눌러 주세요.');
      m.lines.splice(i, 1);
      if (mine) {
        if (i < live.rolled) {
          live.rolled -= 1;
          live.dirty = true;
        }
      } else if (m.notes) {
        m.notes.stale = true;
      }
      write(m);
      if (mine) tell('state');
      return mine ? { ...m, live: brief() } : m;
    },

    /** 지금 정리 */
    roll: () => roll(true),

    /** 끝내기: 마지막 문장까지 받아 적고, 전체를 정리해서 저장한다. */
    async stop() {
      if (!live || live.stopping) return null;
      const cur = live;
      cur.stopping = true;
      clearInterval(cur.timer);
      cur.m.endedAt = now();
      cur.m.seconds = Math.round(cur.tx.seconds());
      tell('state');
      await cur.tx.finish(); // 끝내기 직전 말과 밀린 문장까지 확정한다
      cur.m.status = 'done';
      write(cur.m);
      tell('state');
      if (cur.rolling) await cur.rolling;
      if (cur.dirty) {
        // 정리에 들어간 문장을 지웠으니 남은 문장으로 처음부터 다시 정리한다
        try {
          cur.m.notes = cur.m.lines.length ? await fresh(cur.m) : null;
          write(cur.m);
        } catch (err) {
          tell('error', { message: `정리하지 못했어요. ${err.message}` });
        }
      } else {
        await roll(true);
      }
      live = null;
      tell('stopped', { id: cur.m.id });
      return read(cur.m.id);
    },

    /** 앱이 꺼지는 등으로 끝내지 못한 회의. 켤 때 한 번 부른다. */
    recover() {
      for (const m of list()) {
        if (m.status !== 'live') continue;
        const full = read(m.id);
        full.status = 'cut';
        write(full);
      }
    },

    /** 끊긴 회의나 지난 회의를 다시 정리한다. */
    async redo(id) {
      if (live?.m.id === id) return roll(true);
      const m = read(id);
      if (!m) throw new Error('없는 회의예요.');
      if (!m.lines.length) throw new Error('받아 적은 문장이 없어요.');
      m.notes = await fresh(m);
      if (m.status === 'cut') m.status = 'done';
      write(m);
      return m;
    },

    /** 회의 기록을 보고 답한다. 받아 적는 중이면 지금 회의, 아니면 고른 회의. */
    async ask(id, question) {
      const m = live && (!id || live.m.id === id) ? live.m : read(id);
      if (!m) throw new Error('없는 회의예요.');
      if (!m.lines.length) return '아직 받아 적은 문장이 없어요.';
      return answer(question, m.lines);
    },

    /** 정리에서 고른 할 일을 넣었다고 적어 둔다. */
    marked(id, tasks) {
      const m = read(id);
      if (!m?.notes) throw new Error('정리된 할 일이 없어요.');
      m.notes.added = [...new Set([...(m.notes.added || []), ...tasks])];
      write(m);
      if (live?.m.id === id) live.m.notes.added = m.notes.added;
      return m;
    },

    rename(id, title) {
      const m = live?.m.id === id ? live.m : read(id);
      if (!m) throw new Error('없는 회의예요.');
      m.title = String(title || '').trim().slice(0, 80) || m.title;
      write(m);
      return m;
    },

    remove(id) {
      if (live?.m.id === id) throw new Error('받아 적는 중인 회의는 지울 수 없어요.');
      fs.rmSync(file(id), { force: true });
    },

    busy: () => Boolean(live || opening),
  };
}

module.exports = { createMeetings, pieces, ROLL };
