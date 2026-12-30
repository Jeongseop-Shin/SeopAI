'use strict';
/**
 * 이 PC의 자료를 담는 파일 하나(seopai.db)를 연다. SQLite는 앱에 들어 있는 것(node:sqlite)을 쓴다.
 *
 * 표가 바뀌면 STEPS 끝에 하나씩 더한다. 이미 나간 것은 고치지 않는다. 몇 번째까지 했는지는 파일이 기억한다.
 * 하루에 한 번 옆에 사본을 떠 두고, 파일이 깨졌으면 깨진 것은 치워 두고 사본으로 연다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// id는 UUID, 시각(*_at)은 밀리초, 날짜는 'YYYY-MM-DD', 시간은 'HH:MM'.
// 자료마다 user_id로 누구 것인지 적는다. 지금은 이 PC를 쓰는 한 사람뿐이다. 딸린 표는 윗표를 따라간다.
// 종류와 상태에 쓸 수 있는 값은 코드에서 정한다. 기능이 늘 때마다 표를 다시 만들지 않기 위해서다.
const STEPS = [`
CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  email      TEXT UNIQUE,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE connections (               -- 자료를 가져온 곳. 다우오피스는 주소로, Microsoft는 계정으로 구분한다
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,              -- daou, ms, gitea
  base_url   TEXT NOT NULL DEFAULT '',
  account    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, base_url, account)
) STRICT;

CREATE TABLE sync_marks (                -- 어디까지 읽었는지
  connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
  key           TEXT NOT NULL,
  value         TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (connection_id, key)
) STRICT;

CREATE TABLE inbox_items (               -- 받은함 카드
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  connection_id TEXT REFERENCES connections (id) ON DELETE SET NULL,
  kind          TEXT NOT NULL,           -- teams, mail
  thread_key    TEXT NOT NULL DEFAULT '',-- 채팅방이나 메일 번호
  who           TEXT NOT NULL,
  address       TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',
  link          TEXT NOT NULL DEFAULT '',
  summary       TEXT NOT NULL DEFAULT '',
  reply_draft   TEXT NOT NULL DEFAULT '',
  meeting       TEXT CHECK (meeting IS NULL OR json_valid(meeting)),
  engine        TEXT NOT NULL,           -- waiting(읽는 중), model, rule, failed
  day           TEXT NOT NULL,           -- 받은 날. "내일" 같은 말은 이 날을 기준으로 센다
  count         INTEGER NOT NULL DEFAULT 1,
  last_at       INTEGER NOT NULL,
  read_at       INTEGER,
  replied_at    INTEGER
) STRICT;
CREATE INDEX inbox_recent ON inbox_items (user_id, last_at DESC);

CREATE TABLE inbox_messages (            -- 카드에 묶인 원문 하나하나
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  item_id     TEXT NOT NULL REFERENCES inbox_items (id) ON DELETE CASCADE,
  external_id TEXT,
  sender      TEXT NOT NULL DEFAULT '',
  sender_key  TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL,
  sent_at     INTEGER NOT NULL,
  UNIQUE (user_id, external_id)          -- 같은 메시지를 두 번 넣지 않는다
) STRICT;
CREATE INDEX inbox_messages_item ON inbox_messages (item_id, sent_at);

CREATE TABLE slips (                     -- 신청서. 쓰는 중부터 결과까지 한 줄
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type          TEXT NOT NULL,           -- room, leave, teams, mail, pr
  status        TEXT NOT NULL,           -- draft(쓰는 중), sending(하는 중), 그 뒤는 store.js의 slips
  fields        TEXT NOT NULL CHECK (json_valid(fields)),
  target        TEXT CHECK (target IS NULL OR json_valid(target)), -- 화면이 아니라 앱이 기억하는 것(어느 PR의 어느 커밋인지 등)
  connection_id TEXT REFERENCES connections (id) ON DELETE SET NULL,
  external_id   TEXT NOT NULL DEFAULT '',-- 예약 번호나 결재 문서 번호
  created_at    INTEGER NOT NULL,
  stamped_at    INTEGER,                 -- 도장을 찍은 때
  updated_at    INTEGER NOT NULL,
  inbox_id      TEXT REFERENCES inbox_items (id) ON DELETE SET NULL
) STRICT;
CREATE INDEX slips_recent ON slips (user_id, stamped_at DESC);

CREATE TABLE slip_events (               -- 상태가 바뀐 기록
  id      TEXT PRIMARY KEY,
  slip_id TEXT NOT NULL REFERENCES slips (id) ON DELETE CASCADE,
  status  TEXT NOT NULL,
  note    TEXT NOT NULL DEFAULT '',      -- 반려 이유 등
  at      INTEGER NOT NULL
) STRICT;
CREATE INDEX slip_events_slip ON slip_events (slip_id, at);

CREATE TABLE events (                    -- 다우오피스에서 가져온 내 예약과 휴가
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,           -- room, leave
  connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
  external_id   TEXT NOT NULL,
  slip_id       TEXT REFERENCES slips (id) ON DELETE SET NULL, -- SeopAI로 신청한 것이면
  title         TEXT NOT NULL,
  place         TEXT NOT NULL DEFAULT '',
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  start_time    TEXT NOT NULL DEFAULT '',-- 종일이면 빈 글자
  end_time      TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL,
  detail        TEXT NOT NULL CHECK (json_valid(detail)), -- 가져온 그대로
  updated_at    INTEGER NOT NULL,
  UNIQUE (connection_id, kind, external_id)
) STRICT;
CREATE INDEX events_when ON events (user_id, start_date, end_date);

CREATE TABLE chats (                     -- 비서와 나눈 대화 묶음
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE chat_messages (
  id         TEXT PRIMARY KEY,
  chat_id    TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  kind       TEXT NOT NULL,              -- text, answer, digest, slip, server, git
  body       TEXT NOT NULL,
  card       TEXT CHECK (card IS NULL OR json_valid(card)), -- 카드를 다시 그릴 때 쓰는 것
  slip_id    TEXT REFERENCES slips (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX chat_messages_chat ON chat_messages (chat_id);

CREATE TABLE meetings (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_id   TEXT REFERENCES events (id) ON DELETE SET NULL, -- 예약된 회의였으면
  title      TEXT NOT NULL,
  date       TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER,
  seconds    INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL,              -- live, cut(끊김), done
  model      TEXT NOT NULL DEFAULT '',   -- 어느 음성 모델로 받아 적었는지
  notes      TEXT CHECK (notes IS NULL OR json_valid(notes))
) STRICT;
CREATE INDEX meetings_recent ON meetings (user_id, started_at DESC);

CREATE TABLE meeting_lines (             -- 받아 적은 문장. 한 줄씩 더한다
  meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  at_sec     REAL NOT NULL,
  text       TEXT NOT NULL,
  PRIMARY KEY (meeting_id, seq)
) STRICT, WITHOUT ROWID;

CREATE TABLE todos (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  task       TEXT NOT NULL,
  due_date   TEXT,
  due_time   TEXT,
  done_at    INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE suggestions (               -- 메시지와 회의에서 뽑은 할 일
  id         TEXT PRIMARY KEY,
  inbox_id   TEXT REFERENCES inbox_items (id) ON DELETE CASCADE,
  meeting_id TEXT REFERENCES meetings (id) ON DELETE CASCADE,
  seq        INTEGER,                    -- 보이는 순서. 다시 정리해서 목록에서 빠졌으면 비운다
  task       TEXT NOT NULL,
  who        TEXT NOT NULL DEFAULT '',
  due_text   TEXT NOT NULL DEFAULT '',
  due_date   TEXT,
  due_time   TEXT,
  added_at   INTEGER,                    -- 할 일에 넣은 때
  todo_id    TEXT REFERENCES todos (id) ON DELETE SET NULL,
  CHECK ((inbox_id IS NULL) <> (meeting_id IS NULL))
) STRICT;
CREATE INDEX suggestions_inbox ON suggestions (inbox_id);
CREATE INDEX suggestions_meeting ON suggestions (meeting_id);
CREATE INDEX suggestions_todo ON suggestions (todo_id);

CREATE TABLE app_state (                 -- 설정, 입력칸에 쓰다 만 글 등
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
) STRICT;

CREATE TABLE notices (                   -- 미리 알림을 보낸 것. 다시 켜도 같은 알림이 두 번 가지 않는다
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key     TEXT NOT NULL,
  title   TEXT NOT NULL DEFAULT '',
  body    TEXT NOT NULL DEFAULT '',
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
) STRICT;

CREATE TABLE llm_runs (                  -- 모델을 얼마나 썼는지. 무엇을 물었는지는 적지 않는다
  id         INTEGER PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  task       TEXT NOT NULL,
  place      TEXT NOT NULL,              -- pc, server
  model      TEXT NOT NULL,
  tokens_in  INTEGER,
  tokens_out INTEGER,
  ms         INTEGER NOT NULL,
  ok         INTEGER NOT NULL,
  at         INTEGER NOT NULL
) STRICT;
`];

/** 파일을 열고 쓰기 쉽게 감싼다. */
function wrap(raw) {
  const ready = new Map();
  const prepare = (sql) => {
    if (!ready.has(sql)) ready.set(sql, raw.prepare(sql));
    return ready.get(sql);
  };
  let depth = 0;
  const db = {
    all: (sql, ...args) => prepare(sql).all(...args),
    one: (sql, ...args) => prepare(sql).get(...args),
    run: (sql, ...args) => prepare(sql).run(...args).changes,
    /** 한 줄을 넣는다. more: 겹칠 때 어떻게 할지 */
    add(table, row, more = '') {
      const keys = Object.keys(row);
      return db.run(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) ${more}`, ...Object.values(row));
    },
    /** id로 한 줄을 고친다. */
    set(table, id, patch) {
      const keys = Object.keys(patch);
      return keys.length ? db.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(patch), id) : 0;
    },
    /** 안에서 한 일이 모두 되거나 모두 안 되게 한다. 안에서 또 불러도 된다. */
    tx(run) {
      const [begin, end, undo] = depth ? [`SAVEPOINT s${depth}`, `RELEASE s${depth}`, `ROLLBACK TO s${depth}; RELEASE s${depth}`] : ['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'];
      raw.exec(begin);
      depth += 1;
      try {
        const out = run();
        raw.exec(end);
        return out;
      } catch (err) {
        raw.exec(undo);
        throw err;
      } finally { depth -= 1; }
    },
    exec: (sql) => raw.exec(sql),
    close: () => raw.close(),
  };
  return db;
}

/** 표를 지금 판으로 맞춘다. 새 파일이면 first로 예전 자료를 옮긴다. 도중에 안 되면 아무것도 안 한 것으로 되돌린다. */
function upgrade(db, first) {
  const { user_version: had } = db.one('PRAGMA user_version');
  if (had > STEPS.length) throw new Error('더 새로운 SeopAI가 쓰던 자료예요. 앱을 새 버전으로 바꿔 주세요.');
  if (had === STEPS.length) return;
  db.tx(() => {
    STEPS.slice(had).forEach((sql) => db.exec(sql));
    if (!had) first(db);
    db.exec(`PRAGMA user_version = ${STEPS.length}`);
  });
}

const broken = (err) => [11, 26].includes(err.errcode & 0xff); // SQLITE_CORRUPT, SQLITE_NOTADB
const sides = (file) => [file, `${file}-wal`, `${file}-shm`];

/**
 * @param backup 하루에 한 번 떠 두는 사본
 * @param first 새 파일을 만들었을 때 한 번 부른다
 * @returns { db, restored } restored: 파일이 깨져서 사본('backup')이나 빈 파일('empty')로 열었는지
 */
function open(file, { backup, first = () => {} }) {
  const start = () => {
    const raw = new DatabaseSync(file);
    try {
      raw.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA journal_mode = WAL;');
      const db = wrap(raw);
      const [{ quick_check: said }] = db.all('PRAGMA quick_check(1)');
      if (said !== 'ok') throw Object.assign(new Error(`DB가 깨졌다: ${said}`), { errcode: 11 });
      upgrade(db, first);
      return db;
    } catch (err) {
      raw.close();
      throw err;
    }
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { return { db: start(), restored: '' }; } catch (err) { if (!broken(err)) throw err; }
  // 깨진 파일은 지우지 않고 옆에 둔다
  const mark = `.broken-${Date.now()}`;
  for (const f of sides(file)) if (fs.existsSync(f)) fs.renameSync(f, `${f}${mark}`);
  if (fs.existsSync(backup)) {
    fs.copyFileSync(backup, file);
    try { return { db: start(), restored: 'backup' }; } catch (err) {
      if (!broken(err)) throw err;
      for (const f of sides(file)) fs.rmSync(f, { force: true });
    }
  }
  return { db: start(), restored: 'empty' };
}

/** 사본을 새로 뜬다. 쓰는 중에도 온전한 사본이 나온다. */
function copy(db, to) {
  fs.rmSync(`${to}.tmp`, { force: true });
  db.run('VACUUM INTO ?', `${to}.tmp`);
  fs.renameSync(`${to}.tmp`, to);
}

module.exports = { open, copy, STEPS };
