'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.SEOPAI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'seopai-'));
const { todos } = require('../src/main/store');
test.after(() => fs.rmSync(process.env.SEOPAI_HOME, { recursive: true, force: true }));

test('할 일 추가, 수정, 삭제, 되돌리기', () => {
  const [a, b] = todos.add([{ task: '하나', date: '2026-12-18' }, { task: '둘' }]);
  assert.equal(todos.edit(a.id, { task: '하나 고침', date: '2026-12-21', time: '09:30' })[0].time, '09:30');
  assert.throws(() => todos.edit(a.id, { task: '  ' }));
  const gone = todos.list()[0];
  assert.deepEqual(todos.remove([a.id]).map((t) => t.id), [b.id]);
  assert.deepEqual(todos.restore([gone, gone, b]).find((t) => t.id === a.id), gone);
  assert.equal(todos.list().length, 2);
});
