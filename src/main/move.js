'use strict';
/**
 * 예전 버전이 JSON 파일에 두던 자료를 DB로 옮긴다. DB를 처음 만들 때 한 번만 한다.
 * 원래 파일은 고치거나 지우지 않는다. 읽지 못한 것은 건너뛰고 몇 개인지 알려 준다.
 * @param store store.js가 내보내는 것
 * @returns { problems: [옮기지 못한 것] }
 */
const fs = require('node:fs');
const path = require('node:path');
const paths = require('./paths');

function move(store) {
  const problems = [];
  const read = (file, name) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
      if (err.code !== 'ENOENT') problems.push(`${name} 파일`);
      return null;
    }
  };
  const each = (list, name, put) => {
    let lost = 0;
    for (const one of Array.isArray(list) ? list : []) {
      try { store.tx(() => put(one)); } catch { lost += 1; }
    }
    if (lost) problems.push(`${name} ${lost}개`);
  };

  const settings = read(paths.settingsFile(), '설정');
  if (settings) {
    try { store.settings.save(settings); } catch {
      // 하나가 이상해도 나머지는 쓸 수 있게 나눠서 넣는다. 서로 맞아야 하는 근무 시간은 한꺼번에, 주소가 있어야 되는 것은 주소 다음에
      const hours = ['workStart', 'workEnd', 'lunchStart', 'lunchEnd', 'halfAt'].filter((key) => key in settings);
      const rest = Object.keys(settings).filter((key) => !hours.includes(key)).sort((a, b) => (a === 'practice') - (b === 'practice'));
      each([hours, ...rest.map((key) => [key])].filter((keys) => keys.length), '설정', (keys) => store.settings.save(Object.fromEntries(keys.map((key) => [key, settings[key]]))));
    }
  }
  each(read(paths.todosFile(), '할 일'), '할 일', (t) => {
    if (!store.todos.restore([t]).some((x) => x.id === t.id)) throw new Error('할 일이 비었다');
  });
  each((read(paths.slipsFile(), '신청 기록') || []).toReversed(), '신청 기록', store.slips.put);
  each([read(paths.outsideFile(), '일정')].filter((d) => d?.base), '일정', (d) => store.outside.save(d.base, { rooms: d.rooms || [], leaves: d.leaves || [] }));
  each([read(paths.toldFile(), '알림 기록')].filter(Array.isArray), '알림 기록', (keys) => store.told.add(keys.map((key) => ({ key: String(key) }))));
  each([read(paths.msFile(), '메시지 확인 기록')].filter((s) => s?.who), '메시지 확인 기록', (s) => store.msSeen.save({ floor: '', mail: '', ...s, chats: s.chats || {}, mailIds: s.mailIds || [] }));
  each((read(paths.inboxFile(), '받은 메시지') || []).toReversed(), '받은 메시지', store.inbox.put);

  let names = [];
  try { names = fs.readdirSync(paths.meetingsDir()).filter((n) => n.endsWith('.json')); } catch { /* 회의를 한 적이 없다 */ }
  each(names.map((n) => read(path.join(paths.meetingsDir(), n), '회의록')).filter(Boolean), '회의록', (m) => {
    store.meets.put(m);
    m.lines.forEach((l) => store.meets.addLine(m.id, l));
  });
  return { problems };
}

module.exports = { move };
