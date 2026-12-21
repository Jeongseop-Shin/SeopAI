'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const { createLogin, explain } = require('../src/main/ms/login');
const { createGraph, toHtml, chatPath } = require('../src/main/ms/graph');
const { plain, chatSource, mailSource, cutQuote } = require('../src/main/ms/read');

const cfg = { tenant: 'contoso.com', client: '11111111-2222-3333-4444-555555555555' };
// 테스트에서는 잠그는 척만 한다
const lock = { can: async () => true, encrypt: async (t) => Buffer.from(`locked:${t}`), decrypt: async (b) => String(b).replace(/^locked:/, '') };

/** 가짜 Microsoft 로그인 서버. PKCE가 맞는지 확인하고 출입증을 준다. */
async function fakeAuth() {
  const st = { codes: new Map(), refreshes: 0, deny: false, n: 0 };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (!req.url.endsWith('/oauth2/v2.0/token')) return send(404, {});
      const f = new URLSearchParams(body);
      if (f.get('client_id') !== cfg.client) return send(400, { error: 'unauthorized_client', error_description: 'AADSTS700016: Application not found' });
      if (f.get('grant_type') === 'authorization_code') {
        const want = st.codes.get(f.get('code'));
        const got = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
        if (!want || want.challenge !== got || want.redirect !== f.get('redirect_uri')) return send(400, { error: 'invalid_grant', error_description: 'AADSTS70008: bad code' });
        st.n += 1;
        return send(200, { access_token: `a${st.n}`, refresh_token: `r${st.n}`, expires_in: 3600 });
      }
      if (f.get('grant_type') === 'refresh_token') {
        st.refreshes += 1;
        if (st.deny || !String(f.get('refresh_token')).startsWith('r')) return send(400, { error: 'invalid_grant', error_description: 'AADSTS700082: expired' });
        st.n += 1;
        return send(200, { access_token: `a${st.n}`, refresh_token: `r${st.n}`, expires_in: 3600 });
      }
      return send(400, {});
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  srv.unref(); // 테스트가 실패해도 남아서 끝나지 않는 일이 없게
  process.env.SEOPAI_MS_LOGIN_URL = `http://127.0.0.1:${srv.address().port}`;
  return { st, close: () => srv.close() };
}

/** 브라우저 흉내: 로그인 주소를 받으면 돌아올 곳으로 code를 들고 찾아간다. */
const browser = (st, how = 'ok') => async (url) => {
  const u = new URL(url);
  const p = u.searchParams;
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.match(p.get('scope'), /Chat\.Read/);
  assert.match(p.get('scope'), /Mail\.Send/);
  const back = new URL(p.get('redirect_uri'));
  assert.equal(back.hostname, 'localhost');
  const code = `c${Math.random()}`;
  st.codes.set(code, { challenge: p.get('code_challenge'), redirect: p.get('redirect_uri') });
  setTimeout(async () => {
    const go = (q) => fetch(`http://127.0.0.1:${back.port}/?${new URLSearchParams(q)}`).then((r) => r.text());
    if (how === 'wrong-state') {
      await go({ code, state: 'nope' });
      await go({ code, state: p.get('state') });
    } else if (how === 'denied') await go({ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent', state: p.get('state') });
    else if (how === 'admin') await go({ error: 'access_denied', error_description: 'AADSTS90094: Admin consent required', state: p.get('state') });
    else if (how !== 'never') st.page = await go({ code, state: p.get('state') });
  }, 20);
};

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'seopai-ms-')), 'ms-login.bin');

test('로그인하면 출입증을 잠가서 저장하고, 다시 켜도 쓴다', async () => {
  const auth = await fakeAuth();
  const file = tmp();
  const a = createLogin({ file, lock, open: browser(auth.st) });
  const kept = await a.signIn(cfg);
  assert.equal(kept.access, 'a1');
  assert.match(auth.st.page, /로그인됐어요/);
  assert.match(String(fs.readFileSync(file)), /^locked:/);
  await a.remember(cfg, { id: 'me', name: '홍길동', mail: 'me@contoso.com' });

  const b = createLogin({ file, lock, open: () => assert.fail('브라우저를 다시 열면 안 된다') });
  assert.equal(await b.token(cfg), 'a1');
  assert.equal((await b.account(cfg)).name, '홍길동');
  // 다른 앱 등록으로 바꾸면 예전 로그인은 쓰지 않는다
  assert.equal(await b.account({ ...cfg, client: '99999999-2222-3333-4444-555555555555' }), null);
  auth.close();
});

