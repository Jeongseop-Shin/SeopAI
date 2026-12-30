'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createTranscriber, createEngine, choose, spoken, MODELS, PARTS, RETIRED } = require('../src/main/meet/engine');
const { createEar } = require('../src/main/meet/ear');
const { serve: serveEar } = require('../src/main/meet/worker');
const { EventEmitter } = require('node:events');
const { createMeetings, pieces } = require('../src/main/meet/meetings');
const { readMeeting, askMeeting } = require('../src/main/interpret');

const store = require('../src/main/store');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'seop-meet-'));
const QUIET = () => new Float32Array(1600);

/** 밀린 일이 끝날 때까지 */
const settled = () => new Promise((ok) => { setTimeout(ok, 5); });

/**
 * 가짜 귀. 큰 소리 0.1초마다 단어 하나를 듣고, 말하다가 0.3초 조용하면 문장이 끝난다.
 * 진짜 엔진(createEngine().create())과 같은 모양이다. 소리 크기에 단어 번호를 숨겨 둔다.
 */
function fakeEars(words, { final = null, draft } = {}) {
  const read = (samples) => {
    const out = [];
    for (let i = 0; i < samples.length; i += 1600) if (samples[i] > 0.5) out.push(words[Math.round((samples[i] - 0.6) * 1000) % words.length]);
    return out.join(' ');
  };
  return {
    listen() {
      let quiet = 9;
      return (chunk) => { quiet = chunk[0] > 0.5 ? 0 : quiet + 1; return quiet < 3; };
    },
    draft: draft || (async (samples) => read(samples)),
    final: final && (async (samples) => final(read(samples))),
  };
}
/** n번째 단어를 말하는 소리 */
const WORD = (n) => new Float32Array(1600).fill(0.6 + n / 1000);

test('받아 적기: 말하는 동안 흐린 글자, 끝나면 다시 듣고 확정, 시각', async () => {
  const parts = [];
  const lines = [];
  const tx = createTranscriber(fakeEars(['회의를', '시작', '합니다', '예산은', '확정'], { final: (t) => `${t}.` }), { partial: (t) => parts.push(t), line: (l) => lines.push(l) });
  for (let i = 0; i < 20; i += 1) tx.feed(QUIET()); // 2초 조용
  tx.feed(WORD(0)); tx.feed(WORD(1)); tx.feed(WORD(2));
  await settled();
  assert.deepEqual(parts, ['회의를']); // 흐린 글자는 0.6초마다 새로 적는다
  assert.equal(lines.length, 0);
  for (let i = 0; i < 3; i += 1) tx.feed(QUIET());
  await settled();
  assert.deepEqual(lines, [{ t: 1.2, text: '회의를 시작 합니다.' }]); // 말하기 0.8초 전부터 듣는다
  assert.equal(parts.at(-1), '');
  tx.feed(WORD(3)); tx.feed(WORD(4));
  await tx.finish(); // 끝내기 직전 말도 남는다
  assert.equal(lines.at(-1).text, '예산은 확정.');
  tx.feed(WORD(0)); // 끝낸 뒤에는 무시
  await settled();
  assert.equal(lines.length, 2);
  assert.equal(tx.seconds(), 2.8);
});

test('받아 적기: 확정이 늦어도 말한 순서대로 나온다', async () => {
  const lines = [];
  let slow = true;
  const ears = fakeEars(['하나요', '둘이요']);
  ears.final = async (samples) => {
    const first = slow;
    slow = false;
    await new Promise((ok) => { setTimeout(ok, first ? 30 : 1); });
    return ears.draft(samples);
  };
  const tx = createTranscriber(ears, { partial: () => {}, line: (l) => lines.push(l.text) });
  for (const n of [0, 1]) { tx.feed(WORD(n)); for (let i = 0; i < 3; i += 1) tx.feed(QUIET()); }
  await tx.finish();
  assert.deepEqual(lines, ['하나요', '둘이요']);
});

