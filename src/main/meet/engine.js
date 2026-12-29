'use strict';
/**
 * 한국어 음성 인식 엔진. 회의실처럼 마이크가 먼 곳에서도 알아듣게 세 단계로 듣는다.
 *
 * 1. 말소리 감지(silero-vad): 말하는 구간만 잘라 낸다. 조용한 소리를 모델에 넣으면 없는 말을 지어내기 때문이다.
 * 2. 빠른 모델(SenseVoice): 말하는 동안 흐린 글자를 띄운다.
 * 3. 정확한 모델(Whisper turbo): 말이 끝난 문장을 통째로 다시 듣고 확정한다.
 *
 * 모델은 처음 한 번 받아 이 PC에 둔다. 받은 파일은 미리 적어 둔 지문(SHA-256)과
 * 맞는지 확인하고 나서만 쓴다. 중간에 누가 바꿔치기한 모델은 쓰지 않는다.
 * 소리는 이 PC 안에서만 글자로 바뀌고 어디에도 저장하지 않는다.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const RATE = 16000;
const HUB = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';

/**
 * 받는 묶음.
 * archive: 압축 파일 하나를 받아 필요한 파일만 꺼낸다. 없으면 files의 파일을 하나씩 받는다.
 */
const PARTS = {
  vad: {
    dir: 'silero-vad',
    files: {
      vad: { name: 'silero_vad.onnx', url: `${HUB}/silero_vad.onnx`, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', size: 643854 },
    },
  },
  sense: {
    dir: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17',
    archive: {
      url: `${HUB}/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2`,
      sha256: '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',
      size: 163002883,
    },
    files: { senseModel: { name: 'model.int8.onnx' }, senseTokens: { name: 'tokens.txt' } },
  },
  whisper: {
    dir: 'sherpa-onnx-whisper-turbo',
    archive: {
      url: `${HUB}/sherpa-onnx-whisper-turbo.tar.bz2`,
      sha256: 'b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22',
      size: 563790207,
    },
    files: {
      whisperEncoder: { name: 'turbo-encoder.int8.onnx' },
      whisperDecoder: { name: 'turbo-decoder.int8.onnx' },
      whisperTokens: { name: 'turbo-tokens.txt' },
    },
  },
};

/** 고를 수 있는 모델 */
const MODELS = {
  accurate: {
    id: 'accurate',
    label: '정확한 모델',
    about: '말하는 동안 빠르게 띄우고, 말이 끝나면 Whisper turbo가 다시 듣고 고쳐 적어요. 마이크가 멀어도 잘 알아들어요.',
    parts: ['vad', 'sense', 'whisper'],
  },
  light: {
    id: 'light',
    label: '가벼운 모델',
    about: 'SenseVoice만 써요. 느린 PC나 노트북에서도 바로 나오지만, 띄어쓰기가 어색할 때가 있어요.',
    parts: ['vad', 'sense'],
  },
};
/** 예전 회의에 적혀 있는 모델 이름. 이제 고를 수는 없다. */
const PAST = { base: '예전 기본 모델', large: '예전 큰 모델 (174M)' };
/** 이제 안 쓰는 모델 폴더. 새 모델을 받고 나면 지워서 자리를 비운다. */
const RETIRED = ['sherpa-onnx-streaming-zipformer-korean-2024-06-16', 'icefall-asr-ko-streaming-zipformer-174m'];

const weigh = (part) => (part.archive ? part.archive.size : Object.values(part.files).reduce((n, f) => n + f.size, 0));

/**
 * @param dir 모델을 둘 폴더
 * @param get 내려받기에 쓸 fetch. 앱에서는 회사 프록시 설정을 따르는 Electron의 net.fetch를 준다.
 * @param models, parts 시험할 때 바꿔 끼운다
 */
function createEngine({ dir, get = fetch, models = MODELS, parts = PARTS }) {
  const spec = (id) => {
    const m = Object.hasOwn(models, id) ? models[id] : null;
    if (!m) throw new Error('없는 음성 모델이에요.');
    return m;
  };
  const partFile = (name, key) => path.join(dir, parts[name].dir, parts[name].files[key].name);
  const partReady = (name) => Object.keys(parts[name].files).every((k) => fs.existsSync(partFile(name, k)));
  const missing = (id) => spec(id).parts.filter((name) => !partReady(name));
  const ready = (id) => missing(id).length === 0;
  /** 아직 받아야 하는 크기. 다 받았으면 전체 크기 */
  const size = (id) => (ready(id) ? spec(id).parts : missing(id)).reduce((n, name) => n + weigh(parts[name]), 0);
  const fetching = new Map();

  /** 음성 인식 라이브러리. 아직 npm install을 안 했으면 알아들을 말로 알려 준다. */
  function library() {
    try {
      return require('sherpa-onnx-node');
    } catch {
      throw Object.assign(new Error('음성 인식 부품이 아직 설치되지 않았어요. SeopAI를 끄고 SeopAI 폴더에서 npm install을 한 번 한 뒤 다시 켜 주세요.'), { install: true });
    }
  }

  /** url을 to에 받으면서 지문을 확인한다. 다르면 지우고 오류. */
  async function fetchFile(url, sha256, to, onBytes) {
    let res;
    try {
      res = await get(url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
    } catch {
      throw new Error(`모델을 받을 수 없어요. 인터넷 연결을 확인하고, 회사 방화벽이 ${new URL(url).hostname} 접속을 막고 있지 않은지 확인해 주세요.`);
    }
    if (!res.ok || !res.body) throw new Error(`모델을 받을 수 없어요 (${res.status}).`);
    const hash = crypto.createHash('sha256');
    const body = Readable.fromWeb(res.body);
    body.on('data', (chunk) => { hash.update(chunk); onBytes(chunk.length); });
    try {
      await pipeline(body, fs.createWriteStream(to));
    } catch {
      fs.rmSync(to, { force: true });
      throw new Error('모델을 받다가 끊겼어요. 다시 눌러 주세요.');
    }
    if (hash.digest('hex') !== sha256) {
      fs.rmSync(to, { force: true });
      throw new Error('받은 모델 파일이 원본과 달라서 쓰지 않았어요. 다시 받아 주세요.');
    }
  }

  /** 압축 파일에서 필요한 파일만 꺼낸다. Windows 10 이상과 Mac에는 tar가 들어 있다. */
  function untar(name, archive) {
    const m = parts[name];
    // Windows에 Git을 깔면 다른 tar가 먼저 잡혀서 C: 경로를 잘못 읽으므로 Windows 것을 콕 집어 쓴다.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const members = Object.values(m.files).map((f) => `${m.dir}/${f.name}`);
    return new Promise((ok, no) => execFile(tar, ['-xjf', archive, '-C', dir, ...members], { windowsHide: true, timeout: 10 * 60 * 1000 }, (err) => (err ? no(new Error('모델 압축을 풀지 못했어요. 디스크 공간이 넉넉한지 확인해 주세요.')) : ok())));
  }

  /** 묶음 하나를 받는다. 두 모델이 같은 묶음을 쓰므로 동시에 눌러도 한 번만 받는다. */
  const pulling = new Map();
  function pull(name, onBytes) {
    const now = pulling.get(name);
    if (now) { now.watch.push(onBytes); onBytes(now.got); return now.job; }
    const p = parts[name];
    const self = { got: 0, watch: [onBytes] };
    const count = (n) => { self.got += n; self.watch.forEach((f) => f(n)); };
    self.job = (async () => {
      fs.mkdirSync(path.join(dir, p.dir), { recursive: true });
      if (p.archive) {
        const part = path.join(dir, `${p.dir}.tar.bz2.part`);
        try {
          await fetchFile(p.archive.url, p.archive.sha256, part, count);
          await untar(name, part);
        } finally {
          fs.rmSync(part, { force: true });
        }
      } else {
        for (const [key, f] of Object.entries(p.files)) {
          const to = partFile(name, key);
          if (fs.existsSync(to)) { count(f.size); continue; } // 지난번에 받다 만 나머지만
          await fetchFile(f.url, f.sha256, `${to}.part`, count);
          fs.renameSync(`${to}.part`, to);
        }
      }
      if (!partReady(name)) throw new Error('모델 파일이 빠져 있어요. 다시 받아 주세요.');
    })().finally(() => pulling.delete(name));
    pulling.set(name, self);
    return self.job;
  }

  /** 모델을 받는다. progress(받은 바이트, 전체 바이트). 이미 받는 중이면 그걸 기다린다. */
  function fetchModel(id, progress = () => {}) {
    spec(id);
    if (fetching.has(id)) return fetching.get(id);
    const job = (async () => {
      const total = size(id);
      let got = 0;
      let last = 0;
      const onBytes = (n) => {
        got += n;
        if (Date.now() - last > 250) { last = Date.now(); progress(Math.min(got, total), total); }
      };
      for (const name of missing(id)) await pull(name, onBytes);
      progress(total, total);
      for (const old of RETIRED) {
        try { fs.rmSync(path.join(dir, old), { recursive: true, force: true }); } catch { /* 쓰는 중이면 다음에 */ }
      }
    })().finally(() => fetching.delete(id));
    fetching.set(id, job);
    return job;
  }

  /** 받아쓰기에 쓸 CPU 수. 절반만 써서 회의 중에 다른 프로그램이 느려지지 않게 한다. */
  const threads = Math.min(8, Math.max(2, Math.floor(os.cpus().length / 2)));

  /** 한 덩어리를 통째로 듣는 인식기를 만든다. 듣는 동안 화면이 멈추지 않게 다른 스레드에서 돈다. */
  async function offline(so, modelConfig, numThreads, options = {}) {
    const recognizer = await so.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: { ...modelConfig, numThreads, provider: 'cpu', debug: 0 },
    });
    return async (samples) => {
      const stream = recognizer.createStream();
      for (const [key, value] of Object.entries(options)) stream.setOption(key, value);
      stream.acceptWaveform({ sampleRate: RATE, samples });
      return (await recognizer.decodeAsync(stream)).text;
    };
  }

  /** 말소리 감지. 회의마다 새로 만든다. 지금 말하는 중인지만 알려 주고, 문장을 자르는 일은 createTranscriber가 한다. */
  function listen(so) {
    const vad = new so.Vad({
      sileroVad: {
        model: partFile('vad', 'vad'),
        threshold: 0.35, // 마이크에서 먼 사람 말도 놓치지 않게 조금 낮춘다
        minSilenceDuration: 0.6, // 말이 이만큼 끊기면 한 문장으로 본다
        minSpeechDuration: 0.2,
        windowSize: 512,
        maxSpeechDuration: 40,
      },
      sampleRate: RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    }, 60);
    return (chunk) => {
      vad.acceptWaveform(chunk);
      while (!vad.isEmpty()) vad.pop(); // 부품이 자른 소리는 앞뒤가 짧게 잘려서 쓰지 않는다
      return vad.isDetected();
    };
  }

  /**
   * 모델을 연다. 몇 초 걸린다. 받아 적기 프로세스(worker.js) 안에서만 부른다.
   * @returns { listen() => (chunk) => 말하는 중인지, draft(samples), final(samples) 또는 null }
   */
  async function create(id) {
    const m = spec(id);
    if (!ready(id)) throw new Error(`${m.label}을 먼저 받아 주세요.`);
    const so = library();
    const draft = await offline(so, {
      senseVoice: { model: partFile('sense', 'senseModel'), language: 'ko', useInverseTextNormalization: 1 },
      tokens: partFile('sense', 'senseTokens'),
    }, 2);
    const final = m.parts.includes('whisper') ? await offline(so, {
      whisper: { encoder: partFile('whisper', 'whisperEncoder'), decoder: partFile('whisper', 'whisperDecoder'), language: 'ko', task: 'transcribe' },
      tokens: partFile('whisper', 'whisperTokens'),
    }, threads, { max_tokens_per_second: '25' }) : null; // 원래 6이라 빠르게 말한 한국어가 중간에 잘린다
    return { listen: () => listen(so), draft, final };
  }

  return {
    ready,
    download: fetchModel,
    downloading: (id) => fetching.has(id),
    create,
    installed: () => { try { library(); return true; } catch { return false; } },
    /** 화면에 보일 모델 목록 */
    list: () => Object.values(models).map((m) => ({
      id: m.id, label: m.label, about: m.about, size: size(m.id), ready: ready(m.id), downloading: fetching.has(m.id),
    })),
    /** 지난 회의에 적힌 모델까지, 번호마다 이름 */
    names: () => ({ ...PAST, ...Object.fromEntries(Object.values(models).map((m) => [m.id, m.label])) }),
  };
}

