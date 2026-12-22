'use strict';
/**
 * 한국어 실시간 음성 인식 엔진. 모델을 두 가지 중에서 고른다.
 *
 * 모델은 처음 한 번 받아 이 PC에 둔다. 받은 파일은 미리 적어 둔 지문(SHA-256)과
 * 맞는지 확인하고 나서만 쓴다. 중간에 누가 바꿔치기한 모델은 쓰지 않는다.
 * 소리는 이 PC 안에서만 글자로 바뀌고 어디에도 저장하지 않는다.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const RATE = 16000;
const HF = 'https://huggingface.co/kangkyu/icefall-asr-ko-streaming-zipformer-174m/resolve/43f2ae25ceec9110d80b58d38419f02d618305b2';

/**
 * 고를 수 있는 모델.
 * archive: 압축 파일 하나를 받아 필요한 파일만 꺼낸다. 없으면 files의 파일을 하나씩 받는다.
 * tail: 끝내기 직전 말까지 받아 적으려고 뒤에 붙이는 조용한 소리(초)
 */
const MODELS = {
  base: {
    id: 'base',
    label: '기본 모델',
    about: 'KsponSpeech 1,000시간으로 학습했어요. 가볍고 글자가 바로 나와요.',
    dir: 'sherpa-onnx-streaming-zipformer-korean-2024-06-16',
    archive: {
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-korean-2024-06-16.tar.bz2',
      sha256: 'e346a5882a409650472be17326237e24df7bf409db6b4a8a52e1a61422bf2500',
      size: 418218652,
    },
    files: {
      encoder: { name: 'encoder-epoch-99-avg-1.int8.onnx' },
      decoder: { name: 'decoder-epoch-99-avg-1.int8.onnx' },
      joiner: { name: 'joiner-epoch-99-avg-1.int8.onnx' },
      tokens: { name: 'tokens.txt' },
    },
    decoding: { decodingMethod: 'greedy_search' },
    tail: 0.8,
  },
  large: {
    id: 'large',
    label: '큰 모델 (174M)',
    about: '회의 음성을 포함해 6,500시간으로 학습했어요. 더 정확할 가능성이 크고, 글자가 0.6초쯤 늦게 나와요.',
    dir: 'icefall-asr-ko-streaming-zipformer-174m',
    // 0.64초씩 끊어 읽는 판(chunk-32). 정확도와 늦음의 중간이다.
    files: {
      encoder: { name: 'encoder-epoch-99-avg-1-chunk-32-left-128.int8.onnx', url: `${HF}/encoder-epoch-99-avg-1-chunk-32-left-128.int8.onnx`, sha256: 'd07cbf5198c8c6d41108cc9c9e057b0a3591846867b6a4d2e283add3bbb84413', size: 156838446 },
      decoder: { name: 'decoder-epoch-99-avg-1-chunk-32-left-128.int8.onnx', url: `${HF}/decoder-epoch-99-avg-1-chunk-32-left-128.int8.onnx`, sha256: 'f5dfa6c8609b29da86c739d4904889475c33b62e28e70c619952a0ee6c31416f', size: 1544210 },
      joiner: { name: 'joiner-epoch-99-avg-1-chunk-32-left-128.int8.onnx', url: `${HF}/joiner-epoch-99-avg-1-chunk-32-left-128.int8.onnx`, sha256: '64efd9aeb71fb2278c713b3d5eb5ec45edf6b2ccd8716d3709044f17723c13fd', size: 1270777 },
      tokens: { name: 'tokens.txt', url: `${HF}/tokens.txt`, sha256: '435dfb9e0a2b6a79124f1a4d8f0f33a951b25384726e2e0d854f081533e6ec9d', size: 20844 },
    },
    decoding: { decodingMethod: 'modified_beam_search', maxActivePaths: 8 },
    tail: 1.3,
  },
};

const download = (spec) => (spec.archive ? spec.archive.size : Object.values(spec.files).reduce((n, f) => n + f.size, 0));

/**
 * @param dir 모델을 둘 폴더
 * @param get 내려받기에 쓸 fetch. 앱에서는 회사 프록시 설정을 따르는 Electron의 net.fetch를 준다.
 * @param models 시험할 때 바꿔 끼운다
 */