test('받아 적기: 쉬지 않고 말해도 14초쯤에서 끊고, 끊은 자리에서 말이 빠지지 않는다', async () => {
  const words = Array.from({ length: 200 }, (_, i) => `말${i}`);
  const lines = [];
  const tx = createTranscriber(fakeEars(words), { partial: () => {}, line: (l) => lines.push(l) });
  for (let i = 0; i < 200; i += 1) tx.feed(WORD(i)); // 20초
  await tx.finish();
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.flatMap((l) => l.text.split(' ')), words);
  assert.ok(lines[1].t > 9 && lines[1].t <= 14.1);
});

test('받아 적기: 잡음에서 지어낸 말은 남기지 않는다', async () => {
  assert.equal(spoken('그.'), false);
  assert.equal(spoken('네.'), true);
  assert.equal(choose('다음 영상에서 만나요.', '시안 색감만 바꿔 주세요'), '시안 색감만 바꿔 주세요');
  assert.equal(choose('감사합니다.', '감사합니다'), '감사합니다.'); // 정말 한 말은 남긴다
  assert.equal(choose('', '짧은 말'), '짧은 말');
  assert.equal(choose('네 '.repeat(40), '네 그렇죠'), '네 그렇죠'); // 끝없이 되풀이한 글
  assert.equal(choose('견적서는 다음 주까지 공유 드릴게요.', '견적 서는 다음 주 까지 공유드릴게요'), '견적서는 다음 주까지 공유 드릴게요.');
  const lines = [];
  const tx = createTranscriber(fakeEars(['그'], { final: () => '다음 영상에서 만나요.' }), { partial: () => {}, line: (l) => lines.push(l) });
  tx.feed(WORD(0));
  await tx.finish();
  assert.deepEqual(lines, []);
});

test('받아 적기: 다시 듣다가 실패하면 빠른 모델이 적은 글로 남긴다', async () => {
  const lines = [];
  const bad = [];
  const tx = createTranscriber(fakeEars(['그대로', '남아요'], { final: () => { throw new Error('메모리 부족'); } }), { partial: () => {}, line: (l) => lines.push(l.text), trouble: (e) => bad.push(e.message) });
  tx.feed(WORD(0)); tx.feed(WORD(1));
  await tx.finish();
  assert.deepEqual(lines, ['그대로 남아요']);
  assert.deepEqual(bad, ['메모리 부족']);
});