test('곧 끝나는 출입증은 새로 받고, 한꺼번에 불러도 한 번만 받는다', async () => {
  const auth = await fakeAuth();
  let clock = 1e12;
  const a = createLogin({ file: tmp(), lock, open: browser(auth.st), now: () => clock });
  await a.signIn(cfg);
  clock += 56 * 60 * 1000; // 남은 시간이 5분보다 적다
  const [x, y] = await Promise.all([a.token(cfg), a.token(cfg)]);
  assert.equal(x, 'a2');
  assert.equal(y, 'a2');
  assert.equal(auth.st.refreshes, 1);
  assert.equal(await a.token(cfg, { fresh: true }), 'a3');
  auth.close();
});

test('출입증이 취소되면 지우고 다시 로그인하라고 한다', async () => {
  const auth = await fakeAuth();
  const file = tmp();
  const a = createLogin({ file, lock, open: browser(auth.st) });
  await a.signIn(cfg);
  auth.st.deny = true;
  await assert.rejects(a.token(cfg, { fresh: true }), (err) => err.login && /만료/.test(err.message));
  assert.equal(fs.existsSync(file), false);
  await assert.rejects(a.token(cfg), (err) => err.login);
  auth.close();
});

test('브라우저에서 거절하거나 관리자 승인이 필요하면 이유를 알려 준다', async () => {
  const auth = await fakeAuth();
  await assert.rejects(createLogin({ file: tmp(), lock, open: browser(auth.st, 'denied') }).signIn(cfg), /취소해서/);
  await assert.rejects(createLogin({ file: tmp(), lock, open: browser(auth.st, 'admin') }).signIn(cfg), /관리자 승인/);
  auth.close();
});

test('SeopAI가 시작하지 않은 응답은 무시하고 진짜를 기다린다', async () => {
  const auth = await fakeAuth();
  const kept = await createLogin({ file: tmp(), lock, open: browser(auth.st, 'wrong-state') }).signIn(cfg);
  assert.equal(kept.access, 'a1');
  auth.close();
});

test('기다리던 로그인을 그만둘 수 있고, 그동안 두 번 시작하지 않는다', async () => {
  const auth = await fakeAuth();
  const a = createLogin({ file: tmp(), lock, open: browser(auth.st, 'never') });
  const going = a.signIn(cfg);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(a.waiting(), true);
  await assert.rejects(a.signIn(cfg), /이미/);
  a.cancel();
  await assert.rejects(going, (err) => err.cancelled);
  assert.equal(a.waiting(), false);
  auth.close();
});

test('Microsoft 오류 설명을 우리말로', () => {
  assert.match(explain('invalid_client', 'AADSTS7000218: The request body must contain client_assertion'), /데스크톱 앱용/);
  assert.match(explain('invalid_request', 'AADSTS50011: The redirect URI'), /http:\/\/localhost/);
  assert.match(explain('x', 'AADSTS12345: Something odd\r\nTrace ID: 1'), /Something odd$/);
});

// -------------------------------------------------------------- Graph

async function fakeGraph(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      seen.push({ method: req.method, url: decodeURIComponent(req.url), auth: req.headers.authorization, prefer: req.headers.prefer, body });
      const [status, data, headers] = handler(req, body, seen.length);
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(data));
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  srv.unref();
  process.env.SEOPAI_GRAPH_URL = `http://127.0.0.1:${srv.address().port}/v1.0`;
  return { seen, close: () => srv.close() };
}

