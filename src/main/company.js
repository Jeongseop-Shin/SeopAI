'use strict';
/**
 * 회사 사람이 모두 똑같이 쓰는 주소. 레포에 올리지 않는 .env에서만 읽고, 설정 화면에는 칸을 두지 않는다.
 *
 * 토큰과 비밀번호는 여기에 두지 않는다. 사람마다 다르고, .env는 누구나 읽을 수 있는 글 파일이다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const paths = require('./paths');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Entra의 ID. 테넌트는 회사 도메인(예: company.com)으로 적어도 된다. */
function cleanId(value, name, domain = false) {
  const text = String(value || '').trim().toLowerCase();
  if (!text || GUID.test(text) || (domain && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(text))) return text;
  throw new Error(`${name}가 이상해요. Entra 앱 등록의 개요 화면에서 그대로 복사해 주세요.`);
}

/** 이 PC나 사설망(사내) 주소인지 */
const isPrivate = (host) => host === 'localhost' || /^(?:127|10)(?:\.\d+){3}$/.test(host)
  || /^192\.168(?:\.\d+){2}$/.test(host) || /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}$/.test(host);

/** 글을 주소로 읽는다. 앞을 안 적었으면 plain으로 본다. 비었으면 null */
function toUrl(value, name, plain) {
  const text = String(value || '').trim();
  if (!text) return null;
  let url = null;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `${plain}://${text}`); } catch { /* 아래에서 알린다 */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error(`${name} 주소를 다시 확인하세요.`);
  return url;
}

function cleanDaouUrl(value) {
  const url = toUrl(value, '다우오피스', 'https');
  if (url && url.protocol !== 'https:') throw new Error('다우오피스 주소는 https로 시작해야 해요.');
  return url ? url.origin : '';
}

/** 사내 AI 생성 서버 주소. 회사 안에서만 쓰는 서버라 http도 받고, 안 적으면 http로 본다. */
const cleanGenUrl = (value) => toUrl(value, 'AI 생성 서버', 'http')?.origin || '';

/** 사내 LLM 서버 주소. 메시지와 회의 내용이 회사 밖으로 나가지 않게 사설망 주소만 받는다. */
function cleanLlmUrl(value) {
  const url = toUrl(value, 'LLM 서버', 'http');
  if (url && !isPrivate(url.hostname)) throw new Error('LLM 서버는 사내 IP 주소만 쓸 수 있어요. 메시지와 회의 내용이 회사 밖으로 나가지 않게 막아 뒀어요.');
  return url ? url.origin : '';
}

/** 토큰을 보내는 사내 도구의 주소. 토큰이 그대로 실려 가므로 https만 받고, http는 사내 IP 주소일 때만 받는다. */
function cleanToolUrl(value, name) {
  const url = toUrl(value, name, 'https');
  if (!url) return '';
  if (url.protocol === 'http:' && !isPrivate(url.hostname)) throw new Error(`${name} 주소는 https로 시작해야 해요. 토큰이 새지 않게 막아 뒀어요.`);
  return url.origin + url.pathname.replace(/\/+$/, ''); // 화면 주소를 복사하면 뒤에 붙는 #!/home은 버린다
}

/** 설정 이름 -> 화면에 쓰는 이름, .env에 적는 이름, 쓸 수 있는 값인지 보고 다듬는 함수 */
const ADDRESSES = {
  daouUrl: { name: '다우오피스 주소', env: 'SEOPAI_DAOU_URL', clean: cleanDaouUrl },
  llmUrl: { name: 'LLM 서버 주소', env: 'SEOPAI_LLM_URL', clean: cleanLlmUrl },
  genUrl: { name: 'AI 생성 서버 주소', env: 'SEOPAI_GEN_URL', clean: cleanGenUrl },
  gitUrl: { name: '깃 서버 주소', env: 'SEOPAI_GIT_URL', clean: (v) => cleanToolUrl(v, '깃 서버').replace(/^(https?:\/\/[^/]+).*$/, '$1') }, // 저장소 링크를 붙여넣어도 서버 주소만 남긴다
  portainerUrl: { name: '포테이너 주소', env: 'SEOPAI_PORTAINER_URL', clean: (v) => cleanToolUrl(v, '포테이너') },
  msTenant: { name: '디렉터리(테넌트) ID', env: 'SEOPAI_MS_TENANT', clean: (v) => cleanId(v, '디렉터리(테넌트) ID', true) },
  msClient: { name: '애플리케이션(클라이언트) ID', env: 'SEOPAI_MS_CLIENT', clean: (v) => cleanId(v, '애플리케이션(클라이언트) ID') },
};

/** .env의 글에서 회사 주소만 꺼낸다. 못 쓰는 값은 빼고 이유를 남긴다. */
function pick(vars) {
  const values = {};
  const problems = [];
  for (const [key, { env, clean }] of Object.entries(ADDRESSES)) {
    try {
      const value = clean(vars[env]);
      if (value) values[key] = value;
    } catch (err) { problems.push(`.env의 ${env}: ${err.message}`); }
  }
  return { values, problems };
}

const ENV_FILE = path.join(__dirname, '../../.env');
const packaged = () => Boolean(process.versions.electron && require('electron').app?.isPackaged);
/**
 * 어디서 읽는지: 레포에서 켰으면 레포의 .env, exe나 Mac 앱은 빌드할 때 같이 넣은 값(build.json).
 * 시험하느라 데이터 폴더를 따로 정했으면(SEOPAI_HOME) 그 폴더의 .env만 본다. 시험이 회사 서버에 닿지 않게 하기 위해서다.
 */
function vars() {
  if (!process.env.SEOPAI_HOME && packaged()) {
    try { return require('./build.json').company || {}; } catch { return {}; }
  }
  try {
    return parseEnv(fs.readFileSync(process.env.SEOPAI_HOME ? path.join(paths.home(), '.env') : ENV_FILE, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return {}; }
}

let known = null;
function read() {
  const found = vars();
  return { ...pick(found), given: Object.keys(found).length > 0 };
}
/** @returns { values: { daouUrl... }, problems: [못 쓰는 값과 이유], given: .env가 있는지 } */
const company = () => (known ??= read());

/** 주소가 없어서 못 할 때 어디에 넣으면 되는지 알려 주는 말 */
function missing(key) {
  const { name, env } = ADDRESSES[key];
  if (packaged()) return `이 앱에는 ${name}가 들어 있지 않아요. 앱을 나눠 준 사람에게 알려 주세요.`;
  return company().problems.find((p) => p.startsWith(`.env의 ${env}:`))
    || `${name}가 없어요. SeopAI 폴더의 .env에 ${env} 값을 적고 SeopAI를 껐다 켜 주세요.`;
}

module.exports = { company, missing, pick, ADDRESSES, ENV_FILE };