function setupMeetings({ words = ['가요'], summarize, answer } = {}) {
  store.stop();
  process.env.SEOPAI_HOME = tmp(); // 시험마다 새 자료로 시작한다
  const box = store.meets;
  const sent = [];
  let id = 0;
  let clock = Date.parse('2026-12-22T01:00:00Z');
  const calls = [];
  const opened = [];
  const meetings = createMeetings({
    box,
    hear: async (model) => { opened.push(model); return (on) => createTranscriber(fakeEars(words), on); },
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
  let word = 0;
  const loud = () => { meetings.feed(WORD(word)); word += 1; };
  const say = async (n = 1) => { for (let i = 0; i < n; i += 1) { loud(); meetings.feed(QUIET()); meetings.feed(QUIET()); meetings.feed(QUIET()); } await settled(); };
  return { box, sent, calls, opened, meetings, say, loud };
}

test('회의: 확정 문장은 바로 저장되고, 끝내면 정리해서 저장한다', async () => {
  const { box, sent, calls, opened, meetings, say } = setupMeetings({ words: ['첫 문장', '둘째', '셋째', '넷째'] });
  const m = await meetings.start({ title: '', model: 'light' });
  assert.equal(m.title, '12월 22일 회의');
  assert.equal(m.model, 'light');
  assert.deepEqual(opened, ['light']);
  await assert.rejects(meetings.start({ title: 'x' }), /이미/);
  assert.equal(meetings.busy(), true);
  await say(2);
  const onDisk = box.get('m1');
  assert.deepEqual(onDisk.lines.map((l) => l.text), ['첫 문장', '둘째']);
  assert.equal(onDisk.status, 'live');
  assert.ok(sent.some((e) => e.type === 'line' && e.live.id === 'm1'));

  meetings.pause(true);
  await say(1); // 일시정지 중에는 듣지 않는다
  meetings.pause(false);
  await say(1);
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
  const { calls, meetings, say } = setupMeetings({ words: ['가요', '나요', '다요', '라요', '마요'] });
  await meetings.start({ title: '주간 회의' });
  await say(3);
  await meetings.roll();
  assert.deepEqual(calls[0].lines, ['가요', '나요', '다요']);
  await say(2);
  await meetings.roll();
  assert.deepEqual(calls[1].lines, ['라요', '마요']); // 지난번 정리 뒤의 문장만
  assert.deepEqual(calls[1].before.summary, ['1번째 정리']);
  await meetings.roll(); // 새 문장이 없으면 부르지 않는다
  assert.equal(calls.length, 2);
  await meetings.stop();
  assert.equal(calls.length, 2);
});

test('회의 없이 끝내도 정리를 부르지 않는다', async () => {
  const { calls, meetings } = setupMeetings();
  await meetings.start({ title: '빈 회의' });
  const done = await meetings.stop();
  assert.equal(done.lines.length, 0);
  assert.equal(done.notes, null);
  assert.equal(calls.length, 0);
});

test('앱이 꺼져서 끝내지 못한 회의는 끊긴 회의가 되고, 다시 정리할 수 있다', async () => {
  const { box, meetings, say } = setupMeetings({ words: ['하나', '두울'] });
  await meetings.start({ title: '끊길 회의' });
  await say(2);
  store.stop(); // 앱이 꺼졌다가 켜진다
  const fresh = createMeetings({ box, hear: async () => (on) => createTranscriber(fakeEars(['x']), on), summarize: async (lines) => ({ summary: [`${lines.length}문장 정리`], decisions: [], todos: [], next: '' }), answer: async () => '', send: () => {}, newId: () => 'n1', today: () => '2026-12-22' });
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
  const { box, calls, meetings } = setupMeetings();
  box.put({ id: 'old', title: '긴 회의', date: '2026-12-21', startedAt: 1, status: 'done', notes: null });
  long.forEach((l) => box.addLine('old', l));
  await meetings.redo('old');
  assert.equal(calls.length, split.length);
  assert.equal(calls[0].before, null);
  assert.deepEqual(calls[1].before.summary, ['1번째 정리']);
});

test('기록에서 묻기, 할 일 넣은 표시, 이름 바꾸기, 지우기', async () => {
  const { meetings, say } = setupMeetings({ words: ['예산은 3월까지'] });
  await meetings.start({ title: '예산 회의' });
  await say(1);
  assert.equal(await meetings.ask('', '마감이 언제야?'), '1문장에서: 마감이 언제야?');
  assert.throws(() => meetings.remove('m1'), /받아 적는 중/);
  await meetings.stop();
  const [id] = store.todos.put([{ task: '보고서 쓰기' }]);
  assert.deepEqual(meetings.marked('m1', [['보고서 쓰기', id]]).notes.added, ['보고서 쓰기']);
  assert.equal(meetings.rename('m1', '  3월 예산  ').title, '3월 예산');
  assert.equal(await meetings.ask('m1', '뭐였지'), '1문장에서: 뭐였지');
  meetings.remove('m1');
  assert.equal(meetings.list().length, 0);
  assert.equal(meetings.get('m1'), null);
});

test.after(() => store.stop());

test('정리가 실패하면 회의는 그대로 끝나고 오류만 알린다', async () => {
  const { sent, meetings, say } = setupMeetings({ summarize: async () => { throw new Error('Ollama 꺼짐'); } });
  await meetings.start({ title: '' });
  await say(1);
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
const pack = (name, files) => {
  const src = tmp();
  fs.mkdirSync(path.join(src, name));
  for (const f of files) fs.writeFileSync(path.join(src, name, f), `fake ${f}`);
  execFileSync('tar', ['-cjf', path.join(src, 'm.tar.bz2'), '-C', src, name]);
  return fs.readFileSync(path.join(src, 'm.tar.bz2'));
};

test('모델 받기: 지문이 맞을 때만 쓰고, 필요한 파일만 꺼내고, 예전 모델은 지운다', async () => {
  const vad = Buffer.from('말소리 감지');
  const quick = pack('quick', ['model.onnx', 'tokens.txt', 'README.md']);
  const big = pack('big', ['enc.onnx', 'dec.onnx', 'test.wav']);
  const { base, hits } = await serve({ '/vad.onnx': vad, '/quick.tar.bz2': quick, '/big.tar.bz2': big });
  const parts = (broken) => ({
    vad: { dir: 'vad', files: { vad: { name: 'vad.onnx', url: `${base}/vad.onnx`, sha256: broken === 'vad' ? 'f'.repeat(64) : sha(vad), size: vad.length } } },
    quick: { dir: 'quick', archive: { url: `${base}/quick.tar.bz2`, sha256: sha(quick), size: quick.length }, files: { m: { name: 'model.onnx' }, t: { name: 'tokens.txt' } } },
    big: { dir: 'big', archive: { url: `${base}/big.tar.bz2`, sha256: broken === 'big' ? '0'.repeat(64) : sha(big), size: big.length }, files: { e: { name: 'enc.onnx' }, d: { name: 'dec.onnx' } } },
  });
  const models = { accurate: { id: 'accurate', label: '정확한 모델', parts: ['vad', 'quick', 'big'] }, light: { id: 'light', label: '가벼운 모델', parts: ['vad', 'quick'] } };
  const all = vad.length + quick.length + big.length;

  const dir = tmp();
  fs.mkdirSync(path.join(dir, RETIRED[0]));
  await assert.rejects(createEngine({ dir, models, parts: parts('big') }).download('accurate'), /원본과 달라서/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'big')), []); // 다른 파일은 쓰지도 남기지도 않는다
  assert.ok(fs.existsSync(path.join(dir, RETIRED[0]))); // 새 모델을 못 받았으면 예전 것을 두고 본다

  hits.length = 0;
  const engine = createEngine({ dir, models, parts: parts() });
  assert.equal(engine.ready('light'), true); // 앞에서 받아 둔 묶음은 두 모델이 같이 쓴다
  assert.equal(engine.ready('accurate'), false);
  assert.deepEqual(engine.list().map((m) => [m.id, m.ready, m.size]), [['accurate', false, big.length], ['light', true, vad.length + quick.length]]); // 남은 것만 받는다
  const seen = [];
  const one = engine.download('accurate', (got, total) => seen.push([got, total]));
  assert.equal(engine.downloading('accurate'), true);
  assert.equal(engine.download('accurate'), one); // 두 번 눌러도 한 번만 받는다
  await one;
  assert.deepEqual(hits, ['/big.tar.bz2']);
  assert.deepEqual(seen.at(-1), [big.length, big.length]);
  assert.equal(engine.ready('accurate'), true);
  assert.equal(engine.list()[0].size, all);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['big', 'quick', 'vad']); // 압축 파일과 예전 모델은 지운다
  assert.deepEqual(fs.readdirSync(path.join(dir, 'quick')).sort(), ['model.onnx', 'tokens.txt']);
  await assert.rejects(engine.create('nope'), /없는 음성 모델/);
  await assert.rejects(createEngine({ dir: tmp(), models, parts: parts('vad') }).download('light'), /원본과 달라서/);
});

test('모델 받기: 두 모델을 같이 눌러도 같은 묶음은 한 번만 받는다', async () => {
  const vad = Buffer.from('감지');
  const { base, hits } = await serve({ '/vad.onnx': vad });
  const parts = { vad: { dir: 'vad', files: { vad: { name: 'vad.onnx', url: `${base}/vad.onnx`, sha256: sha(vad), size: vad.length } } } };
  const engine = createEngine({ dir: tmp(), parts, models: { a: { id: 'a', label: 'a', parts: ['vad'] }, b: { id: 'b', label: 'b', parts: ['vad'] } } });
  await Promise.all([engine.download('a'), engine.download('b')]);
  assert.deepEqual(hits, ['/vad.onnx']);
});

test('받는 묶음마다 지문과 크기가 적혀 있고, 내려받는 곳은 https다', () => {
  for (const p of Object.values(PARTS)) {
    for (const f of p.archive ? [p.archive] : Object.values(p.files)) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
      assert.ok(f.size > 0);
      assert.match(f.url, /^https:\/\//);
    }
  }
  for (const m of Object.values(MODELS)) assert.ok(m.parts.every((name) => PARTS[name]));
  const engine = createEngine({ dir: tmp() });
  assert.equal(engine.names().base, '예전 기본 모델'); // 지난 회의에 적힌 이름
  assert.equal(engine.names().accurate, '정확한 모델');
});

// ---------------------------------------------------------------- 받아 적기 프로세스

/** 같은 프로세스 안에서 도는 가짜 프로세스. 보낸 것은 다음 차례에 도착한다. */
function fakeFork(makeEars) {
  const procs = [];
  return {
    procs,
    fork() {
      const proc = new EventEmitter();
      const port = new EventEmitter();
      proc.dead = false;
      proc.postMessage = (data) => setImmediate(() => { if (!proc.dead) port.emit('message', { data }); });
      port.postMessage = (m) => setImmediate(() => { if (!proc.dead) proc.emit('message', m); });
      proc.kill = () => { if (proc.dead) return; proc.dead = true; setImmediate(() => proc.emit('exit', 0)); };
      serveEar(port, () => ({ create: async (id) => makeEars(id) }));
      procs.push(proc);
      return proc;
    },
  };
}
const collect = () => { const got = { lines: [], trouble: [] }; return { got, on: { partial: () => {}, line: (l) => got.lines.push(l), trouble: (e) => got.trouble.push(e.message) } }; };

test('받아 적기 프로세스: 소리를 넘기면 문장이 오고, 끝나면 잠시 뒤 닫는다', async () => {
  const { fork, procs } = fakeFork(() => fakeEars(['따로', '돌아요']));
  const ear = createEar({ fork, dir: 'x', rest: 20 });
  const { got, on } = collect();
  const tx = (await ear.open('light'))(on);
  tx.feed(WORD(0)); tx.feed(WORD(1));
  await tx.finish();
  assert.deepEqual(got.lines.map((l) => l.text), ['따로 돌아요']);
  assert.equal(tx.seconds(), 0.2);
  assert.equal(ear.running(), true);
  const again = (await ear.open('light'))(collect().on); // 바로 다음 회의는 연 것을 다시 쓴다
  await new Promise((ok) => { setTimeout(ok, 40); });
  assert.equal(procs.length, 1);
  assert.equal(ear.running(), true); // 회의 중에는 닫지 않는다
  await again.finish();
  await new Promise((ok) => { setTimeout(ok, 40); });
  assert.equal(ear.running(), false);
});

test('받아 적기 프로세스: 회의 중에 죽으면 다시 띄워서 이어 적고, 시각도 이어진다', async () => {
  const { fork, procs } = fakeFork(() => fakeEars(['앞에요', '죽은뒤', '이어서']));
  const ear = createEar({ fork, dir: 'x', rest: 5 });
  const { got, on } = collect();
  const tx = (await ear.open('light'))(on);
  tx.feed(WORD(0)); for (let i = 0; i < 9; i += 1) tx.feed(QUIET());
  await settled();
  procs[0].kill();
  await new Promise((ok) => { procs[0].once('exit', ok); });
  tx.feed(WORD(1)); tx.feed(WORD(2)); // 다시 뜨는 동안 들어온 소리
  await tx.finish();
  assert.equal(procs.length, 2);
  assert.deepEqual(got.lines, [{ t: 0, text: '앞에요' }, { t: 1, text: '죽은뒤 이어서' }]);
});

test('받아 적기 프로세스: 자꾸 죽으면 알리고, 끝내기는 막히지 않는다', async () => {
  let n = 0;
  const { fork, procs } = fakeFork(() => { n += 1; if (n > 1) throw new Error('모델을 못 열어요'); return fakeEars(['x']); });
  const ear = createEar({ fork, dir: 'x', rest: 5 });
  const { got, on } = collect();
  const tx = (await ear.open('light'))(on);
  procs[0].kill();
  await new Promise((ok) => { setTimeout(ok, 50); });
  assert.match(got.trouble.at(-1), /자꾸 멈춰서/);
  await tx.finish();
  await assert.rejects(ear.open('light'), /못 열어요/);
});

test('일시정지하면 말하던 문장을 거기서 끊는다', async () => {
  const { meetings, loud } = setupMeetings({ words: ['멈추기', '전', '다시', '시작'] });
  await meetings.start({ title: '' });
  loud(); loud(); // 말하는 중
  meetings.pause(true);
  await settled();
  assert.deepEqual(meetings.current().lines.map((l) => l.text), ['멈추기 전']);
  meetings.feed(WORD(0)); // 멈춘 동안은 듣지 않는다
  meetings.pause(true); // 두 번 눌러도 그대로
  meetings.pause(false);
  loud(); loud(); meetings.feed(QUIET()); meetings.feed(QUIET()); meetings.feed(QUIET());
  await settled();
  assert.deepEqual(meetings.current().lines.map((l) => l.text), ['멈추기 전', '다시 시작']); // 붙지 않는다
  await meetings.stop();
});

test('회의 중에 지운 문장이 이미 정리에 들어갔으면, 끝낼 때 남은 문장으로 처음부터 다시 정리한다', async () => {
  const { calls, meetings, say } = setupMeetings({ words: ['가요', '비밀 얘기', '다요', '라요'] });
  await meetings.start({ title: '' });
  await say(3);
  await meetings.roll(); // 세 문장이 다 정리에 들어갔다
  assert.throws(() => meetings.removeLine('m1', 1, '다른 글'), /찾지 못했어요/);
  const after = meetings.removeLine('m1', 1, '비밀 얘기');
  assert.deepEqual(after.lines.map((l) => l.text), ['가요', '다요']);
  assert.equal(after.live.dirty, true);
  await say(1);
  const done = await meetings.stop();
  assert.deepEqual(calls.at(-1).lines, ['가요', '다요', '라요']); // 지운 문장 없이 처음부터
  assert.equal(calls.at(-1).before, null);
  assert.ok(!JSON.stringify(done).includes('비밀 얘기'));
});

test('정리 전에 지운 문장은 다시 정리할 필요 없이 그냥 빠진다', async () => {
  const { calls, meetings, say } = setupMeetings({ words: ['가요', '나요', '다요'] });
  await meetings.start({ title: '' });
  await say(3);
  assert.equal(meetings.removeLine('m1', 2, '다요').live.dirty, false);
  await meetings.stop();
  assert.deepEqual(calls.at(-1).lines, ['가요', '나요']);
});

test('끝난 회의에서 문장을 지우면 다시 정리하라고 표시하고, 다시 정리하면 표시가 사라진다', async () => {
  const { meetings, say } = setupMeetings({ words: ['가요', '나요'] });
  await meetings.start({ title: '' });
  await say(2);
  await meetings.stop();
  const m = meetings.removeLine('m1', 0, '가요');
  assert.equal(m.notes.stale, true);
  assert.equal(meetings.get('m1').lines.length, 1);
  const again = await meetings.redo('m1');
  assert.equal(again.notes.stale, undefined);
});
