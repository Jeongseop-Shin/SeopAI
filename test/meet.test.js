'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createTranscriber, createEngine, MODELS } = require('../src/main/meet/engine');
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
  const opened = [];
  const meetings = createMeetings({
    dir,
    recognizer: (model) => { opened.push(model); return { recognizer: fakeRecognizer(words), tail: 0.2 }; },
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
  return { dir, sent, calls, opened, meetings, say };
}

test('회의: 확정 문장은 바로 파일에 남고, 끝내면 정리해서 저장한다', async () => {
  const { dir, sent, calls, opened, meetings, say } = setupMeetings({ words: ['첫 문장', '둘째', '셋째', '넷째'] });
  const m = meetings.start({ title: '', model: 'large' });
  assert.equal(m.title, '12월 22일 회의');
  assert.equal(m.model, 'large');
  assert.deepEqual(opened, ['large']);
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
  const fresh = createMeetings({ dir, recognizer: () => ({ recognizer: fakeRecognizer(['x']), tail: 0.8 }), summarize: async (lines) => ({ summary: [`${lines.length}문장 정리`], decisions: [], todos: [], next: '' }), answer: async () => '', send: () => {}, newId: () => 'n1', today: () => '2026-12-22' });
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

function serve(files) {
  const hits = [];
  return new Promise((ok) => {
    const srv = http.createServer((req, res) => {
      hits.push(req.url);
      const body = files[req.url];
      if (!body) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-length': body.length });
      res.end(body);
    }).listen(0, '127.0.0.1', () => ok({ srv, hits, base: `http://127.0.0.1:${srv.address().port}` }));
    srv.unref();
  });
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const NAMES = { encoder: 'enc.onnx', decoder: 'dec.onnx', joiner: 'join.onnx', tokens: 'tokens.txt' };

test('모델 받기 (압축 파일): 지문이 맞을 때만 쓰고, 필요한 파일만 꺼낸다', async () => {
  const src = tmp();
  const inner = path.join(src, 'fake-model');
  fs.mkdirSync(inner);
  for (const f of [...Object.values(NAMES), 'enc-fp32.onnx', 'README.md']) fs.writeFileSync(path.join(inner, f), `fake ${f}`);
  const tarball = path.join(src, 'm.tar.bz2');
  execFileSync('tar', ['-cjf', tarball, '-C', src, 'fake-model']);
  const body = fs.readFileSync(tarball);
  const { base } = await serve({ '/m.tar.bz2': body });
  const files = Object.fromEntries(Object.entries(NAMES).map(([k, name]) => [k, { name }]));
  const model = (hash) => ({ base: { id: 'base', label: '기본 모델', dir: 'fake-model', archive: { url: `${base}/m.tar.bz2`, sha256: hash, size: body.length }, files, tail: 0.8 } });

  const bad = createEngine({ dir: tmp(), models: model('0'.repeat(64)) });
  await assert.rejects(bad.download('base'), /원본과 달라서/);
  assert.equal(bad.ready('base'), false);

  const dir = tmp();
  const engine = createEngine({ dir, models: model(sha(body)) });
  const seen = [];
  const one = engine.download('base', (got, total) => seen.push([got, total]));
  assert.equal(engine.downloading('base'), true);
  assert.equal(engine.download('base'), one); // 두 번 눌러도 한 번만 받는다
  await one;
  assert.equal(engine.ready('base'), true);
  assert.equal(engine.downloading('base'), false);
  assert.deepEqual(seen.at(-1), [body.length, body.length]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'fake-model')).sort(), Object.values(NAMES).sort()); // 나머지는 꺼내지 않는다
  assert.deepEqual(fs.readdirSync(dir), ['fake-model']); // 받은 압축 파일은 지운다
  assert.deepEqual(engine.list().map((m) => [m.id, m.ready, m.size]), [['base', true, body.length]]);
});

test('모델 받기 (파일 하나씩): 파일마다 지문을 확인하고, 받다 만 것은 나머지만 받는다', async () => {
  const bodies = Object.fromEntries(Object.entries(NAMES).map(([k, name]) => [k, Buffer.from(`${k} 내용 ${name}`.repeat(50))]));
  const { base, hits } = await serve(Object.fromEntries(Object.entries(NAMES).map(([k, name]) => [`/${name}`, bodies[k]])));
  const files = (broken) => Object.fromEntries(Object.entries(NAMES).map(([k, name]) => [k, { name, url: `${base}/${name}`, sha256: k === broken ? 'f'.repeat(64) : sha(bodies[k]), size: bodies[k].length }]));
  const dir = tmp();
  const large = (broken) => ({ large: { id: 'large', label: '큰 모델', dir: 'big', files: files(broken), tail: 1.3 } });

  // 세 번째 파일이 원본과 다르면 거기서 멈춘다. 앞의 두 파일은 남는다
  await assert.rejects(createEngine({ dir, models: large('joiner') }).download('large'), /원본과 달라서/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'big')).sort(), ['dec.onnx', 'enc.onnx']); // .part도 남기지 않는다

  hits.length = 0;
  const engine = createEngine({ dir, models: large() });
  await engine.download('large');
  assert.equal(engine.ready('large'), true);
  assert.deepEqual(hits, ['/join.onnx', '/tokens.txt']); // 받아 둔 건 다시 받지 않는다
  assert.equal(engine.label('large'), '큰 모델');
  assert.throws(() => engine.create('nope'), /없는 음성 모델/);
});

