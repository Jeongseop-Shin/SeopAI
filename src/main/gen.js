'use strict';
/**
 * 사내 AI 생성 서버의 화면을 SeopAI 창으로 연다. 화면은 서버가 주는 그대로 보여 주고 고치지 않는다.
 *
 * SeopAI의 기능(preload)을 주지 않고 저장 공간도 따로 써서, 그 화면은 할 일이나 메시지를 볼 수 없다.
 * 내려받기는 Electron 기본 동작대로 어디에 저장할지 묻는다.
 */
const { missing } = require('./company');

const PARTITION = 'persist:gen';
const OFFLINE = 'AI 생성 서버에 연결하지 못했어요. 회사 네트워크에 연결되어 있는지 확인해 주세요.';

/** 설정한 서버 안의 주소인지 */
function inside(base, url) {
  try { return new URL(url).origin === base; } catch { return false; }
}

/** @param electron { BrowserWindow, session, shell }. 시험할 때는 가짜 */
function createGen({ BrowserWindow, session, shell, platform = process.platform }) {
  let view = null; // { win, base }
  let opening = null;

  const need = (base) => { if (!base) throw new Error(missing('genUrl')); };
  const outside = (url) => { if (/^https?:/i.test(url)) shell.openExternal(url); };

  function own() {
    const ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((_, __, allow) => allow(false));
    ses.setPermissionCheckHandler(() => false);
    return ses;
  }

  function newWindow(ses, base) {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      title: 'AI 생성',
      autoHideMenuBar: true,
      webPreferences: { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    const wc = win.webContents;
    // 서버 밖으로 나가는 링크는 브라우저로 연다
    const guard = (event, url) => {
      if (inside(base, url)) return;
      event.preventDefault();
      outside(url);
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => { if (isMainFrame) guard(event, url); });
    wc.setWindowOpenHandler(({ url }) => {
      outside(url);
      return { action: 'deny' };
    });
    // 주소 줄이 없는 창이라 모델 사양 같은 화면에서 돌아올 길을 둔다. Windows는 Alt+←, Mac은 Cmd+[
    wc.on('before-input-event', (event, key) => {
      const back = platform === 'darwin' ? key.meta && key.key === '[' : key.alt && key.key === 'ArrowLeft';
      if (key.type !== 'keyDown' || !back || !wc.navigationHistory.canGoBack()) return;
      event.preventDefault();
      wc.navigationHistory.goBack();
    });
    return win;
  }

  async function start(base) {
    const ses = own();
    // 회사 밖이면 오래 매달리지 않고 바로 알려 준다
    const res = await ses.fetch(`${base}/`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (!res) throw new Error(OFFLINE);
    res.body?.cancel().catch(() => {});
    if (!res.ok) throw new Error(`AI 생성 서버가 응답하지 않아요 (${res.status}).`);
    if (view && !view.win.isDestroyed()) view.win.destroy(); // 주소가 바뀌었다
    const win = newWindow(ses, base);
    view = { win, base };
    win.on('closed', () => { if (view?.win === win) view = null; });
    try {
      await win.loadURL(`${base}/`);
    } catch {
      if (!win.isDestroyed()) win.destroy();
      throw new Error(OFFLINE);
    }
    win.show();
  }

  return {
    /** 창을 연다. 이미 열려 있으면 만들던 것을 잃지 않게 그 창을 앞으로 가져온다. */
    async open(base) {
      need(base);
      if (opening) return opening;
      if (view && !view.win.isDestroyed() && view.base === base) {
        const { win } = view;
        // 모델 사양처럼 다른 화면에 가 있으면 첫 화면으로 돌아온다
        if (new URL(win.webContents.getURL() || base).pathname !== '/') win.loadURL(`${base}/`).catch(() => {});
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        return undefined;
      }
      opening = start(base).finally(() => { opening = null; });
      return opening;
    },
    /** 평소 쓰는 브라우저로 연다. */
    browse(base) {
      need(base);
      return shell.openExternal(`${base}/`);
    },
  };
}

module.exports = { createGen, inside };
