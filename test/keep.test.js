'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
// electron 없이 쿠키 고르는 규칙만 본다
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? { safeStorage: {} } : load(name, ...rest));
const { goesTo } = require('../src/main/daou/keep');
Module._load = load;

test('설정한 다우오피스로 가는 쿠키만 저장한다', () => {
  const host = 'abc.daouoffice.com';
  assert.equal(goesTo(host, { domain: 'abc.daouoffice.com', hostOnly: true }), true);
  assert.equal(goesTo(host, { domain: '.daouoffice.com', hostOnly: false }), true);
  assert.equal(goesTo(host, { domain: 'daouoffice.com', hostOnly: true }), false);
  assert.equal(goesTo(host, { domain: 'other.daouoffice.com', hostOnly: true }), false);
  assert.equal(goesTo(host, { domain: '.evil-daouoffice.com', hostOnly: false }), false);
});
