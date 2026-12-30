'use strict';
/**
 * 회사 Microsoft 계정으로 로그인한다.
 *
 * 로그인은 PC의 기본 브라우저에서 한다. 앱은 비밀번호를 보지 않는다.
 * 브라우저가 로그인을 마치면 이 PC 안(localhost)으로 돌아오고, 그때 받은 출입증(토큰)만
 * 이 PC 계정에 묶인 암호(Windows는 DPAPI, Mac은 키체인)로 잠가 파일 하나에 둔다.
 * 앱 등록에 비밀 키(클라이언트 암호)는 쓰지 않는다. 데스크톱 앱용 등록과 PKCE로 충분하다.
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const AUTH = () => process.env.SEOPAI_MS_LOGIN_URL || 'https://login.microsoftonline.com';
/** 보내는 권한(ChatMessage.Send, Mail.Send)은 도장을 찍은 뒤에만 쓴다. */
const SCOPES = ['offline_access', 'User.Read', 'Chat.Read', 'Mail.Read', 'ChatMessage.Send', 'Mail.Send'];
const WAIT = 5 * 60 * 1000;
const EARLY = 5 * 60 * 1000; // 출입증이 끝나기 5분 전에 새로 받는다

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const needLogin = (message = 'Microsoft에 다시 로그인해 주세요. 설정 > Microsoft 365에서 할 수 있어요.') => Object.assign(new Error(message), { login: true });

/** Microsoft가 준 오류 설명을 사람이 알아들을 말로 바꾼다. */
function explain(error, description = '') {
  const code = String(description).match(/AADSTS\d+/)?.[0] || '';
  const known = {
    AADSTS65004: '동의 화면에서 취소해서 로그인을 멈췄어요.',
    AADSTS65001: '권한 동의가 아직 안 됐어요. 다시 로그인하면 동의 화면이 나와요.',
    AADSTS90094: '회사 설정상 관리자 승인이 필요하다고 나와요. 혼자서는 동의할 수 없어요.',
    AADSTS90008: '회사 설정상 관리자 승인이 필요하다고 나와요. 혼자서는 동의할 수 없어요.',
    AADSTS700016: '앱을 찾지 못했어요. 애플리케이션(클라이언트) ID를 확인해 주세요.',
    AADSTS90002: '회사를 찾지 못했어요. 디렉터리(테넌트) ID를 확인해 주세요.',
    AADSTS50011: '돌아올 주소가 맞지 않아요. 앱 등록의 리디렉션 URI가 http://localhost (모바일 및 데스크톱)인지 확인해 주세요.',
    AADSTS7000218: '앱 등록이 데스크톱 앱용이 아니에요. 리디렉션 URI를 "퍼블릭 클라이언트/네이티브"로 등록해 주세요.',
    AADSTS700082: '로그인이 오래돼서 만료됐어요. 다시 로그인해 주세요.',
    AADSTS50173: '비밀번호가 바뀌어서 로그인이 풀렸어요. 다시 로그인해 주세요.',
  };
  if (known[code]) return known[code];
  if (error === 'access_denied') return '동의하지 않아서 로그인을 멈췄어요.';
  const first = String(description).split(/\r?\n/)[0].replace(/^AADSTS\d+:\s*/, '').slice(0, 160);
  return `Microsoft 로그인에 실패했어요. ${first || error || ''}`.trim();
}