test('1:1 채팅만 고르고 다음 쪽까지 따라간다', async () => {
  const base = () => process.env.SEOPAI_GRAPH_URL;
  const g = await fakeGraph((req) => {
    if (req.url.includes('skip=1')) return [200, { value: [{ id: '19:b@unq.gbl.spaces', chatType: 'oneOnOne', members: [{ userId: 'me' }, { userId: 'u2', displayName: '박두리', email: 'Du@x.com' }] }] }];
    return [200, {
      value: [
        { id: '19:a@unq.gbl.spaces', chatType: 'oneOnOne', members: [{ userId: 'me', displayName: '나' }, { userId: 'u1', displayName: '김하나', email: 'hana@x.com' }] },
        { id: '19:g@thread.v2', chatType: 'group', members: [] },
        { id: '19:m@thread.v2', chatType: 'meeting', members: [] },
      ],
      '@odata.nextLink': `${base()}/me/chats?$expand=members&$top=50&skip=1`,
    }];
  });
  const api = createGraph(async () => 'tok');
  const people = await api.people('me');
  assert.deepEqual(people.map((p) => [p.name, p.email]), [['김하나', 'hana@x.com'], ['박두리', 'du@x.com']]);
  assert.equal(g.seen[0].auth, 'Bearer tok');
  g.close();
});

test('401이면 출입증을 새로 받아 한 번 더, 두 번째도 401이면 다시 로그인', async () => {
  const g = await fakeGraph((req) => (req.headers.authorization === 'Bearer new' ? [200, { id: 'me', displayName: '나', mail: 'Me@X.com' }] : [401, {}]));
  const asked = [];
  const api = createGraph(async ({ fresh }) => { asked.push(fresh); return fresh ? 'new' : 'old'; });
  assert.deepEqual(await api.me(), { id: 'me', name: '나', mail: 'me@x.com' });
  assert.deepEqual(asked, [false, true]);
  g.close();

  const g2 = await fakeGraph(() => [401, {}]);
  await assert.rejects(createGraph(async () => 't').me(), (err) => err.login);
  g2.close();
});

test('메시지와 메일은 정해진 조건으로 부르고, 보내기는 글자를 HTML로 안전하게', async () => {
  const g = await fakeGraph((req) => (req.method === 'POST' ? [201, { id: 'm1' }] : [200, { value: [] }]));
  const api = createGraph(async () => 't');
  await api.messages('19:a@unq.gbl.spaces', '2026-12-20T00:00:00.000Z');
  await api.mails('2026-12-20T00:00:00.000Z');
  await api.send('19:a@unq.gbl.spaces', '내일 <3시>\n괜찮아요 & "네"');
  assert.match(g.seen[0].url, /\/chats\/19:a@unq\.gbl\.spaces\/messages\?\$top=50&\$orderby=lastModifiedDateTime desc&\$filter=lastModifiedDateTime gt 2026-12-20T00:00:00\.000Z/);
  assert.match(g.seen[1].url, /\/me\/mailFolders\/inbox\/messages\?\$filter=receivedDateTime ge 2026-12-20T00:00:00\.000Z&\$orderby=receivedDateTime desc/);
  assert.match(g.seen[1].url, /uniqueBody/);
  assert.equal(g.seen[1].prefer, 'outlook.body-content-type="text"');
  assert.deepEqual(JSON.parse(g.seen[2].body), { body: { contentType: 'html', content: '내일 &lt;3시&gt;<br>괜찮아요 &amp; &quot;네&quot;' } });
  assert.throws(() => chatPath('../../me/sendMail'), /이상/);
  await assert.rejects(api.send('19:a/../x', 'hi'), /이상/);
  g.close();
});

test('메일 답장과 새 메일', async () => {
  const g = await fakeGraph(() => [202, {}]);
  const api = createGraph(async () => 't');
  await api.replyMail('AAMkAG=_-x123', '네, 확인했습니다.\n감사합니다.');
  await api.sendMail({ to: 'du@x.com', subject: '견적', text: '<첨부> 확인 부탁드려요' });
  assert.equal(g.seen[0].method, 'POST');
  assert.match(g.seen[0].url, /\/me\/messages\/AAMkAG=_-x123\/reply$/);
  assert.deepEqual(JSON.parse(g.seen[0].body), { comment: '네, 확인했습니다.<br>감사합니다.' });
  assert.deepEqual(JSON.parse(g.seen[1].body), {
    message: { subject: '견적', body: { contentType: 'HTML', content: '&lt;첨부&gt; 확인 부탁드려요' }, toRecipients: [{ emailAddress: { address: 'du@x.com' } }] },
    saveToSentItems: true,
  });
  await assert.rejects(api.sendMail({ to: '박두리', subject: 's', text: 't' }), /주소/);
  await assert.rejects(api.replyMail('../../sendMail', 't'), /이상/);
  g.close();
});