// ------------------------------------------------------------------ 받아 적기

const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const letters = (t) => tidy(t).replace(/[^가-힣a-zA-Z0-9]/g, '').toLowerCase();

/** Whisper가 잡음에서 자주 지어내는 말. 영상 자막으로 배워서 영상 끝인사가 많다. */
const PHANTOM = ['다음영상에서만나요', '다음영상에서뵙겠습니다', '다음영상', '다음시간에만나요', '시청해주셔서감사합니다', '시청해주셔서고맙습니다', '구독과좋아요부탁드립니다', '구독좋아요알림설정부탁드립니다', '영상편집및자막', '한글자막', '자막제공', 'mbc뉴스', 'kbs뉴스', '감사합니다', '고맙습니다', '안녕히계세요'];

/** 두 글이 얼마나 겹치는지 0에서 1. 붙어 있는 두 글자씩 견준다. */
function alike(a, b) {
  const two = (t) => new Set(Array.from({ length: Math.max(1, t.length - 1) }, (_, i) => t.slice(i, i + 2)));
  const x = two(letters(a));
  const y = two(letters(b));
  let same = 0;
  for (const g of x) if (y.has(g)) same += 1;
  return same / Math.max(1, Math.min(x.size, y.size));
}

/** 말이 들어 있는 글인지. 빠른 모델은 잡음에서 "그." 같은 한 글자를 낸다. */
const spoken = (t) => letters(t).length >= 2 || ['네', '예'].includes(letters(t));