/** 브라우저 탭에 보여 줄 짧은 안내 */
function page(res, status, text) {
  const safe = text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><title>SeopAI</title>
<body style="font:18px/1.6 'Malgun Gothic','Apple SD Gothic Neo',sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1c2046">
<p style="max-width:520px;text-align:center">${safe}</p></body>`);
}

/**
 * 브라우저가 돌아올 곳을 이 PC 안에 연다. 127.0.0.1과 ::1 둘 다 듣는다.
 * 브라우저마다 localhost를 어느 쪽으로 찾아가는지가 달라서다.
 */
async function listen(state) {
  let done;
  let fail;
  const code = new Promise((ok, no) => { done = ok; fail = no; });
  code.catch(() => {});
  const handle = (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const q = url.searchParams;
    if (url.pathname !== '/' || (!q.has('code') && !q.has('error'))) {
      res.writeHead(404);
      return res.end();
    }
    // 다른 곳에서 보낸 요청은 무시한다. 기다리던 로그인은 그대로 둔다.
    if (q.get('state') !== state) return page(res, 400, '이 로그인은 SeopAI가 시작한 것이 아니에요. SeopAI에서 다시 로그인해 주세요.');
    if (q.get('error')) {
      const message = explain(q.get('error'), q.get('error_description'));
      page(res, 200, `${message} 이 탭은 닫아도 돼요.`);
      return fail(new Error(message));
    }
    page(res, 200, '로그인됐어요. 이 탭을 닫고 SeopAI로 돌아가세요.');
    return done(q.get('code'));
  };
  const v4 = http.createServer(handle);
  await new Promise((ok, no) => v4.once('error', no).listen(0, '127.0.0.1', ok));
  const { port } = v4.address();
  const v6 = http.createServer(handle);
  v6.on('error', () => {}); // IPv6가 없는 PC도 있다
  v6.listen(port, '::1');
  const close = () => {
    for (const s of [v4, v6]) {
      s.closeAllConnections?.();
      s.close(() => {});
    }
  };
  return { port, code, close, fail };
}

/**
 * @param file 잠근 출입증을 둘 파일
 * @param lock { can(), encrypt(text), decrypt(buffer) }. Electron에서는 safeStorage
 * @param open 주소를 기본 브라우저로 여는 함수
 */
function createLogin({ file, lock, open, now = Date.now }) {
  let kept = null;
  let loaded = false;
  let refreshing = null;
  let waiting = null;

  async function load(cfg) {
    if (!loaded) {
      loaded = true;
      try { kept = JSON.parse(await lock.decrypt(fs.readFileSync(file))); } catch { kept = null; }
    }
    return kept && kept.tenant === cfg.tenant && kept.client === cfg.client ? kept : null;
  }
  async function save(next) {
    kept = next;
    loaded = true;
    if (!next) {
      fs.rmSync(file, { force: true });
      return;
    }
    if (!(await lock.can())) return; // 잠글 수 없으면 이번 실행 동안만 기억한다
    const data = await lock.encrypt(JSON.stringify(next));
    if (kept !== next) return; // 잠그는 사이에 더 새로운 것이 들어왔다
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  async function post(cfg, form) {
    let res;
    try {
      res = await fetch(`${AUTH()}/${encodeURIComponent(cfg.tenant)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: cfg.client, scope: SCOPES.join(' '), ...form }),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new Error('Microsoft에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
    }
    const out = await res.json().catch(() => ({}));
    if (res.ok && out.access_token) return out;
    const message = explain(out.error, out.error_description);
    // 출입증이 만료되거나 취소된 경우는 다시 로그인하면 풀린다.
    throw ['invalid_grant', 'interaction_required', 'consent_required', 'login_required'].includes(out.error) ? needLogin(message) : new Error(message);
  }

  const keep = (cfg, out, account) => save({
    tenant: cfg.tenant,
    client: cfg.client,
    access: out.access_token,
    refresh: out.refresh_token || kept?.refresh || '',
    expires: now() + (Number(out.expires_in) || 3600) * 1000,
    account,
  });

  /** 브라우저를 열어 로그인하고 출입증을 받는다. 끝나거나 실패할 때까지 기다린다. */
  async function signIn(cfg) {
    if (waiting) throw new Error('이미 브라우저에서 로그인을 기다리고 있어요.');
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const back = await listen(state);
    waiting = back;
    const timer = setTimeout(() => back.fail(new Error('5분 동안 로그인이 끝나지 않아서 멈췄어요. 다시 해 주세요.')), WAIT);
    try {
      const redirect = `http://localhost:${back.port}`;
      const url = new URL(`${AUTH()}/${encodeURIComponent(cfg.tenant)}/oauth2/v2.0/authorize`);
      url.search = new URLSearchParams({
        client_id: cfg.client,
        response_type: 'code',
        response_mode: 'query',
        redirect_uri: redirect,
        scope: SCOPES.join(' '),
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString();
      await open(url.toString());
      const code = await back.code;
      const out = await post(cfg, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
      await keep(cfg, out, null);
      return kept;
    } finally {
      clearTimeout(timer);
      back.close();
      waiting = null;
    }
  }

  /** 기다리던 로그인을 그만둔다. */
  function cancel() {
    waiting?.fail(Object.assign(new Error('로그인을 그만뒀어요.'), { cancelled: true }));
  }

  /** 쓸 수 있는 출입증. 곧 끝나면 새로 받아 온다. fresh면 무조건 새로 받는다. */
  async function token(cfg, { fresh = false } = {}) {
    const k = await load(cfg);
    if (!k) throw needLogin('Microsoft에 로그인해 주세요. 설정 > Microsoft 365에서 할 수 있어요.');
    if (!fresh && k.expires - now() > EARLY) return k.access;
    if (!k.refresh) {
      await save(null);
      throw needLogin();
    }
    refreshing ??= (async () => {
      try {
        const out = await post(cfg, { grant_type: 'refresh_token', refresh_token: k.refresh });
        await keep(cfg, out, k.account);
        return kept.access;
      } catch (err) {
        if (err.login) await save(null);
        throw err;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  return {
    signIn,
    cancel,
    token,
    waiting: () => Boolean(waiting),
    /** 로그인한 사람. 로그인 전이면 null */
    account: async (cfg) => (await load(cfg))?.account || null,
    signedIn: async (cfg) => Boolean(await load(cfg)),
    remember: async (cfg, account) => {
      const k = await load(cfg);
      if (k) await save({ ...k, account });
    },
    logout: () => save(null),
  };
}

module.exports = { createLogin, explain, SCOPES };