test('보내다 연결이 끊기면 갔는지 모른다고 표시한다', async () => {
  process.env.SEOPAI_GRAPH_URL = 'http://127.0.0.1:1/v1.0';
  const api = createGraph(async () => 't');
  await assert.rejects(api.send('19:a@unq.gbl.spaces', 'hi'), (err) => err.unsure === true);
  await assert.rejects(api.me(), (err) => err.unsure === false);
});

test('바쁘다고 하면 잠깐 기다렸다 다시', async () => {
  const g = await fakeGraph((req, body, n) => (n === 1 ? [429, {}, { 'retry-after': '1' }] : [200, { id: 'me' }]));
  const t0 = Date.now();
  await createGraph(async () => 't').me();
  assert.ok(Date.now() - t0 >= 900);
  g.close();
});

// -------------------------------------------------------------- 글로 바꾸기

test('Teams HTML을 글자로', () => {
  assert.equal(plain('<p>안녕하세요&nbsp;<at id="0">홍길동</at>님</p><p>내일까지 <b>보고서</b> 부탁해요 <emoji id="smile" alt="🙂" title="Smile"></emoji></p>'),
    '안녕하세요 홍길동님\n내일까지 보고서 부탁해요 🙂');
  assert.equal(plain('A &amp; B &lt;C&gt; &#39;D&#39; &#xAC00;'), "A & B <C> 'D' 가");
  assert.equal(plain('<div>첫 줄<br>둘째 줄</div><attachment id="1"></attachment>'), '첫 줄\n둘째 줄\n[첨부]');
});

test('1:1 채팅: 상대가 since 뒤로 보낸 일반 메시지만, 오래된 것부터', () => {
  const me = { id: 'me' };
  const msg = (id, who, at, content, extra = {}) => ({ id, messageType: 'message', createdDateTime: at, from: who && { user: { id: who, displayName: who === 'me' ? '나' : '김하나' } }, body: { content }, ...extra });
  const out = chatSource([
    msg('3', 'u1', '2026-12-21T02:00:00Z', '<p>금요일까지 견적서 보내 주세요</p>'),
    msg('2', 'me', '2026-12-21T01:30:00Z', '네'),
    msg('1', 'u1', '2026-12-21T01:00:00Z', '안녕하세요'),
    msg('0', 'u1', '2026-12-19T01:00:00Z', '예전 이야기'),
    msg('4', 'u1', '2026-12-21T03:00:00Z', '지운 글', { deletedDateTime: '2026-12-21T03:01:00Z' }),
    { id: '5', messageType: 'systemEventMessage', createdDateTime: '2026-12-21T03:00:00Z', from: null, body: { content: '<systemEventMessage/>' } },
  ], me, '2026-12-20T00:00:00.000Z', { name: '김하나' });
  assert.equal(out.text, '안녕하세요\n금요일까지 견적서 보내 주세요');
  assert.equal(out.who, '김하나');
  assert.equal(out.count, 2);
  assert.equal(chatSource([msg('2', 'me', '2026-12-21T01:30:00Z', '네')], me, '2026-12-20T00:00:00Z', null), null);
});

test('메일: 내가 보낸 것은 빼고, 답장에 딸린 옛 메일은 자른다', () => {
  const me = { mail: 'me@x.com' };
  const mail = (address, content) => ({ subject: '견적 요청', from: { emailAddress: { name: '박두리', address } }, receivedDateTime: '2026-12-21T00:30:00Z', uniqueBody: { content } });
  assert.equal(mailSource(mail('Me@X.com', '보냄'), me), null);
  const out = mailSource(mail('du@x.com', '목요일까지 회신 부탁드립니다.\r\n\r\n-----Original Message-----\r\nFrom: 나\r\n옛 내용'), me);
  assert.equal(out.text, '제목: 견적 요청\n\n목요일까지 회신 부탁드립니다.');
  assert.equal(out.who, '박두리');
  assert.equal(out.title, '견적 요청');
  assert.equal(cutQuote('본문\n보낸 사람: 가\n보낸 날짜: 나\n옛 글'), '본문');
});
