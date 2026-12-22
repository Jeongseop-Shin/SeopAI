'use strict';
/**
 * 한국어 실시간 음성 인식 엔진.
 *
 * 모델은 처음 한 번 GitHub에서 받아 이 PC에 둔다. 받은 파일은 미리 적어 둔 지문(SHA-256)과
 * 맞는지 확인하고 나서만 쓴다. 중간에 누가 바꿔치기한 모델은 쓰지 않는다.
 * 소리는 이 PC 안에서만 글자로 바뀌고 어디에도 저장하지 않는다.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MODEL = {
  name: 'sherpa-onnx-streaming-zipformer-korean-2024-06-16',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-korean-2024-06-16.tar.bz2',
  sha256: 'e346a5882a409650472be17326237e24df7bf409db6b4a8a52e1a61422bf2500',
  size: 418218652,
  files: {
    encoder: 'encoder-epoch-99-avg-1.int8.onnx',
    decoder: 'decoder-epoch-99-avg-1.int8.onnx',
    joiner: 'joiner-epoch-99-avg-1.int8.onnx',
    tokens: 'tokens.txt',
  },
};
const RATE = 16000;

/** 시험할 때는 작은 가짜 모델 묶음을 쓸 수 있게 주소와 지문을 바꿀 수 있다. */
const source = () => ({
  url: process.env.SEOPAI_MEET_MODEL_URL || MODEL.url,
  sha256: process.env.SEOPAI_MEET_MODEL_SHA || MODEL.sha256,
  size: Number(process.env.SEOPAI_MEET_MODEL_SIZE || MODEL.size),
});

/** @param get 내려받기에 쓸 fetch. 앱에서는 회사 프록시 설정을 따르는 Electron의 net.fetch를 준다. */
function createEngine({ dir, get = fetch }) {
  const where = path.join(dir, MODEL.name);
  const file = (key) => path.join(where, MODEL.files[key]);
  let fetching = null;

  const ready = () => Object.keys(MODEL.files).every((k) => fs.existsSync(file(k)));

  /** 음성 인식 라이브러리. 아직 npm install을 안 했으면 알아들을 말로 알려 준다. */
  function library() {
    try {
      return require('sherpa-onnx-node');
    } catch {
      throw Object.assign(new Error('음성 인식 부품이 아직 설치되지 않았어요. SeopAI를 끄고 터미널에서 npm install을 한 번 한 뒤 다시 켜 주세요.'), { install: true });
    }
  }

  /** 모델을 받는다. progress(받은 바이트, 전체 바이트). 이미 받는 중이면 그걸 기다린다. */
  function download(progress = () => {}) {
    fetching ??= (async () => {
      const { url, sha256, size } = source();
      fs.mkdirSync(dir, { recursive: true });
      const part = path.join(dir, `${MODEL.name}.tar.bz2.part`);
      let res;
      try {
        res = await get(url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
      } catch {
        throw new Error('모델을 받을 수 없어요. 인터넷 연결이나 회사 방화벽에서 github.com이 막혀 있지 않은지 확인해 주세요.');
      }
      if (!res.ok || !res.body) throw new Error(`모델을 받을 수 없어요 (${res.status}).`);
      const total = Number(res.headers.get('content-length')) || size;
      const hash = crypto.createHash('sha256');
      let got = 0;
      let last = 0;
      const body = Readable.fromWeb(res.body);
      body.on('data', (chunk) => {
        hash.update(chunk);
        got += chunk.length;
        if (Date.now() - last > 250) {
          last = Date.now();
          progress(got, total);
        }
      });
      try {
        await pipeline(body, fs.createWriteStream(part));
      } catch {
        fs.rmSync(part, { force: true });
        throw new Error('모델을 받다가 끊겼어요. 다시 눌러 주세요.');
      }
      progress(got, total);
      if (hash.digest('hex') !== sha256) {
        fs.rmSync(part, { force: true });
        throw new Error('받은 모델 파일이 원본과 달라서 쓰지 않았어요. 다시 받아 주세요.');
      }
      // 필요한 네 파일만 꺼낸다. Windows 10 이상에는 tar가 들어 있다.
      // Git을 깔면 다른 tar가 먼저 잡혀서 C: 경로를 잘못 읽으므로 Windows 것을 콕 집어 쓴다.
      fs.mkdirSync(where, { recursive: true });
      const members = Object.values(MODEL.files).map((f) => `${MODEL.name}/${f}`);
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      try {
        await new Promise((ok, no) => execFile(tar, ['-xjf', part, '-C', dir, ...members], { windowsHide: true, timeout: 10 * 60 * 1000 }, (err) => (err ? no(err) : ok())));
      } catch {
        throw new Error('모델 압축을 풀지 못했어요. 디스크 공간이 넉넉한지 확인해 주세요.');
      } finally {
        fs.rmSync(part, { force: true });
      }
      if (!ready()) throw new Error('모델 파일이 빠져 있어요. 다시 받아 주세요.');
    })().finally(() => { fetching = null; });
    return fetching;
  }

  /** 실시간 인식기. 한 번 만들어 두고 회의마다 새 흐름(stream)만 만든다. */
  let recognizer = null;
  function create() {
    if (recognizer) return recognizer;
    if (!ready()) throw Object.assign(new Error('한국어 음성 모델을 먼저 받아 주세요.'), { model: true });
    const so = library();
    recognizer = new so.OnlineRecognizer({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: file('encoder'), decoder: file('decoder'), joiner: file('joiner') },
        tokens: file('tokens'),
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
      enableEndpoint: true,
      // 말이 0.8초 끊기면 한 문장으로 확정한다. 아무 말 없이 2.4초가 지나도 끊는다.
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 0.8,
      rule3MinUtteranceLength: 20,
    });
    return recognizer;
  }

  return {
    ready,
    download,
    downloading: () => Boolean(fetching),
    create,
    installed: () => { try { library(); return true; } catch { return false; } },
    size: () => source().size,
  };
}

/**
 * 회의 한 번의 받아 적기. 소리를 0.1초 단위로 넣으면
 * 말하는 중인 문장(partial)과 확정된 문장(line)을 알려 준다.
 * @param recognizer createEngine().create()의 결과 (시험할 때는 가짜)
 * @param on { partial(text), line({ t, text }) }
 */
function createTranscriber(recognizer, on) {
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
    /** 끝내기: 마지막 문장까지 받아 적고 닫는다. 끝내기 직전 말이 빠지지 않게 한다. */
    finish() {
      if (ended) return;
      stream.acceptWaveform({ sampleRate: RATE, samples: new Float32Array(RATE * 0.8) });
      stream.inputFinished();
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      settle();
      ended = true;
      stream = null;
    },
    seconds: () => samples / RATE,
  };
}

module.exports = { createEngine, createTranscriber, MODEL, RATE };
