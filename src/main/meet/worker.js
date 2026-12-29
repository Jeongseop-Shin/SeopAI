'use strict';
/**
 * 받아 적기를 맡는 별도 프로세스. ear.js가 띄우고 닫는다.
 * 음성 모델은 메모리를 2GB 넘게 쓰는데 놓아도 잘 돌려주지 않아서, 회의가 끝나면 프로세스를 통째로 닫는다.
 * 음성 부품이 죽어도 SeopAI는 꺼지지 않는다.
 */
const { createEngine, createTranscriber } = require('./engine');

/** @param port { on('message', ({ data }) => void), postMessage(m) } */
function serve(port, make = createEngine) {
  let ears = null;
  let tx = null;
  const post = (type, more = {}) => port.postMessage({ type, ...more });
  const jobs = {
    async open({ dir, id }) {
      try {
        ears = await make({ dir }).create(id);
        post('ready');
      } catch (err) {
        post('failed', { message: err.message });
      }
    },
    begin() {
      tx = createTranscriber(ears, {
        partial: (text) => post('partial', { text }),
        line: (line) => post('line', { line }),
        trouble: (err) => post('trouble', { message: err.message }),
      });
    },
    audio({ chunk }) { tx?.feed(chunk); },
    cut() { tx?.cut(); },
    async finish() {
      const mine = tx;
      tx = null;
      await mine?.finish();
      post('finished');
    },
  };
  port.on('message', async ({ data }) => {
    try {
      await jobs[data.type]?.(data);
    } catch (err) {
      post('trouble', { message: err.message });
    }
  });
}

if (process.parentPort) serve(process.parentPort);

module.exports = { serve };
