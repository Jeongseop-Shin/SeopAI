'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.SEOPAI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'seopai-'));
const { todos, slips, settings, stop } = require('../src/main/store');
test.after(() => { stop(); fs.rmSync(process.env.SEOPAI_HOME, { recursive: true, force: true }); });

test('할 일 추가, 수정, 삭제, 되돌리기', () => {
  const [a, b] = todos.add([{ task: '하나', date: '2026-12-18' }, { task: '둘' }]);
  assert.equal(todos.edit(a.id, { task: '하나 고침', date: '2026-12-21', time: '09:30' })[0].time, '09:30');
  assert.throws(() => todos.edit(a.id, { task: '  ' }));
  const gone = todos.list()[0];
  assert.deepEqual(todos.remove([a.id]).map((t) => t.id), [b.id]);
  assert.deepEqual(todos.restore([gone, gone, b]).find((t) => t.id === a.id), gone);
  assert.equal(todos.list().length, 2);
});

test('연습 신청서는 마무리로 바꿀 수 없다', () => {
  slips.put({ type: 'room', fields: {}, status: 'practice' });
  slips.put({ type: 'leave', fields: {}, status: 'handed' });
  const [handed, practice] = slips.list();
  slips.setDone(practice.id, true);
  const list = slips.setDone(handed.id, true);
  assert.deepEqual(list.map((s) => s.status), ['done', 'practice']);
  assert.equal(slips.remove(handed.id).length, 1);
});

test('근무 시간 설정', () => {
  assert.equal(settings.save({ workStart: '10:00', workEnd: '19:00' }).workEnd, '19:00');
  assert.throws(() => settings.save({ workEnd: '08:00' }));
});

test('점심과 반차 기준', () => {
  assert.equal(settings.save({ workStart: '09:00', workEnd: '18:00', halfAt: '13:00' }).halfAt, '13:00');
  assert.throws(() => settings.save({ halfAt: '19:00' }));
  assert.throws(() => settings.save({ lunchEnd: '' }));
  assert.equal(settings.save({ lunchStart: '', lunchEnd: '', halfAt: '' }).lunchStart, '');
});

test('Microsoft 앱 등록 ID는 모양을 확인한다', () => {
  const s = settings.save({ msTenant: ' Contoso.COM ', msClient: 'ABCDEF01-2345-6789-ABCD-EF0123456789' });
  assert.equal(s.msTenant, 'contoso.com');
  assert.equal(s.msClient, 'abcdef01-2345-6789-abcd-ef0123456789');
  assert.throws(() => settings.save({ msClient: 'contoso.com' }), /클라이언트/);
  assert.throws(() => settings.save({ msTenant: 'abc' }), /테넌트/);
  assert.equal(settings.save({ msTenant: '', msClient: '' }).msTenant, '');
});

test('AI 생성 서버 주소는 http도 받고 주소만 남긴다', () => {
  assert.equal(settings.get().genUrl, '');
  assert.equal(settings.save({ genUrl: ' gen.example:8080/guide ' }).genUrl, 'http://gen.example:8080');
  assert.equal(settings.save({ genUrl: 'https://gen.example/' }).genUrl, 'https://gen.example');
  assert.throws(() => settings.save({ genUrl: 'file:///c:/x' }), /AI 생성/);
  assert.throws(() => settings.save({ genUrl: 'http://' }), /AI 생성/);
  assert.equal(settings.save({ genUrl: '' }).genUrl, '');
});

test('깃 서버는 저장소 링크를 붙여넣어도 주소만 남긴다', () => {
  assert.equal(settings.save({ gitUrl: 'https://git.example/team/web/src/branch/main' }).gitUrl, 'https://git.example');
  assert.equal(settings.save({ gitUrl: 'git.example:3000/team' }).gitUrl, 'https://git.example:3000');
  assert.throws(() => settings.save({ gitUrl: 'http://git.example/team/web' }), /깃 서버 주소는 https/);
  assert.equal(settings.save({ gitUrl: '' }).gitUrl, '');
});

test('포테이너 주소는 https나 사내 IP만 받는다', () => {
  const save = (portainerUrl) => settings.save({ portainerUrl }).portainerUrl;
  assert.equal(save('portainer.example/#!/home'), 'https://portainer.example');
  assert.equal(save('https://portainer.example:9443/base/'), 'https://portainer.example:9443/base');
  assert.equal(save('http://192.168.0.9:9000'), 'http://192.168.0.9:9000');
  assert.throws(() => save('http://portainer.example'), /https/);
  assert.throws(() => save('ftp://portainer.example'), /포테이너/);
  assert.equal(save(''), '');
});

test('LLM 서버는 사내 주소만 받는다', () => {
  assert.equal(settings.get().llmUrl, '');
  const save = (llmUrl) => settings.save({ llmUrl }).llmUrl;
  assert.equal(save(' 127.0.0.1:11435/api '), 'http://127.0.0.1:11435');
  assert.equal(save('http://localhost:11435'), 'http://localhost:11435');
  assert.equal(save('10.1.2.3:11434'), 'http://10.1.2.3:11434');
  assert.equal(save('172.31.0.9:11434'), 'http://172.31.0.9:11434');
  assert.equal(save('https://192.168.0.9'), 'https://192.168.0.9');
  for (const out of ['https://llm.example.com', '8.8.8.8:11434', '172.32.0.1', '192.168.0.9.evil.example', '10.evil.example', 'http://10.0.0.1@evil.example']) {
    assert.throws(() => save(out), /회사 밖/, out);
  }
  assert.throws(() => save('file:///c:/x'), /LLM 서버/);
  assert.equal(save(''), '');
});

test('회의록 음성 모델은 둘 중 하나만', () => {
  assert.equal(settings.get().meetModel, 'accurate');
  assert.equal(settings.save({ meetModel: 'light' }).meetModel, 'light');
  assert.equal(settings.save({ meetModel: '../../x' }).meetModel, 'accurate');
  assert.equal(settings.save({ meetModel: 'large' }).meetModel, 'accurate'); // 이제 없는 예전 모델
});
