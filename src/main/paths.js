'use strict';
// 설정, 할 일, 다우오피스 로그인 정보가 저장되는 곳. 레포 밖(사용자 폴더)에 둔다.
const os = require('node:os');
const path = require('node:path');

function home() {
  if (process.env.SEOPAI_HOME) return process.env.SEOPAI_HOME;
  const base =
    process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'SeopAI');
}

module.exports = {
  home,
  settingsFile: () => path.join(home(), 'settings.json'),
  todosFile: () => path.join(home(), 'todos.json'),
  slipsFile: () => path.join(home(), 'slips.json'),
  outsideFile: () => path.join(home(), 'daou.json'),
  toldFile: () => path.join(home(), 'reminded.json'),
  loginFile: () => path.join(home(), 'daou-login.bin'),
  msLoginFile: () => path.join(home(), 'ms-login.bin'),
  portainerFile: () => path.join(home(), 'portainer.bin'),
  msFile: () => path.join(home(), 'ms.json'),
  inboxFile: () => path.join(home(), 'inbox.json'),
  meetingsDir: () => path.join(home(), 'meetings'),
  modelsDir: () => path.join(home(), 'models'),
};
