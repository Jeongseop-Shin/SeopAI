'use strict';
/* 마이크 소리를 0.1초(1600개)씩 묶어서 화면으로 넘긴다. 오디오 전용 스레드에서 돈다. */
const SIZE = 1600;

class MicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(SIZE);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i += 1) {
        this.buf[this.n] = ch[i];
        this.n += 1;
        if (this.n === SIZE) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(SIZE);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('mic-tap', MicTap);
