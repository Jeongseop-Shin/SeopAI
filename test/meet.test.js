'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createTranscriber, createEngine, MODEL } = require('../src/main/meet/engine');
const { createMeetings, pieces } = require('../src/main/meet/meetings');
const { readMeeting, askMeeting } = require('../src/main/interpret');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'seop-meet-'));
const LOUD = () => new Float32Array(1600).fill(0.9);
const QUIET = () => new Float32Array(1600);

/**
 * 가짜 인식기. 큰 소리 0.1초마다 단어 하나를 듣고, 말하다가 0.3초 조용하면 문장이 끝난다.
 * 진짜 sherpa-onnx와 같은 함수 이름을 쓴다.
 */
function fakeRecognizer(words) {
  let next = 0;
  return {
    createStream: () => ({
      heard: [], quiet: 0, done: false, fed: 0,
      acceptWaveform({ samples }) {
        this.fed += samples.length;
        if (samples.some((v) => v > 0.5)) { this.heard.push(words[next % words.length]); next += 1; this.quiet = 0; } else this.quiet += 1;
      },
      inputFinished() { this.done = true; },
    }),
    isReady: () => false,
    decode: () => {},
    getResult: (s) => ({ text: s.heard.join(' ') }),
    isEndpoint: (s) => s.heard.length > 0 && s.quiet >= 3,
    reset: (s) => { s.heard = []; s.quiet = 0; },
  };
}

test('받아 적기: 말하는 중인 문장과 확정 문장, 시각', () => {
  const parts = [];
  const lines = [];
  const tx = createTranscriber(fakeRecognizer(['회의를', '시작', '합니다', '예산은', '확정']), { partial: (t) => parts.push(t), line: (l) => lines.push(l) });
  for (let i = 0; i < 10; i += 1) tx.feed(QUIET()); // 1초 조용
  tx.feed(LOUD()); tx.feed(LOUD()); tx.feed(LOUD());
  assert.deepEqual(parts, ['회의를', '회의를 시작', '회의를 시작 합니다']);
  tx.feed(QUIET()); tx.feed(QUIET()); tx.feed(QUIET());
  assert.deepEqual(lines, [{ t: 1, text: '회의를 시작 합니다' }]); // 말을 시작한 1초
  assert.equal(parts.at(-1), '');
  tx.feed(LOUD()); tx.feed(LOUD());
  tx.finish(); // 끝내기 직전 말도 남는다
  assert.deepEqual(lines.at(-1), { t: 1.6, text: '예산은 확정' });
  tx.feed(LOUD()); // 끝낸 뒤에는 무시
  assert.equal(lines.length, 2);
  assert.equal(tx.seconds(), 1.8);
});

function setupMeetings({ words = ['가'], summarize, answer } = {}) {
  const dir = tmp();
  const sent = [];
  let id = 0;
  let clock = Date.parse('2026-12-22T01:00:00Z');
  const calls = [];
  const meetings = createMeetings({
    dir,
    recognizer: () => fakeRecognizer(words),
    summarize: summarize || (async (lines, opts) => {
      calls.push({ lines: lines.map((l) => l.text), before: opts.before });
      return { summary: [`${(opts.before?.summary.length || 0) + 1}번째 정리`], decisions: [], todos: [{ task: '보고서 쓰기', who: '', dueText: '', date: null, time: null }], next: '', engine: 'model' };
    }),
    answer: answer || (async (q, lines) => `${lines.length}문장에서: ${q}`),
    send: (e) => sent.push(e),
    newId: () => `m${(id += 1)}`,
    now: () => (clock += 1000),
    today: () => '2026-12-22',
  });
  const say = (n = 1) => { for (let i = 0; i < n; i += 1) { meetings.feed(LOUD()); meetings.feed(QUIET()); meetings.feed(QUIET()); meetings.feed(QUIET()); } };
  return { dir, sent, calls, meetings, say };
}

test('회의: 확정 문장은 바로 파일에 남고, 끝내면 정리해서 저장한다', async () => {
  const { dir, sent, calls, meetings, say } = setupMeetings({ words: ['첫 문장', '둘째', '셋째', '넷째'] });
  const m = meetings.start({ title: '' });
  assert.equal(m.title, '12월 22일 회의');
  assert.throws(() => meetings.start({ title: 'x' }), /이미/);
  assert.equal(meetings.busy(), true);
  say(2);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'm1.json'), 'utf8'));
  assert.deepEqual(onDisk.lines.map((l) => l.text), ['첫 문장', '둘째']);
  assert.equal(onDisk.status, 'live');
  assert.ok(sent.some((e) => e.type === 'line' && e.live.id === 'm1'));

  meetings.pause(true);
  say(1); // 일시정지 중에는 듣지 않는다
  meetings.pause(false);
  say(1);
  assert.equal(meetings.current().lines.length, 3);

  const done = await meetings.stop();
  assert.equal(done.status, 'done');
  assert.equal(done.lines.length, 3);
  assert.deepEqual(done.notes.summary, ['1번째 정리']);
  assert.equal(calls.length, 1);
  assert.equal(meetings.busy(), false);
  assert.ok(sent.some((e) => e.type === 'stopped'));
  assert.equal(meetings.list()[0].count, 3);
  assert.equal(meetings.list()[0].lines, undefined); // 목록에는 본문을 싣지 않는다
});

