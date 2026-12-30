'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { createGitea, judge, shortDiff } = require('../src/main/gitea');

const TOKEN = 'test-token-0000';
// 테스트에서는 잠그는 척만 한다
const lock = { can: async () => true, encrypt: async (t) => Buffer.from(`locked:${t}`), decrypt: async (b) => String(b).replace(/^locked:/, '') };
const when = (min) => new Date(Date.UTC(2026, 0, 1, 12, min)).toISOString();
const repo = (full, min, prs = 0) => ({ full_name: full, name: full.split('/')[1], owner: { login: full.split('/')[0], email: 'x@example.com' }, open_pr_counter: prs, updated_at: when(min), default_branch: 'main' });
const branch = (name, min, message, id = 'a1') => ({ name, commit: { id, message, timestamp: when(min), author: { name: '홍길동', email: 'x@example.com' } } });

const DIFF = `diff --git a/src/login.js b/src/login.js
index 1..2 100644
--- a/src/login.js
+++ b/src/login.js
@@ -1,2 +1,3 @@
-const wait = 0;
+const wait = 300;
+const token = "abcd1234efgh";
diff --git a/package-lock.json b/package-lock.json
--- a/package-lock.json
+++ b/package-lock.json
@@ -1 +1 @@
-old-lock
+new-lock
`;

/** 가짜 Gitea. 받은 요청을 모두 적어 둔다. */
async function fake(t, { repos = [repo('team/web', 50, 1), repo('team/api', 40), repo('tools/empty', 30)], cap = 50 } = {}) {
  const st = { calls: [], scope: true, broken: false, nulls: false };
  const srv = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    st.calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body && JSON.parse(body) });
    const url = new URL(req.url, 'http://x');
    const send = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers.authorization !== `token ${TOKEN}`) return send(401, { message: 'user does not exist' });
    if (!st.scope) return send(403, { message: 'token does not have at least one of required scope(s)' });
    const at = url.pathname.replace('/api/v1/repos/', '');
    if (at === 'search') {
      const n = Math.min(cap, Number(url.searchParams.get('limit')));
      const page = Number(url.searchParams.get('page'));
      return send(200, { ok: true, data: repos.slice((page - 1) * n, page * n) });
    }
    if (st.broken && at.startsWith('team/api')) return send(500, {});
    if (at === 'team/web/branches') return send(200, [branch('feature/login', 55, '로그인 화면 수정\n\n자세한 설명', 'c9'), branch('main', 20, '첫 커밋')]);
    if (at === 'team/web/commits/c9/status') return send(200, { state: 'failure', statuses: [{ status: 'failure', context: 'test' }, { status: 'success', context: 'lint' }] });
    if (at === 'team/web/commits') return send(200, [{ sha: 'c9d8e7f6a5b4c3d2', commit: { message: '로그인 화면 수정\n\n설명', author: { name: 'hong', email: 'x@example.com', date: when(55) } }, author: { login: 'hong', full_name: '홍길동' } }]);
    if (at === 'team/web/pulls') return send(200, [{ number: 7, title: '로그인', user: { login: 'kim', full_name: '' }, created_at: when(56), draft: true }]);
    if (at === 'team/api/branches') return send(200, [branch('main', 40, '정리', 'b2')]);
    if (at === 'team/api/commits/b2/status') return send(200, { state: '', statuses: null });
    if (at === 'tools/empty/branches' || at === 'tools/empty/pulls') return send(200, null); // Gitea는 빈 저장소에 빈 목록 대신 null을 준다
    if (st.nulls) return send(200, null);
    if (at === 'team/web') return send(200, { default_merge_style: 'squash' });
    if (at === 'team/web/pulls/7') return send(200, { number: 7, title: '로그인', user: { login: 'kim' }, created_at: when(56), state: 'open', merged: false, mergeable: true, body: 'DB_PASSWORD=hunter2222', head: { ref: 'feature/login', sha: 'c9d8e7f6' }, base: { ref: 'main' }, changed_files: 2, additions: 5, deletions: 1 });
    if (['team/web/pulls/7.diff', 'team/web/git/commits/c9d8e7f.diff'].includes(at)) { res.writeHead(200); return res.end(DIFF); }
    if (at === 'team/web/contents/') return send(200, [{ name: 'src', type: 'dir' }, { name: 'README.md', type: 'file' }]);
    if (at === 'team/web/contents/README.md') return send(200, { type: 'file', encoding: 'base64', content: Buffer.from('소개 글').toString('base64') });
    if (req.method === 'POST') return send(st.refuse || (at.endsWith('/merge') ? 200 : 200), {});
    return send(at.startsWith('tools/empty') ? 409 : 404, {});
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  t.after(() => srv.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seop-gitea-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { st, url: `http://127.0.0.1:${srv.address().port}`, file: path.join(dir, 'gitea.bin') };
}

