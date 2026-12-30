'use strict';
/**
 * 받아 적기 프로세스(worker.js)를 띄우고, 소리를 넘기고, 문장을 받아 온다.
 * 회의 중에 그 프로세스가 죽으면 다시 띄워서 이어 적는다. 그 사이의 소리는 모아 뒀다가 넘긴다.
 */
const path = require('node:path');
const { RATE } = require('./engine');

const RETRY = 3; // 한 회의에서 다시 띄우는 횟수
const HOLD = 600; // 다시 띄우는 동안 모아 두는 소리 (0.1초 단위)
const REST = 60 * 1000; // 회의가 끝나고 닫기까지. 바로 다음 회의를 시작할 수도 있다

/**
 * @param fork (파일) => 프로세스. 앱에서는 Electron의 utilityProcess.fork
 * @param dir 모델 폴더
 */
function createEar({ fork, dir, rest = REST }) {
  let child = null; // { id, proc, ready, on }
  let timer = null;

  function close() {
    clearTimeout(timer);
    const old = child;
    child = null;
    if (!old) return;
    old.on = null;
    old.proc.kill();
  }

  function start(id) {
    const proc = fork(path.join(__dirname, 'worker.js'));
    const me = { id, proc, on: null };
    me.ready = new Promise((ok, no) => {
      proc.on('message', (m) => {
        if (m.type === 'ready') ok();
        else if (m.type === 'failed') no(new Error(m.message));
        else me.on?.(m);
      });
      proc.on('exit', () => {
        if (child === me) child = null;
        no(new Error('음성 인식 부품이 멈췄어요. 다시 시작해 주세요.'));
        me.on?.({ type: 'exit' });
      });
    });
    child = me;
    me.ready.catch(() => { if (child === me) close(); });
    proc.postMessage({ type: 'open', dir, id });
    return me;
  }

  async function open(id) {
    clearTimeout(timer);
    if (child && child.id !== id) close();
    const me = child || start(id);
    await me.ready;
    return me;
  }

  /** 회의 한 번. createTranscriber와 같은 모양이다. */
  function attach(first, on) {
    let me = first;
    let samples = 0;
    let base = 0; // 다시 띄웠을 때 그 전까지의 길이(초)
    let held = null; // 다시 띄우는 동안 모아 둔 소리
    let tries = 0;
    let ended = false;
    let finished = null;
    const post = (type, more) => me.proc.postMessage({ type, ...more });

    function link() {
      me.on = hear;
      post('begin');
    }
    async function revive() {
      on.partial('');
      if (ended) { finished?.(); return; }
      tries += 1;
      if (tries > RETRY) {
        held = null;
        me = null;
        on.trouble(new Error('음성 인식 부품이 자꾸 멈춰서 받아 적기를 멈췄어요. 끝내기를 눌러 여기까지 저장하세요.'));
        return;
      }
      base = samples / RATE;
      held = [];
      try {
        me = await open(first.id);
        link();
        const sound = held;
        held = null;
        sound.forEach((chunk) => post('audio', { chunk }));
        if (ended) post('finish');
      } catch {
        revive();
      }
    }
    function hear(m) {
      if (m.type === 'partial') on.partial(m.text);
      else if (m.type === 'line') on.line({ ...m.line, t: Math.round((base + m.line.t) * 10) / 10 });
      else if (m.type === 'trouble') on.trouble(new Error(m.message));
      else if (m.type === 'finished') finished?.();
      else if (m.type === 'exit') revive();
    }
    link();

    return {
      feed(chunk) {
        if (ended || !me || !chunk?.length) return;
        samples += chunk.length;
        if (!held) post('audio', { chunk });
        else if (held.length < HOLD) held.push(chunk);
      },
      cut() { if (!ended && me && !held) post('cut'); },
      async finish() {
        if (ended) return;
        ended = true;
        if (me) {
          await new Promise((ok) => {
            finished = ok;
            if (!held) post('finish');
          });
          me.on = null;
        }
        clearTimeout(timer);
        timer = setTimeout(close, rest);
        timer.unref?.();
      },
      seconds: () => samples / RATE,
    };
  }

  return {
    /** 모델을 연다. 몇 초 걸린다. 돌려준 함수에 on을 주면 받아 적기가 시작된다. */
    open: async (id) => {
      const me = await open(id);
      return (on) => attach(me, on);
    },
    close,
    running: () => Boolean(child),
  };
}

module.exports = { createEar };
