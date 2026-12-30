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
  dbFile: () => path.join(home(), 'seopai.db'),
  backupFile: () => path.join(home(), 'seopai-backup.db'), // 하루에 한 번 뜨는 사본
  // 아래의 JSON은 DB로 옮기기 전에 쓰던 파일. 옮긴 뒤에도 지우지 않는다(move.js)
  settingsFile: () => path.join(home(), 'settings.json'),
  todosFile: () => path.join(home(), 'todos.json'),
  slipsFile: () => path.join(home(), 'slips.json'),
  outsideFile: () => path.join(home(), 'daou.json'),
  toldFile: () => path.join(home(), 'reminded.json'),
  loginFile: () => path.join(home(), 'daou-login.bin'),
  loginLogFile: () => path.join(home(), 'daou-login.log'), // 로그인이 언제 왜 풀렸는지
  msLoginFile: () => path.join(home(), 'ms-login.bin'),
  portainerFile: () => path.join(home(), 'portainer.bin'),
  giteaFile: () => path.join(home(), 'gitea.bin'),
  msFile: () => path.join(home(), 'ms.json'),
  inboxFile: () => path.join(home(), 'inbox.json'),
  meetingsDir: () => path.join(home(), 'meetings'),
  modelsDir: () => path.join(home(), 'models'),
};