/** 다시 들은 글과 빠른 글 가운데 무엇을 남길지. 지어낸 말로 보이면 빠른 글을 쓴다. */
function choose(final, draft) {
  const f = letters(final);
  if (!f) return tidy(draft);
  const made = PHANTOM.some((p) => f === p || (p.length > 4 && f.startsWith(p) && f.length < p.length + 6));
  if (made && alike(final, draft) < 0.5) return tidy(draft);
  if (f.length > letters(draft).length * 3 + 12) return tidy(draft); // 같은 말을 끝없이 되풀이했다
  return tidy(final);
}

const LEAD = 8; // 말소리로 알아채기 직전 0.8초도 같이 듣는다. 첫 글자가 잘리지 않게 (0.1초 단위)
const LONG = 14 * RATE; // 쉬지 않고 말해도 이쯤에서 한 번 끊는다. 길수록 확정이 늦고 말이 빠진다
const STEP = 0.6 * RATE; // 말하는 동안 이만큼 늘 때마다 흐린 글자를 새로 적는다
const BEHIND = 40; // 밀린 말이 이만큼(초) 쌓이면 다시 듣기를 건너뛰고 따라잡는다

/** 쉬지 않고 이어진 말을 끊을 자리: 마지막 5초 가운데 제일 조용한 곳(숨 쉬는 자리) */
function breath(chunks) {
  const power = chunks.map((c) => c.reduce((n, v) => n + v * v, 0) / c.length);
  const from = Math.max(1, chunks.length - 50);
  let best = chunks.length - 1;
  let low = Infinity;
  for (let i = from; i < chunks.length - 1; i += 1) {
    const p = power[i - 1] + power[i] * 2 + power[i + 1];
    if (p < low) { low = p; best = i; }
  }
  return best + 1;
}