function createEngine({ dir, get = fetch, models = MODELS }) {
  const spec = (id) => {
    const m = models[id];
    if (!m) throw new Error('없는 음성 모델이에요.');
    return m;
  };
  const where = (id) => path.join(dir, spec(id).dir);
  const file = (id, key) => path.join(where(id), spec(id).files[key].name);
  const ready = (id) => Object.keys(spec(id).files).every((k) => fs.existsSync(file(id, k)));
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
  function untar(id, archive) {
    const m = spec(id);
    // Windows에 Git을 깔면 다른 tar가 먼저 잡혀서 C: 경로를 잘못 읽으므로 Windows 것을 콕 집어 쓴다.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const members = Object.values(m.files).map((f) => `${m.dir}/${f.name}`);
    return new Promise((ok, no) => execFile(tar, ['-xjf', archive, '-C', dir, ...members], { windowsHide: true, timeout: 10 * 60 * 1000 }, (err) => (err ? no(new Error('모델 압축을 풀지 못했어요. 디스크 공간이 넉넉한지 확인해 주세요.')) : ok())));
  }

  /** 모델을 받는다. progress(받은 바이트, 전체 바이트). 이미 받는 중이면 그걸 기다린다. */
  function fetchModel(id, progress = () => {}) {
    const m = spec(id);
    if (fetching.has(id)) return fetching.get(id);
    const job = (async () => {
      fs.mkdirSync(where(id), { recursive: true });
      const total = download(m);
      let got = 0;
      let last = 0;
      const onBytes = (n) => {
        got += n;
        if (Date.now() - last > 250) { last = Date.now(); progress(got, total); }
      };
      if (m.archive) {
        const part = path.join(dir, `${m.dir}.tar.bz2.part`);
        try {
          await fetchFile(m.archive.url, m.archive.sha256, part, onBytes);
          progress(got, total);
          await untar(id, part);
        } finally {
          fs.rmSync(part, { force: true });
        }
      } else {
        for (const [key, f] of Object.entries(m.files)) {
          if (fs.existsSync(file(id, key))) { onBytes(f.size); continue; } // 지난번에 받다 만 나머지만
          const part = `${file(id, key)}.part`;
          await fetchFile(f.url, f.sha256, part, onBytes);
          fs.renameSync(part, file(id, key));
        }
        progress(got, total);
      }
      if (!ready(id)) throw new Error('모델 파일이 빠져 있어요. 다시 받아 주세요.');
    })().finally(() => fetching.delete(id));
    fetching.set(id, job);
    return job;
  }

  /** 실시간 인식기. 모델마다 한 번 만들어 두고, 회의마다 새 흐름(stream)만 만든다. */
  let loaded = { id: null, recognizer: null };
  function create(id) {
    const m = spec(id);
    if (loaded.id === id) return { recognizer: loaded.recognizer, tail: m.tail };
    if (!ready(id)) throw Object.assign(new Error(`${m.label}을 먼저 받아 주세요.`), { model: true });
    const so = library();
    const recognizer = new so.OnlineRecognizer({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: file(id, 'encoder'), decoder: file(id, 'decoder'), joiner: file(id, 'joiner') },
        tokens: file(id, 'tokens'),
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
      ...m.decoding,
      enableEndpoint: true,
      // 말이 0.8초 끊기면 한 문장으로 확정한다. 아무 말 없이 2.4초가 지나도 끊는다.
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 0.8,
      rule3MinUtteranceLength: 20,
    });
    loaded = { id, recognizer }; // 다른 모델로 바꾸면 앞의 것은 놓는다
    return { recognizer, tail: m.tail };
  }

  return {
    ready,
    download: fetchModel,
    downloading: (id) => fetching.has(id),
    create,
    installed: () => { try { library(); return true; } catch { return false; } },
    /** 화면에 보일 모델 목록 */
    list: () => Object.values(models).map((m) => ({
      id: m.id, label: m.label, about: m.about, size: download(m), ready: ready(m.id), downloading: fetching.has(m.id),
    })),
    label: (id) => models[id]?.label || '',
  };
}

/**
 * 회의 한 번의 받아 적기. 소리를 0.1초 단위로 넣으면
 * 말하는 중인 문장(partial)과 확정된 문장(line)을 알려 준다.
 * @param recognizer createEngine().create()의 recognizer (시험할 때는 가짜)
 * @param on { partial(text), line({ t, text }) }
 * @param tail 끝낼 때 뒤에 붙이는 조용한 소리(초)
 */
function createTranscriber(recognizer, on, { tail = 0.8 } = {}) {
  let stream = recognizer.createStream();
  let samples = 0; // 지금까지 들은 길이. 일시정지한 동안은 늘지 않는다
  let started = 0; // 지금 문장이 시작된 위치
  let partial = '';
  let ended = false;

  const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  function settle() {
    const text = tidy(recognizer.getResult(stream).text);
    if (text) on.line({ t: Math.round((started / RATE) * 10) / 10, text });
    recognizer.reset(stream);
    started = samples;
    if (partial) on.partial('');
    partial = '';
  }

  return {
    /** Float32Array, 16kHz 한 채널 */
    feed(chunk) {
      if (ended || !chunk?.length) return;
      stream.acceptWaveform({ sampleRate: RATE, samples: chunk });
      samples += chunk.length;
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      if (recognizer.isEndpoint(stream)) return settle();
      const text = tidy(recognizer.getResult(stream).text);
      if (!text) started = samples; // 아직 아무 말도 없으면 문장 시작을 뒤로 민다
      if (text !== partial) {
        partial = text;
        on.partial(text);
      }
      return undefined;
    },
    /**
     * 일시정지: 말하던 문장을 여기서 확정한다. 멈추기 전 말과 다시 시작한 뒤 말이 한 문장으로 붙지 않게 한다.
     * 뒤에 붙이는 조용한 소리는 회의 시간에 넣지 않는다.
     */
    cut() {
      if (ended) return;
      stream.acceptWaveform({ sampleRate: RATE, samples: new Float32Array(Math.round(RATE * tail)) });
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      settle();
    },
    /** 끝내기: 마지막 문장까지 받아 적고 닫는다. 끝내기 직전 말이 빠지지 않게 한다. */
    finish() {
      if (ended) return;
      stream.acceptWaveform({ sampleRate: RATE, samples: new Float32Array(Math.round(RATE * tail)) });
      stream.inputFinished();
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      settle();
      ended = true;
      stream = null;
    },
    seconds: () => samples / RATE,
  };
}

module.exports = { createEngine, createTranscriber, MODELS, RATE };
