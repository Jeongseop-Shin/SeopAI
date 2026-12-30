'use strict';
/**
 * Ollama와 대화한다. 내 PC의 Ollama가 기본이고, .env에 적은 사내 LLM 서버에도 물을 수 있다(connect).
 *
 * Ollama 목록에는 외부 서버에서 도는 클라우드 모델도 섞여 나온다.
 * 회사 메시지가 밖으로 나가지 않도록 그런 모델은 여기서 걸러 낸다.
 */
const LOCAL = process.env.SEOPAI_OLLAMA_URL || 'http://127.0.0.1:11434';

const isCloud = (m) => Boolean(m.remote_host || m.remote_model) || /[:-]cloud$/i.test(m.name || '');
const isEmbedding = (m) => /embed|bge-|minilm/i.test(m.name || '');

async function modelsAt(base) {
  const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(2500) });
  if (!res.ok) throw new Error(`Ollama 응답 ${res.status}`);
  const { models: list = [] } = await res.json();
  return list.filter((m) => !isCloud(m) && !isEmbedding(m)).map((m) => m.name);
}

/**
 * 첫 번째 JSON 객체가 다 나왔으면 그 글자들을, 아직이면 null을 준다.
 * 일부 모델은 JSON을 다 쓰고도 엉뚱한 글을 이어 붙이므로, 괄호 짝이 맞는 곳에서 끊는다.
 */
function firstObject(text) {
  const from = text.indexOf('{');
  let depth = 0;
  let quoted = false;
  for (let i = from; from >= 0 && i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  return null;
}

function pickJson(text) {
  const json = firstObject(text);
  if (!json) throw new Error('모델이 JSON을 주지 않았어요.');
  return JSON.parse(json);
}

const COUNTS = 300; // 답이 끝난 뒤 몇 글자를 읽고 썼는지 알려 주기를 기다리는 시간(밀리초)
/**
 * 답을 나오는 대로 읽다가 JSON이 끝나면 멈춘다. 연결을 끊으면 Ollama도 생성을 멈춘다.
 * @returns { out, read, wrote } read와 wrote는 토큰 수. read는 모델이 바로 알려 주지 않으면 null
 */
async function readUntilJson(res, onFirst) {
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  let buffer = '';
  let content = '';
  let wrote = 0;
  let last = null;
  let until = 0; // JSON이 끝났으면 언제까지 더 읽을지
  try {
    while (!last && !(until && Date.now() >= until)) {
      const next = reader.read();
      const got = await (until ? Promise.race([next, new Promise((done) => { setTimeout(done, until - Date.now(), { done: true }); })]) : next);
      if (got.done) break;
      buffer += decoder.decode(got.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const part = JSON.parse(line);
        if (part.error) throw new Error(part.error);
        onFirst();
        if (part.done) last = part;
        else if (!until) wrote += 1; // 한 번에 토큰 하나씩 온다
        if (!until) content += part.message?.content || '';
      }
      if (!until && firstObject(content)) until = Date.now() + COUNTS;
    }
  } finally { reader.cancel().catch(() => {}); }
  return { out: pickJson(content), read: last?.prompt_eval_count ?? null, wrote: last?.eval_count ?? wrote };
}

/** 답하기 전에 길게 생각하는 모델인지. 알 수 없으면 아니라고 본다. */
async function canThink(base, model) {
  try {
    const res = await fetch(`${base}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(2500),
      body: JSON.stringify({ model }),
    });
    const info = await res.json();
    return Boolean(info.capabilities?.includes('thinking') || info.thinking?.values?.some((v) => v !== false));
  } catch {
    return false;
  }
}

/**
 * @param server 여럿이 쓰는 서버인지. 문맥 크기를 요청마다 다르게 달라고 하면 모델을 다시 올리므로 서버가 정한 크기를 쓴다.
 * @param big 뒤로 갈수록 길어지는 일이면 처음부터 넓게 잡는다. 도중에 크기를 바꾸면 모델을 다시 올린다
 * @param onTiming 걸린 시간과 읽고 쓴 토큰 수를 받을 함수. { total, first, read, wrote } 시간은 초 단위
 */
async function askAt(base, server, { model, system, user, schema, big = false, timeout = 90000, onTiming = () => {} }) {
  // 목록에 없는 모델(클라우드 모델 포함)로는 아무것도 보내지 않는다.
  if (!(await modelsAt(base)).includes(model)) throw new Error(server ? '서버에 없는 모델이에요.' : '설치된 로컬 모델이 아니에요.');
  const think = await canThink(base, model);
  const began = Date.now();
  let first = 0;
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify({
      model,
      stream: true,
      format: schema,
      // 짧게 뽑아내는 일이라 생각 과정은 끈다. 켜 두면 몇 배로 느려진다.
      ...(think && { think: false }),
      options: {
        temperature: 0,
        num_predict: 2048, // 답을 끝내지 못하고 계속 쓰는 경우를 막는다
        ...(!server && { num_ctx: big || user.length > 4000 ? 24576 : 8192 }), // 모자라면 긴 메시지의 앞부분이 잘린다
      },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (!res.ok) throw new Error(`Ollama 응답 ${res.status}`);
  const { out, read, wrote } = await readUntilJson(res, () => { first ||= Date.now(); });
  onTiming({ total: (Date.now() - began) / 1000, first: (first - began) / 1000, read, wrote });
  return out;
}

/** Ollama 한 곳과의 연결 */
const connect = (base, { server = false } = {}) => ({
  models: () => modelsAt(base),
  askJson: (job) => askAt(base, server, job),
});

/**
 * 서버 모델에 먼저 묻고, 서버가 답하지 못하면 이 PC 모델에 묻는다.
 * @param far, near { model, ask } 또는 null
 * @returns { ask, by } by()는 마지막에 답한 모델. 둘 다 없으면 null
 */
function serverFirst(far, near) {
  if (!far && !near) return null;
  let last = null;
  const use = async (one, server, job) => {
    const out = await one.ask(job);
    last = { model: one.model, server };
    return out;
  };
  return {
    by: () => last,
    async ask(job) {
      if (!far) return use(near, false, job);
      try {
        return await use(far, true, job);
      } catch (err) {
        if (!near) throw err;
        return use(near, false, job);
      }
    },
  };
}

module.exports = { ...connect(LOCAL), connect, serverFirst, pickJson };