test('회의 중 정리는 새 문장만 더하고, 너무 적으면 건너뛴다', async () => {
  const { calls, meetings, say } = setupMeetings({ words: ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ'] });
  meetings.start({ title: '주간 회의' });
  say(3);
  await meetings.roll();
  assert.deepEqual(calls[0].lines, ['ㄱ', 'ㄴ', 'ㄷ']);
  say(2);
  await meetings.roll();
  assert.deepEqual(calls[1].lines, ['ㄹ', 'ㅁ']); // 지난번 정리 뒤의 문장만
  assert.deepEqual(calls[1].before.summary, ['1번째 정리']);
  await meetings.roll(); // 새 문장이 없으면 부르지 않는다
  assert.equal(calls.length, 2);
  await meetings.stop();
  assert.equal(calls.length, 2);
});

test('회의 없이 끝내도 정리를 부르지 않는다', async () => {
  const { calls, meetings } = setupMeetings();
  meetings.start({ title: '빈 회의' });
  const done = await meetings.stop();
  assert.equal(done.lines.length, 0);
  assert.equal(done.notes, null);
  assert.equal(calls.length, 0);
});

test('앱이 꺼져서 끝내지 못한 회의는 끊긴 회의가 되고, 다시 정리할 수 있다', async () => {
  const { dir, meetings, say } = setupMeetings({ words: ['하나', '둘'] });
  meetings.start({ title: '끊길 회의' });
  say(2);
  // 앱이 꺼졌다가 켜진다: 같은 폴더로 새로 만든다
  const fresh = createMeetings({ dir, recognizer: () => fakeRecognizer(['x']), summarize: async (lines) => ({ summary: [`${lines.length}문장 정리`], decisions: [], todos: [], next: '' }), answer: async () => '', send: () => {}, newId: () => 'n1', today: () => '2026-12-22' });
  fresh.recover();
  assert.equal(fresh.list()[0].status, 'cut');
  const m = await fresh.redo('m1');
  assert.equal(m.status, 'done');
  assert.deepEqual(m.notes.summary, ['2문장 정리']);
});

test('긴 기록은 나눠서 이어 붙여 정리한다', async () => {
  const long = Array.from({ length: 300 }, (_, i) => ({ t: i * 5, text: `${i}번째 문장은 꽤 길게 말한 내용입니다` }));
  const split = pieces(long);
  assert.ok(split.length >= 2);
  assert.equal(split.flat().length, 300);
  const { dir, calls, meetings } = setupMeetings();
  fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ id: 'old', title: '긴 회의', date: '2026-12-21', startedAt: 1, status: 'done', lines: long, notes: null }));
  await meetings.redo('old');
  assert.equal(calls.length, split.length);
  assert.equal(calls[0].before, null);
  assert.deepEqual(calls[1].before.summary, ['1번째 정리']);
});

test('기록에서 묻기, 할 일 넣은 표시, 이름 바꾸기, 지우기', async () => {
  const { meetings, say } = setupMeetings({ words: ['예산은 3월까지'] });
  meetings.start({ title: '예산 회의' });
  say(1);
  assert.equal(await meetings.ask('', '마감이 언제야?'), '1문장에서: 마감이 언제야?');
  assert.throws(() => meetings.remove('m1'), /받아 적는 중/);
  await meetings.stop();
  assert.equal(meetings.marked('m1', ['보고서 쓰기']).notes.added[0], '보고서 쓰기');
  assert.equal(meetings.rename('m1', '  3월 예산  ').title, '3월 예산');
  assert.equal(await meetings.ask('m1', '뭐였지'), '1문장에서: 뭐였지');
  meetings.remove('m1');
  assert.equal(meetings.list().length, 0);
  assert.equal(meetings.get('../../etc/passwd'), null); // 폴더 밖은 못 읽는다
});

test('정리가 실패하면 회의는 그대로 끝나고 오류만 알린다', async () => {
  const { sent, meetings, say } = setupMeetings({ summarize: async () => { throw new Error('Ollama 꺼짐'); } });
  meetings.start({ title: '' });
  say(1);
  const done = await meetings.stop();
  assert.equal(done.status, 'done');
  assert.equal(done.lines.length, 1);
  assert.ok(sent.some((e) => e.type === 'error' && /Ollama 꺼짐/.test(e.message)));
});

// ---------------------------------------------------------------- 정리하기

const LINES = [
  { t: 3, text: '오늘은 신제품 일정 얘기를 하겠습니다' },
  { t: 20, text: '디자인 시안은 김대리가 금요일까지 올려 주세요' },
  { t: 41, text: '출시는 2월로 하기로 했습니다' },
  { t: 60, text: '다음 회의는 다음 주 화요일 10시에 하죠' },
];

