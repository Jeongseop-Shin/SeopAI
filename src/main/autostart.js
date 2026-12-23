'use strict';
/**
 * PC를 켜면 SeopAI를 창 없이 트레이(Mac은 메뉴 막대)에서 켠다.
 * Windows는 시작 프로그램에 올리고, Mac은 LaunchAgent 파일을 둔다.
 * Mac의 시작 프로그램 기능은 npm start로 켠 앱(레포 폴더를 넘겨야 켜지는 앱)을 못 켜서 직접 만든다.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LABEL = 'com.seopai.app';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Mac LaunchAgent. args는 따옴표 없이 하나씩. */
function plist(args) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;
}

/**
 * @param app Electron app (Windows에서만 쓴다)
 * @param launch { path, args } 이 앱을 켜는 프로그램과 인자. 인자는 따옴표 없이.
 * @returns (on) => void
 */
function createAutostart({ app, launch, name = 'SeopAI', platform = process.platform, home = os.homedir() }) {
  const file = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  const args = [...launch.args, '--hidden'];
  return (on) => {
    if (platform === 'darwin') {
      if (!on) {
        fs.rmSync(file, { force: true });
        return;
      }
      const next = plist([launch.path, ...args]);
      let now = '';
      try { now = fs.readFileSync(file, 'utf8'); } catch { /* 아직 없음 */ }
      if (now === next) return; // 켤 때마다 부르니 바뀐 게 없으면 다시 쓰지 않는다
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, next);
      return;
    }
    // Windows: 따옴표를 붙이지 않는다. Electron이 필요하면 알아서 감싼다.
    // 여기서 또 감싸면 따옴표가 경로의 일부가 돼서, PC를 켤 때 앱 폴더를 찾지 못한다.
    app.setLoginItemSettings({ openAtLogin: on, name, path: launch.path, args });
  };
}

module.exports = { createAutostart, plist, LABEL };