test('두 모델 다 지문과 크기가 적혀 있고, 내려받는 곳은 https다', () => {
  for (const m of Object.values(MODELS)) {
    const fetched = m.archive ? [m.archive] : Object.values(m.files);
    for (const f of fetched) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
      assert.ok(f.size > 0);
      assert.match(f.url, /^https:\/\//);
    }
    assert.deepEqual(Object.keys(m.files).sort(), ['decoder', 'encoder', 'joiner', 'tokens']);
  }
  assert.match(MODELS.large.files.encoder.url, /\/resolve\/[0-9a-f]{40}\//); // 바뀌지 않게 커밋을 못 박는다
});

test('일시정지하면 말하던 문장을 거기서 끊는다', async () => {
  const { meetings } = setupMeetings({ words: ['멈추기', '전', '다시', '시작'] });
  meetings.start({ title: '' });
  meetings.feed(LOUD()); meetings.feed(LOUD()); // 말하는 중
  meetings.pause(true);
  assert.deepEqual(meetings.current().lines.map((l) => l.text), ['멈추기 전']);
  meetings.feed(LOUD()); // 멈춘 동안은 듣지 않는다
  meetings.pause(true); // 두 번 눌러도 그대로
  meetings.pause(false);
  meetings.feed(LOUD()); meetings.feed(LOUD()); meetings.feed(QUIET()); meetings.feed(QUIET()); meetings.feed(QUIET());
  assert.deepEqual(meetings.current().lines.map((l) => l.text), ['멈추기 전', '다시 시작']); // 붙지 않는다
  await meetings.stop();
});

test('회의 중에 지운 문장이 이미 정리에 들어갔으면, 끝낼 때 남은 문장으로 처음부터 다시 정리한다', async () => {
  const { calls, meetings, say } = setupMeetings({ words: ['ㄱ', '비밀 얘기', 'ㄷ', 'ㄹ'] });
  meetings.start({ title: '' });
  say(3);
  await meetings.roll(); // ㄱ, 비밀 얘기, ㄷ 이 정리에 들어갔다
  assert.throws(() => meetings.removeLine('m1', 1, '다른 글'), /찾지 못했어요/);
  const after = meetings.removeLine('m1', 1, '비밀 얘기');
  assert.deepEqual(after.lines.map((l) => l.text), ['ㄱ', 'ㄷ']);
  assert.equal(after.live.dirty, true);
  say(1);
  const done = await meetings.stop();
  assert.deepEqual(calls.at(-1).lines, ['ㄱ', 'ㄷ', 'ㄹ']); // 지운 문장 없이 처음부터
  assert.equal(calls.at(-1).before, null);
  assert.ok(!JSON.stringify(done).includes('비밀 얘기'));
});

test('정리 전에 지운 문장은 다시 정리할 필요 없이 그냥 빠진다', async () => {
  const { calls, meetings, say } = setupMeetings({ words: ['ㄱ', 'ㄴ', 'ㄷ'] });
  meetings.start({ title: '' });
  say(3);
  assert.equal(meetings.removeLine('m1', 2, 'ㄷ').live.dirty, false);
  await meetings.stop();
  assert.deepEqual(calls.at(-1).lines, ['ㄱ', 'ㄴ']);
});

test('끝난 회의에서 문장을 지우면 다시 정리하라고 표시하고, 다시 정리하면 표시가 사라진다', async () => {
  const { meetings, say } = setupMeetings({ words: ['ㄱ', 'ㄴ'] });
  meetings.start({ title: '' });
  say(2);
  await meetings.stop();
  const m = meetings.removeLine('m1', 0, 'ㄱ');
  assert.equal(m.notes.stale, true);
  assert.equal(meetings.get('m1').lines.length, 1);
  const again = await meetings.redo('m1');
  assert.equal(again.notes.stale, undefined);
});