test('회의 정리: 기록에 없는 이름과 날짜는 버리고, 날짜는 코드가 계산한다', async () => {
  let asked = null;
  const ask = async (job) => {
    asked = job;
    return {
      summary: ['신제품 일정을 논의했다'],
      decisions: ['출시는 2월'],
      todos: [
        { task: '디자인 시안 올리기', who: '김대리', due_text: '금요일까지' },
        { task: '가격표 정리', who: '박부장', due_text: '12월 30일' }, // 기록에 없는 이름과 날짜
      ],
      next: '다음 주 화요일 10시',
    };
  };
  const out = await readMeeting(LINES, { base: '2026-12-22', ask });
  assert.match(asked.user, /\[00:20\] 디자인 시안은/);
  assert.equal(out.engine, 'model');
  assert.deepEqual(out.todos[0], { task: '디자인 시안 올리기', who: '김대리', dueText: '금요일까지', date: '2026-12-25', time: null });
  assert.deepEqual(out.todos[1], { task: '가격표 정리', who: '', dueText: '', date: null, time: null });
  assert.deepEqual(out.decisions, ['출시는 2월']);
});

test('회의 정리: 이어서 정리할 때는 지금까지 정리를 같이 넘긴다', async () => {
  let asked = null;
  const ask = async (job) => { asked = job; return { summary: ['a'], decisions: [], todos: [], next: '' }; };
  const before = { summary: ['앞 정리'], decisions: [], todos: [{ task: '시안', who: '김대리', dueText: '금요일까지' }], next: '' };
  await readMeeting(LINES.slice(3), { base: '2026-12-22', ask, before, all: LINES });
  assert.match(asked.user, /<지금까지 정리>[\s\S]*앞 정리[\s\S]*<새 기록>\n\[01:00\]/);
});

test('회의 정리: 모델이 없으면 정하는 말과 부탁하는 말만 고른다', async () => {
  const out = await readMeeting(LINES, { base: '2026-12-22', ask: null });
  assert.equal(out.engine, 'rule');
  assert.deepEqual(out.decisions, ['출시는 2월로 하기로 했습니다']);
  assert.ok(out.todos.some((t) => /디자인 시안/.test(t.task) && t.date === '2026-12-25'));
  const failed = await readMeeting(LINES, { base: '2026-12-22', ask: async () => { throw new Error('x'); } });
  assert.equal(failed.engine, 'failed');
});

test('기록에서 묻기: 모델이 없으면 알려 준다', async () => {
  await assert.rejects(askMeeting('언제?', LINES, { ask: null }), /로컬 모델/);
  const answer = await askMeeting('출시 언제?', LINES, { ask: async (job) => { assert.match(job.user, /<질문>출시 언제\?<\/질문>/); return { answer: '2월이에요 [00:41]' }; } });
  assert.equal(answer, '2월이에요 [00:41]');
});

// ---------------------------------------------------------------- 모델 받기

function serve(body) {
  return new Promise((ok) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-length': body.length });
      res.end(body);
    }).listen(0, '127.0.0.1', () => ok(srv));
    srv.unref();
  });
}

test('모델 받기: 지문이 맞을 때만 쓰고, 필요한 파일만 꺼낸다', async (t) => {
  const src = tmp();
  const inner = path.join(src, MODEL.name);
  fs.mkdirSync(inner);
  for (const f of [...Object.values(MODEL.files), 'encoder-epoch-99-avg-1.onnx', 'README.md']) fs.writeFileSync(path.join(inner, f), `fake ${f}`);
  const tarball = path.join(src, 'm.tar.bz2');
  execFileSync('tar', ['-cjf', tarball, '-C', src, MODEL.name]);
  const body = fs.readFileSync(tarball);
  const srv = await serve(body);
  const url = `http://127.0.0.1:${srv.address().port}/m.tar.bz2`;
  t.after(() => { delete process.env.SEOPAI_MEET_MODEL_URL; delete process.env.SEOPAI_MEET_MODEL_SHA; });
  process.env.SEOPAI_MEET_MODEL_URL = url;

  // 지문이 다르면 쓰지 않는다
  process.env.SEOPAI_MEET_MODEL_SHA = '0'.repeat(64);
  const bad = createEngine({ dir: tmp() });
  await assert.rejects(bad.download(), /원본과 달라서/);
  assert.equal(bad.ready(), false);

  process.env.SEOPAI_MEET_MODEL_SHA = crypto.createHash('sha256').update(body).digest('hex');
  const dir = tmp();
  const engine = createEngine({ dir });
  const seen = [];
  const one = engine.download((got, total) => seen.push([got, total]));
  assert.equal(engine.downloading(), true);
  assert.equal(engine.download(), one); // 두 번 눌러도 한 번만 받는다
  await one;
  assert.equal(engine.ready(), true);
  assert.equal(engine.downloading(), false);
  assert.deepEqual(seen.at(-1), [body.length, body.length]);
  const kept = fs.readdirSync(path.join(dir, MODEL.name)).sort();
  assert.deepEqual(kept, Object.values(MODEL.files).sort()); // 큰 원본 모델과 나머지는 꺼내지 않는다
  assert.deepEqual(fs.readdirSync(dir), [MODEL.name]); // 받은 압축 파일은 지운다
});