function join(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * 회의 한 번의 받아 적기. 소리를 0.1초 단위로 넣으면
 * 아직 확정하지 않은 말(partial)과 확정한 문장(line)을 알려 준다. 문장은 말한 순서대로 나온다.
 * @param ears createEngine().create()의 결과 (시험할 때는 가짜)
 * @param on { partial(text), line({ t, text }), trouble(err) }
 */
function createTranscriber(ears, on) {
  const speaking = ears.listen();
  let samples = 0; // 지금까지 들은 길이. 일시정지한 동안은 늘지 않는다
  let lead = []; // 말이 시작되기 직전 소리
  let cur = null; // 말하는 중인 문장 { start, chunks, size, seen, text }
  let sketching = false;
  let shown = '';
  let ended = false;
  const waiting = []; // 말은 끝났고 아직 확정하지 못한 문장 { t, samples, text }
  let work = Promise.resolve();

  function show() {
    const text = [...waiting.map((w) => w.text), cur?.text].filter(Boolean).join(' ');
    if (text === shown) return;
    shown = text;
    on.partial(text);
  }

  /** 말하는 중인 문장을 빠른 모델로 적어 본다. 앞의 것이 안 끝났으면 건너뛴다. */
  function sketch() {
    if (sketching || !cur || cur.size - cur.seen < STEP) return;
    const mine = cur;
    mine.seen = mine.size;
    sketching = true;
    ears.draft(join(mine.chunks)).then((text) => {
      if (!spoken(text)) return;
      mine.text = tidy(text);
      show();
    }).catch(() => { /* 흐린 글자는 못 띄워도 된다. 확정할 때 다시 듣는다 */ }).finally(() => { sketching = false; });
  }

  async function settle(w) {
    let text = '';
    try {
      const draft = await ears.draft(w.samples);
      if (spoken(draft)) {
        text = tidy(draft);
        w.text = text;
        show();
        const late = waiting.reduce((n, x) => n + x.samples.length, 0) / RATE > BEHIND;
        if (ears.final && !late) text = choose(await ears.final(w.samples), draft);
      }
    } catch (err) {
      text = text || w.text; // 다시 듣지 못하면 흐린 글자라도 남긴다
      on.trouble?.(err);
    }
    waiting.shift();
    if (text) on.line({ t: Math.round((w.start / RATE) * 10) / 10, text });
    show();
  }

  /** 말하던 문장을 끝내고 줄 세운다. 줄 선 문장은 하나씩 차례로 확정한다. */
  function close(chunks = cur?.chunks) {
    if (!cur) return;
    const w = { start: cur.start, samples: join(chunks), text: cur.text };
    cur = null;
    waiting.push(w);
    work = work.then(() => settle(w));
  }
  const begin = (chunks) => {
    const size = chunks.reduce((n, c) => n + c.length, 0);
    return { start: samples - size, chunks, size, seen: 0, text: '' };
  };

  return {
    /** Float32Array, 16kHz 한 채널 */
    feed(chunk) {
      if (ended || !chunk?.length) return;
      samples += chunk.length;
      if (speaking(chunk)) {
        if (cur) {
          cur.chunks.push(chunk);
          cur.size += chunk.length;
        } else {
          cur = begin([...lead, chunk]);
          lead = [];
        }
        if (cur.size > LONG) {
          const { chunks } = cur;
          const at = breath(chunks);
          close(chunks.slice(0, at));
          cur = begin(chunks.slice(at));
        }
        sketch();
      } else if (cur) {
        close();
        lead = [];
      } else {
        lead = [...lead, chunk].slice(-LEAD);
      }
      show();
    },
    /**
     * 일시정지: 말하던 문장을 여기서 끊는다. 멈추기 전 말과 다시 시작한 뒤 말이 한 문장으로 붙지 않게 한다.
     * 끊은 문장까지 다 적으면 끝난다.
     */
    cut() {
      if (!ended) {
        close();
        lead = [];
        show();
      }
      return work;
    },
    /** 끝내기: 밀린 문장까지 다 받아 적고 닫는다. */
    async finish() {
      const done = this.cut();
      ended = true;
      await done;
    },
    seconds: () => samples / RATE,
  };
}

module.exports = { createEngine, createTranscriber, choose, spoken, MODELS, PARTS, RETIRED, RATE };