test('빌드 실패, 열린 PR, 그 밖으로 나눈다', () => {
  assert.deepEqual(judge({ prs: 2, build: 'failure' }), { level: 'bad', text: '빌드 실패, 열린 PR 2' });
  assert.deepEqual(judge({ prs: 0, build: 'error' }), { level: 'bad', text: '빌드 실패' });
  assert.deepEqual(judge({ prs: 1, build: 'pending' }), { level: 'todo', text: '빌드 중, 열린 PR 1' });
  assert.deepEqual(judge({ prs: 0, build: 'success' }), { level: 'ok', text: '' });
  assert.deepEqual(judge({ prs: 0 }), { level: 'ok', text: '' });
});

test('저장소마다 가장 최근에 올라온 커밋을 보여 준다', async (t) => {
  const { st, url, file } = await fake(t);
  assert.equal(await createGitea({ file, lock }).connect(url, ` ${TOKEN} `), 3);
  const g = createGitea({ file, lock }); // 껐다 켜도 저장한 토큰으로 읽는다
  assert.equal(await g.ready(url), true);
  const list = await g.look(url);
  assert.deepEqual(list, [
    { id: 'team/web', name: 'web', group: 'team', prs: 1, at: Date.parse(when(55)), level: 'bad', text: '빌드 실패, 열린 PR 1', last: { title: '로그인 화면 수정', who: '홍길동', branch: 'feature/login' } },
    { id: 'team/api', name: 'api', group: 'team', prs: 0, at: Date.parse(when(40)), level: 'ok', text: '', last: { title: '정리', who: '홍길동', branch: 'main' } },
    { id: 'tools/empty', name: 'empty', group: 'tools', prs: 0, at: Date.parse(when(30)), level: 'ok', text: '', last: null },
  ]);
  const d = await g.detail(url, 'team/web');
  assert.deepEqual([d.branch, d.failed, d.text], ['feature/login', ['test'], '빌드 실패, 열린 PR 1']);
  assert.deepEqual(d.pulls, [{ number: 7, title: '로그인', who: 'kim', at: Date.parse(when(56)), draft: true }]);
  assert.deepEqual(d.commits, [{ sha: 'c9d8e7f6a5', title: '로그인 화면 수정', who: '홍길동', at: Date.parse(when(55)) }]);
  assert.deepEqual(d.branches, [{ name: 'main', title: '첫 커밋', who: '홍길동', at: Date.parse(when(20)) }]);
  assert.ok(!JSON.stringify([list, d]).includes('example.com')); // 메일 주소는 화면으로 넘기지 않는다
  assert.ok(st.calls.some((c) => c.url.includes('commits?sha=feature%2Flogin&')));
  const empty = await g.detail(url, 'tools/empty');
  assert.deepEqual([empty.branch, empty.commits, empty.pulls], ['', [], []]);

  st.broken = true; // 저장소 하나를 못 읽어도 나머지는 보여 준다
  assert.deepEqual((await g.look(url)).map((r) => [r.id, Boolean(r.last)]), [['team/web', true], ['team/api', false], ['tools/empty', false]]);
  assert.deepEqual([...new Set(st.calls.map((c) => c.method))], ['GET']);
  g.forget();
  assert.equal(await g.ready(url), false);
  assert.equal(fs.existsSync(file), false);
});

test('목록이나 상태 자리에 null이 와도 멈추지 않는다', async (t) => {
  const { st, url, file } = await fake(t, { repos: [repo('odd/one', 10), repo('tools/empty', 5)] });
  const g = createGitea({ file, lock });
  await g.connect(url, TOKEN);
  st.nulls = true;
  assert.deepEqual((await g.look(url)).map((r) => [r.id, r.level, r.last]), [['odd/one', 'ok', null], ['tools/empty', 'ok', null]]);
  const d = await g.detail(url, 'odd/one');
  assert.deepEqual([d.branch, d.commits, d.pulls, d.failed, d.branches], ['', [], [], [], []]);
});

test('저장소가 많으면 나눠 받고, 최근 60개만 자세히 본다', async (t) => {
  const repos = Array.from({ length: 95 }, (_, n) => repo(`many/r${n}`, 95 - n));
  const { st, url, file } = await fake(t, { repos, cap: 30 }); // 서버가 한 번에 주는 양을 줄여 둔 경우
  const g = createGitea({ file, lock });
  assert.equal(await g.connect(url, TOKEN), 95);
  st.calls.length = 0;
  assert.equal((await g.look(url)).length, 95);
  assert.equal(st.calls.filter((c) => c.url.includes('/branches')).length, 60);
});

test('토큰이 틀리거나 권한이 없으면 저장하지 않는다', async (t) => {
  const { st, url, file } = await fake(t);
  const g = createGitea({ file, lock });
  await assert.rejects(g.connect(url, 'wrong-token-000'), /토큰을 받아 주지 않아요/);
  st.scope = false;
  await assert.rejects(g.connect(url, TOKEN), /repository 권한을 읽음/);
  await assert.rejects(g.connect('', TOKEN), /깃 서버 주소/);
  await assert.rejects(g.look(url), /먼저 연결/);
  assert.equal(fs.existsSync(file), false);
});

