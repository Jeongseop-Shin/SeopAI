'use strict';
/**
 * 실제 다우오피스를 연다.
 *
 * PC에 깔린 Edge(없으면 Chrome)를 전용 프로필로 띄운다. 로그인은 사람이 직접 한다.
 * 로그인 상태는 프로필 폴더에 남고, 다우오피스가 풀면 다시 로그인해야 한다.
 * 비밀번호는 앱이 보지 않는다.
 *
 * 예약 자동화를 붙일 자리: `npm run record`로 녹화한 순서를 bookRoom()으로 옮긴다.
 * 그 전까지는 다우오피스를 열고 내용을 클립보드에 복사해 주는 데서 멈춘다.
 */
const { chromium } = require('playwright-core');
const paths = require('../paths');

let opening = null;

async function launch() {
  const errors = [];
  for (const channel of ['msedge', 'chrome']) {
    try {
      const context = await chromium.launchPersistentContext(paths.daouProfile(), {
        channel,
        headless: false,
        viewport: null,
      });
      context.on('close', () => { opening = null; });
      return context;
    } catch (err) {
      errors.push(err.message.split('\n')[0]);
    }
  }
  throw new Error(`Edge나 Chrome을 열지 못했어요. (${errors[0]})`);
}

async function open(url) {
  if (!url) throw new Error('설정에서 다우오피스 주소를 먼저 넣어 주세요.');
  opening ??= launch().catch((err) => { opening = null; throw err; });
  const context = await opening;
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.bringToFront();
  return page;
}

async function close() {
  const context = await opening?.catch(() => null);
  await context?.close();
}

module.exports = { open, close };
