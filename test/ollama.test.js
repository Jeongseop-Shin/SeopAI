'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const sent = [];
let answer = '';
let endless = false;
let stopped = null;
/** Ollama처럼 몇 글자씩 나눠 보낸다. endless면 답이 끝나도 계속 쓴다. */
function stream(res) {
  const line = (content) => `${JSON.stringify({ message: { content } })}\n`;
  for (let i = 0; i < answer.length; i += 3) res.write(line(answer.slice(i, i + 3)));
  if (!endless) { res.end(`${JSON.stringify({ done: true, message: { content: '' } })}\n`); return; }
  const timer = setInterval(() => res.write(line('군더더기 ')), 5);
  stopped = new Promise((done) => { res.on('close', () => { clearInterval(timer); done(); }); });
}
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; }).on('end', () => {
    const json = body ? JSON.parse(body) : {};
    const reply = {
      '/api/tags': { models: [{ name: 'qwen3.5:9b' }, { name: 'qwen2.5:7b' }, { name: 'big:cloud' }, { name: 'far', remote_host: 'https://example.com' }] },
      '/api/show': { capabilities: json.model === 'qwen3.5:9b' ? ['completion', 'thinking'] : ['completion'] },
    }[req.url];
    if (req.url === '/api/chat') {
      sent.push(json);
      stream(res);
      return;
    }
    res.end(JSON.stringify(reply));
  });
});

let ollama;
test.before(async () => {
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  process.env.SEOPAI_OLLAMA_URL = `http://127.0.0.1:${server.address().port}`;
  ollama = require('../src/main/ollama');
});
test.after(() => { server.close(); server.closeAllConnections(); });

const job = (model) => ({ model, system: 's', user: 'u', schema: {} });

test('생각하는 모델에만 생각을 끄라고 보낸다', async () => {
  answer = '{"a":1}';
  await ollama.askJson(job('qwen3.5:9b'));
  assert.equal(sent.at(-1).think, false);
  await ollama.askJson(job('qwen2.5:7b'));
  assert.equal('think' in sent.at(-1), false);
});

test('JSON이 끝나면 기다리지 않고 생성을 멈춘다', { timeout: 3000 }, async () => {
  answer = '{"items":[{"task":"한글 } 할 일","due_text":""}]}';
  endless = true;
  let timing = null;
  const out = await ollama.askJson({ ...job('qwen3.5:9b'), onTiming: (t) => { timing = t; } });
  assert.equal(out.items[0].task, '한글 } 할 일');
  assert.ok(timing.total >= timing.first && timing.first >= 0);
  await stopped; // 서버 쪽 연결도 닫혀야 GPU가 쉰다
  endless = false;
});

test('클라우드 모델은 목록에 없고 보내지도 않는다', async () => {
  assert.deepEqual(await ollama.models(), ['qwen3.5:9b', 'qwen2.5:7b']);
  const before = sent.length;
  await assert.rejects(ollama.askJson(job('big:cloud')));
  await assert.rejects(ollama.askJson(job('far')));
  assert.equal(sent.length, before);
});

test('JSON 뒤에 다른 글이 이어져도 첫 객체만 읽는다', () => {
  const want = { items: [{ task: '중괄호 } 와 "따옴표"' }] };
  const json = JSON.stringify(want);
  for (const text of [json, `\`\`\`json\n${json}\n\`\`\``, `${json}\n\n참고: {다른 글} }`, `${json}${json}`]) {
    assert.deepEqual(ollama.pickJson(text), want);
  }
  assert.throws(() => ollama.pickJson('죄송하지만'));
  assert.throws(() => ollama.pickJson('{"items": ['));
});