test('이상한 저장소 이름은 보내지 않는다', async (t) => {
  const { st, url, file } = await fake(t);
  const g = createGitea({ file, lock });
  await g.connect(url, TOKEN);
  st.calls.length = 0;
  for (const id of ['', 'web', '../../users', 'team/web/../../x', 'team/web?x=1', 'team/..']) {
    await assert.rejects(g.detail(url, id), /없는 저장소/);
    if (id) assert.throws(() => g.page(url, id), /없는 저장소/);
  }
  assert.equal(st.calls.length, 0);
  assert.equal(g.page(url), url);
  assert.equal(g.page(url, 'team/web'), `${url}/team/web`);
  assert.equal(g.page(url, 'team/web', 7), `${url}/team/web/pulls/7`);
  assert.equal(g.page(url, 'team/web', NaN), `${url}/team/web`);
});

test('바뀐 코드는 볼 만큼만 남기고, 비밀번호는 가린다', () => {
  const d = shortDiff(DIFF);
  assert.equal(d.files, 2);
  assert.match(d.text, /^src\/login\.js \(\+2 -1\)\npackage-lock\.json \(\+1 -1\)/);
  assert.ok(d.text.includes('+const wait = 300;') && !d.text.includes('new-lock') && !d.text.includes('abcd1234efgh'));
  const big = shortDiff(Array.from({ length: 30 }, (_, n) => `diff --git a/f${n}.js b/f${n}.js\n@@ -1 +1 @@\n+${'x'.repeat(3000)}\n`).join(''));
  assert.ok(big.text.length < 9500 && big.text.includes('f29.js (+1 -0)'));
  assert.equal(shortDiff('').files, 0);
});

test('며칠 사이의 커밋, PR, 파일을 읽는다', async (t) => {
  const { st, url, file } = await fake(t);
  const g = createGitea({ file, lock });
  await g.connect(url, TOKEN);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(when(59)) });
  const all = await g.commits(url, { days: 1 });
  assert.deepEqual(all.map((c) => [c.repo, c.branch, c.who, c.sha]), [['team/web', 'feature/login', '홍길동', 'c9d8e7f6a5']]); // 두 브랜치에 있어도 한 번만
  assert.equal((await g.commits(url, { id: 'team/web', who: '길동' })).length, 1);
  assert.equal((await g.commits(url, { id: 'team/web', who: '김하나' })).length, 0);
  assert.deepEqual((await g.pulls(url)).map((p) => [p.repo, p.number]), [['team/web', 7]]);
  const p = await g.pull(url, 'team/web', 7);
  assert.deepEqual([p.from, p.into, p.sha, p.open, p.mergeable, p.body], ['feature/login', 'main', 'c9d8e7f6', true, true, 'DB_PASSWORD=***']);
  assert.equal((await g.change(url, 'team/web', '#7')).files, 2);
  assert.equal((await g.change(url, 'team/web', 'c9d8e7f')).files, 2);
  assert.deepEqual(await g.file(url, 'team/web'), { folder: ['src/', 'README.md'] });
  assert.deepEqual(await g.file(url, 'team/web', '/README.md'), { text: '소개 글', cut: false });
  st.calls.length = 0;
  for (const bad of ['main', '7; rm', '../x', '']) await assert.rejects(g.change(url, 'team/web', bad), /알 수 없어요/);
  await assert.rejects(g.file(url, 'team/web', '../../users'), /없는 파일/);
  assert.equal(st.calls.length, 0);
  await assert.rejects(g.pull(url, 'team/web', 99), /#99 PR이 없어요/);
});

test('머지와 리뷰는 사람이 본 커밋으로만 보낸다', async (t) => {
  const { st, url, file } = await fake(t);
  const g = createGitea({ file, lock });
  await g.connect(url, TOKEN);
  await g.act(url, { id: 'team/web', number: 7, action: 'merge', sha: 'c9d8e7f6' });
  await g.act(url, { id: 'team/web', number: 7, action: 'approve', sha: 'c9d8e7f6' });
  await g.act(url, { id: 'team/web', number: 7, action: 'reject', note: '다시 봐 주세요', sha: 'c9d8e7f6' });
  assert.deepEqual(st.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url.replace('/api/v1/repos/team/web/pulls/7/', ''), c.body]), [
    ['POST', 'merge', { do: 'squash', head_commit_id: 'c9d8e7f6' }],
    ['POST', 'reviews', { event: 'APPROVED', body: '', commit_id: 'c9d8e7f6' }],
    ['POST', 'reviews', { event: 'REQUEST_CHANGES', body: '다시 봐 주세요', commit_id: 'c9d8e7f6' }],
  ]);
  st.refuse = 403;
  await assert.rejects(g.act(url, { id: 'team/web', number: 7, action: 'merge' }), /읽음 및 쓰기/);
  st.refuse = 409;
  await assert.rejects(g.act(url, { id: 'team/web', number: 7, action: 'merge' }), /새 커밋이 올라왔거나/);
  await assert.rejects(g.act(url, { id: 'team/web', number: 7, action: 'delete' }), /없는 PR/);
  await assert.rejects(g.act(url, { id: 'team/web', number: 7, action: 'constructor' }), /없는 PR/);
});
