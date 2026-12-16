'use strict';
/**
 * 내 PC의 Ollama와 대화한다.
 *
 * Ollama 목록에는 외부 서버에서 도는 클라우드 모델도 섞여 나온다.
 * 회사 메시지가 밖으로 나가지 않도록 그런 모델은 여기서 걸러 낸다.
 */
const BASE = process.env.SEOPAI_OLLAMA_URL || 'http://127.0.0.1:11434';

const isCloud = (m) => Boolean(m.remote_host || m.remote_model) || /[:-]cloud$/i.test(m.name || '');
const isEmbedding = (m) => /embed|bge-|minilm/i.test(m.name || '');

async function models() {
  const res = await fetch(`${BASE}/api/tags`, { signal: AbortSignal.timeout(2500) });
  if (!res.ok) throw new Error(`Ollama 응답 ${res.status}`);
  const { models: list = [] } = await res.json();
  return list.filter((m) => !isCloud(m) && !isEmbedding(m)).map((m) => m.name);
}

/** 모델이 JSON 앞뒤에 다른 말을 붙여도 JSON만 꺼낸다. */
function pickJson(text) {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('모델이 JSON을 주지 않았어요.');
  return JSON.parse(text.slice(from, to + 1));
}

async function askJson({ model, system, user, schema, timeout = 90000 }) {
  // 목록에 없는 모델(클라우드 모델 포함)로는 아무것도 보내지 않는다.
  if (!(await models()).includes(model)) throw new Error('설치된 로컬 모델이 아니에요.');
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify({
      model,
      stream: false,
      format: schema,
      options: { temperature: 0 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (!res.ok) throw new Error(`Ollama 응답 ${res.status}`);
  const data = await res.json();
  return pickJson(data.message?.content || '');
}

module.exports = { models, askJson, pickJson };
