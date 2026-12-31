'use strict';
/**
 * 앱을 켰을 때 다우오피스 로그인이 풀려 있으면 로그인 창을 스스로 띄운다.
 * 켤 때마다 한 번뿐이다. 로그인하지 않고 닫았거나 쓰는 중에 풀린 것은 화면의 로그인 버튼으로 알린다.
 */
function createLoginPrompt({ visible, open }) {
  let lost = false;
  let done = false;
  const tryOpen = () => {
    if (done || !lost || !visible()) return; // 트레이에 숨어서 켜졌으면 사람이 앱 창을 열 때까지 기다린다
    done = true;
    open();
  };
  return {
    /** 다우오피스를 읽어 볼 때마다 부른다. 하나라도 읽었으면(read) 로그인은 살아 있다. 인터넷이 안 되면 need와 read가 둘 다 false라 다음에 다시 본다 */
    checked({ need, read }) {
      if (read) done = true;
      else if (need) lost = true;
      tryOpen();
    },
    /** 앱 창이 보이게 됐다 */
    shown: tryOpen,
    /** 사람이 먼저 로그인 창을 열었거나 로그아웃했다 */
    stop() { done = true; },
  };
}

module.exports = { createLoginPrompt };
