'use strict';
/* 화면 전환, 설정, 시계. */
const pageNow = () => document.querySelector('.rail [aria-current]').dataset.page;

function paintLists() {
  paintWeek();
  paintTodos();
  paintCalendar();
}
/** 바뀐 값으로 전체를 다시 그린다. 고치는 중이면 입력하던 내용을 지키려고 목록은 건너뛴다. */
function paint() {
  if (!editing) paintLists();
  paintDue();
  paintFollowed();
  paintSlips();
  paintInbox();
  scene.update();
}

async function refresh() {
  Object.assign(S, await seop.state());
  const { model, settings } = S;
  // 창 버튼 옆이라 자리가 좁다. 'gemma4:31b-it-qat'은 'gemma4:31b'까지만 보이고, 전체 이름은 마우스를 올리면 나온다
  const brain = (model.server || model.current).replace(/(:[^-]+)-.*$/, '$1') || (model.running ? '모델 없음' : 'Ollama 꺼짐');
  $('status').textContent = settings.practice ? `${brain}, 연습 모드` : brain;
  $('status').title = model.server ? `사내 LLM 서버의 ${model.server} 모델로 읽어요` : model.current ? `내 PC의 ${model.current} 모델로 읽어요` : '모델 없이 규칙으로만 읽어요';
  $('status').classList.toggle('off', !model.server && !model.current);
  $('try-server').hidden = !S.server.ready;
  $('rail-servers').hidden = !S.server.ready; // 포테이너를 연결한 사람에게만 보인다
  $('try-git').hidden = !S.git.ready;
  $('rail-repos').hidden = !S.git.ready;
  look();
  scene.draw();
  paint();
}

let lookNow = '';
function look() {
  const want = S.settings.look === 'auto' ? (scene.isNight() ? 'dark' : 'light') : S.settings.look;
  if (want === lookNow) return;
  lookNow = want;
  document.documentElement.dataset.look = want;
  seop.setLook(want);
}

function openPage(name) {
  editing = null;
  document.querySelectorAll('.rail [data-page]').forEach((b) => {
    if (b.dataset.page === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.page').forEach((p) => { p.hidden = p.id !== `page-${name}`; });
  const filled = name === 'settings' ? fillSettings() : paint();
  if (name === 'slips' || name === 'calendar') seop.follow();
  if (name === 'meet') loadMeet();
  if (name === 'servers') loadServers();
  if (name === 'repos') loadRepos();
  if (name === 'home') scene.draw();
  return filled; // 설정은 칸이 다 채워질 때까지 기다릴 수 있다
}
document.querySelectorAll('.rail [data-page]').forEach((b) => { b.onclick = () => openPage(b.dataset.page); });
document.querySelectorAll('[data-hotkey]').forEach((n) => { n.textContent = OS.hotkey; });

// -------------------------------------------------------------------- 설정

const workStart = timeField('09:00', '출근 시간', { lean: 'start' });
const workEnd = timeField('18:00', '퇴근 시간', { lean: 'end' });
$('set-start').append(workStart.node);
$('set-end').append(workEnd.node);
const lunchStart = timeField('', '점심 시작', { optional: true });
const lunchEnd = timeField('', '점심 끝', { optional: true });
const halfAt = timeField('', '반차 나누는 시간', { optional: true });
$('set-lunch-start').append(lunchStart.node);
$('set-lunch-end').append(lunchEnd.node);
$('set-half').append(halfAt.node);

/** 저장하기 전에도 반차가 몇 시에 나뉘는지 바로 보여 준다. */
function showHalf() {
  const work = {
    workStart: workStart.value, workEnd: workEnd.value, lunchStart: lunchStart.value, lunchEnd: lunchEnd.value, halfAt: halfAt.value,
  };
  const ok = work.workStart && work.workEnd > work.workStart;
  if (ok) halfAt.input.placeholder = `비우면 ${when.formatTime(timeoff.halfAt({ ...work, halfAt: '' }))}`;
  $('half-help').textContent = ok
    ? `오전 반차는 ${when.formatTime(timeoff.halfAt(work))}에 끝나고, 오후 반차는 그때 시작해요. 회사 기준에 맞게 바꿔 주세요.`
    : '';
}
for (const field of [workStart, workEnd, lunchStart, lunchEnd, halfAt]) field.onChange = showHalf;

/** 주소 칸. 회사 주소(.env)가 있으면 적을 일이 없으니 숨긴다. 이 PC만 다른 주소를 쓰면 보여 줘서 지울 수 있게 한다. */
const ADDRESSES = { daouUrl: 'set-url', genUrl: 'set-gen', llmUrl: 'set-llm', msTenant: 'set-ms-tenant', msClient: 'set-ms-client', portainerUrl: 'set-portainer', gitUrl: 'set-git' };
function fillAddresses() {
  const { own, company } = S.settings;
  for (const [key, id] of Object.entries(ADDRESSES)) {
    const box = $(id);
    box.dataset.example ??= box.placeholder;
    box.value = own[key];
    box.placeholder = company[key] ? `회사 기본값: ${company[key]}` : box.dataset.example;
    box.closest('label').hidden = Boolean(company[key] && !own[key]);
  }
  $('show-addresses').hidden = !hiddenAddresses().length;
}
const hiddenAddresses = () => Object.values(ADDRESSES).map((id) => $(id)).filter((box) => box.closest('label').hidden);
$('show-addresses').onclick = () => {
  const boxes = hiddenAddresses();
  for (const box of boxes) box.closest('label').hidden = false;
  $('show-addresses').hidden = true;
  boxes[0]?.focus();
};
async function fillSettings() {
  await refresh();
  const { settings, model } = S;
  workStart.set(settings.workStart);
  workEnd.set(settings.workEnd);
  lunchStart.set(settings.lunchStart);
  lunchEnd.set(settings.lunchEnd);
  halfAt.set(settings.halfAt);
  showHalf();
  $('set-look').value = settings.look;
  $('set-practice').checked = settings.practice;
  $('set-leave').value = settings.leaveSubmit;
  fillAddresses();
  $('llm-help').textContent = !settings.llmUrl ? '비워 두면 로컬 모델이 해요.'
    : model.server ? `연결됐어요. ${model.server} 모델을 써요. 서버가 답하지 않을 때만 로컬 모델이 해요.` : '지금은 연결되지 않아요. 연결될 때까지 로컬 모델이 해요.';
  $('set-seal').value = settings.seal;
  $('set-login').checked = settings.openAtLogin;
  $('set-remind').value = String(settings.remind);
  $('set-dev-watch').checked = settings.devWatch;
  $('set-ms-watch').checked = settings.msWatch;
  paintMs();
  $('set-portainer-token').value = '';
  $('set-git-token').value = '';
  serverLink.paint();
  gitLink.paint();
  $('remind-help').textContent = '';
  $('seal-preview').textContent = sealText(settings.seal);
  $('set-model').replaceChildren(...(model.list.length
    ? model.list.map((m) => el('option', { value: m, textContent: m, selected: m === model.current }))
    : [el('option', { value: '', textContent: model.running ? '설치된 로컬 모델이 없어요' : 'Ollama가 꺼져 있어요' })]));
  $('set-model').disabled = !model.list.length;
  $('model-help').textContent = model.running ? '메시지가 밖으로 나가지 않게 클라우드 모델은 목록에서 뺐어요.' : 'Ollama를 켜고 설정을 다시 열면 목록이 나와요.';
  $('settings-error').textContent = settings.problems.join('\n');
}
$('set-seal').addEventListener('input', () => { $('seal-preview').textContent = sealText($('set-seal').value.trim() || '확인'); });
$('open-daou').onclick = async () => {
  $('settings-error').textContent = '';
  try { await seop.openDaou(); } catch (err) { $('settings-error').textContent = err.message; }
};
$('open-gen').onclick = async () => {
  if (!S.settings.genUrl) {
    await openPage('settings');
    $('settings-error').textContent = 'AI 생성 서버 주소를 적고 저장해 주세요.';
    $('set-gen').focus();
    return;
  }
  $('open-gen').disabled = true;
  try { await seop.openGen(); } catch (err) { toast(err.message); }
  $('open-gen').disabled = false;
};
$('browse-gen').onclick = async () => {
  $('settings-error').textContent = '';
  try {
    await seop.saveSettings({ genUrl: $('set-gen').value });
    await seop.browseGen();
    await refresh();
  } catch (err) { $('settings-error').textContent = err.message; }
};
$('logout-daou').onclick = async () => {
  $('settings-error').textContent = '';
  try { await seop.logoutDaou(); await refresh(); toast('다우오피스에서 로그아웃했어요'); } catch (err) { $('settings-error').textContent = err.message; }
};
/** Microsoft 365 로그인 상태 한 줄 */
function paintMs(note) {
  const { ready, account } = S.ms;
  const waiting = Boolean($('ms-login').dataset.waiting);
  $('ms-login').textContent = waiting ? '로그인 그만두기' : account ? '다시 로그인' : '로그인';
  $('ms-logout').hidden = !account || waiting;
  $('ms-state').textContent = note || (account ? `${account.name}${account.mail ? ` (${account.mail})` : ''}로 로그인돼 있어요.`
    : ready ? '로그인 전이에요. 로그인을 누르세요.' : '두 ID를 적고 로그인을 누르세요.');
}
$('ms-login').onclick = async () => {
  $('settings-error').textContent = '';
  if ($('ms-login').dataset.waiting) {
    await seop.msCancel();
    return;
  }
  try {
    await seop.saveSettings({ msTenant: $('set-ms-tenant').value, msClient: $('set-ms-client').value });
  } catch (err) {
    $('settings-error').textContent = err.message;
    return;
  }
  $('ms-login').dataset.waiting = '1';
  paintMs('브라우저에서 회사 계정으로 로그인해 주세요. 권한 동의 화면이 나오면 내용을 읽고 수락하면 돼요. "관리자 승인 필요"가 나오면 승인 요청은 누르지 말고 여기서 그만두세요.');
  let note = '';
  try {
    const me = await seop.msLogin();
    toast(`Microsoft에 ${me.name}(으)로 로그인했어요`);
  } catch (err) {
    note = err.message;
  }
  delete $('ms-login').dataset.waiting;
  await refresh();
  paintMs(note);
};
$('ms-logout').onclick = async () => {
  $('settings-error').textContent = '';
  try { await seop.msLogout(); await refresh(); paintMs(); toast('Microsoft에서 로그아웃했어요'); } catch (err) { $('settings-error').textContent = err.message; }
};
/** 포테이너 연결 상태 한 줄 */
/** 주소와 토큰으로 잇는 사내 도구(포테이너, 깃 서버)의 설정 칸 */
function toolLink({ name, field, address, hint, connect, forget, open, cleared }) {
  const token = $(`${field}-token`);
  const paint = (note) => {
    const { ready } = S[name];
    $(`${name}-connect`).textContent = ready ? '새 토큰으로 연결' : '연결';
    $(`${name}-forget`).hidden = !ready;
    $(`open-${name}`).hidden = !S.settings[address];
    token.placeholder = ready ? '저장돼 있어요. 바꿀 때만 넣으세요' : hint;
    $(`${name}-link`).textContent = note || (ready ? '연결돼 있어요.' : `${S.settings.company[address] ? '토큰만 넣고' : '주소와 토큰을 적고'} 연결을 누르세요.`);
  };
  /** 토큰을 확인하고 저장한다. 맞지 않으면 저장하지 않고 이유를 던진다. */
  const join = async () => {
    const note = await connect($(field).value, token.value);
    token.value = '';
    await refresh();
    $(field).value = S.settings.own[address];
    return note;
  };
  $(`${name}-connect`).onclick = async () => {
    $('settings-error').textContent = '';
    $(`${name}-connect`).disabled = true;
    $(`${name}-link`).textContent = '확인하고 있어요.';
    let note;
    try { note = await join(); } catch (err) { note = err.message; }
    $(`${name}-connect`).disabled = false;
    paint(note);
  };
  $(`${name}-forget`).onclick = async () => {
    await forget();
    await refresh();
    paint(`연결을 끊고 이 PC에 저장한 토큰을 지웠어요. ${cleared}`);
  };
  $(`open-${name}`).onclick = async () => {
    try { await open(); } catch (err) { $('settings-error').textContent = err.message; }
  };
  return { paint, join, typed: () => Boolean(token.value.trim()) };
}
const serverLink = toolLink({
  name: 'server', field: 'set-portainer', address: 'portainerUrl', hint: 'ptr_로 시작하는 값',
  connect: async (url, token) => {
    const names = await seop.serverConnect(url, token);
    return names.length ? `연결됐어요. 왼쪽 메뉴에 서버가 생겼어요. 볼 수 있는 서버: ${names.join(', ')}` : '연결됐지만 이 계정으로 볼 수 있는 도커 서버가 없어요. 포테이너 권한을 확인해 주세요.';
  },
  forget: async () => { await seop.serverForget(); Object.assign(srv, { servers: null, at: 0, error: '' }); },
  open: () => seop.openServer(),
  cleared: '포테이너의 Access tokens에서도 지우면 완전히 못 쓰게 돼요.',
});
const gitLink = toolLink({
  name: 'git', field: 'set-git', address: 'gitUrl', hint: '토큰을 붙여넣으세요',
  connect: async (url, token) => {
    const count = await seop.gitConnect(url, token);
    resetRepos();
    return count ? `연결됐어요. 왼쪽 메뉴에 깃이 생겼어요. 볼 수 있는 저장소: ${count}개` : '연결됐지만 이 계정으로 볼 수 있는 저장소가 없어요. 깃 서버 권한을 확인해 주세요.';
  },
  forget: async () => { await seop.gitForget(); resetRepos(); },
  open: () => seop.gitOpen(),
  cleared: '깃 서버의 설정 > 어플리케이션에서도 지우면 완전히 못 쓰게 돼요.',
});
$('test-remind').onclick = async () => {
  const out = await seop.testReminder().catch(() => 'off');
  $('remind-help').textContent = out === 'off'
    ? `알림을 띄우지 못했어요. ${OS.noteHelp}`
    : `알림을 보냈어요. 화면에 안 보이면 ${OS.noteHelp}`;
};
$('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settings-error').textContent = [workStart, workEnd, lunchStart, lunchEnd, halfAt].map((f) => f.problem()).find(Boolean) || '';
  if ($('settings-error').textContent) return;
  const patch = {
    workStart: workStart.value, workEnd: workEnd.value,
    lunchStart: lunchStart.value, lunchEnd: lunchEnd.value, halfAt: halfAt.value, look: $('set-look').value,
    practice: $('set-practice').checked, daouUrl: $('set-url').value, genUrl: $('set-gen').value, llmUrl: $('set-llm').value, leaveSubmit: $('set-leave').value, openAtLogin: $('set-login').checked, remind: Number($('set-remind').value), seal: $('set-seal').value,
    msTenant: $('set-ms-tenant').value, msClient: $('set-ms-client').value, msWatch: $('set-ms-watch').checked, portainerUrl: $('set-portainer').value, gitUrl: $('set-git').value, devWatch: $('set-dev-watch').checked,
  };
  if (!$('set-model').disabled) patch.model = $('set-model').value;
  try {
    await seop.saveSettings(patch);
    for (const link of [serverLink, gitLink]) if (link.typed()) await link.join(); // 토큰을 넣고 연결 대신 저장을 눌러도 된다
    await fillSettings();
    toast('저장했어요');
  } catch (err) {
    $('settings-error').textContent = err.message;
  }
});

// ------------------------------------------------------------------ 새 버전

function showUpdate(found) {
  $('update').hidden = !found;
  if (found) $('update').title = found.notes.join('\n');
}
let sure = 0;
let tellLater = null;
$('update').onclick = async () => {
  try {
    const out = await seop.updateNow(Date.now() - sure < 8000);
    if (out === 'ask') {
      sure = Date.now();
      toast('지금 하던 일이 끊겨요. 한 번 더 누르면 다시 시작해요.');
    } else toast('새 버전으로 다시 시작해요');
  } catch (err) { toast(err.message); }
};
$('check-update').onclick = async () => {
  $('check-update').disabled = true;
  try {
    const found = await seop.checkUpdate();
    showUpdate(found);
    toast(found ? `새 버전이 있어요: ${found.notes[0]}` : '지금이 가장 새 버전이에요');
  } catch (err) { toast(err.message); }
  $('check-update').disabled = false;
};
seop.onUpdate(showUpdate);
seop.version().then(({ date, hash, news, hidden, packaged }) => {
  $('version').textContent = `${shortDate(date)} 버전 (${hash})`;
  $('check-update').hidden = !!packaged; // exe로 받은 앱은 새 exe를 다시 받아야 한다
  if (!news.length) return;
  const tell = () => toast(`새 버전으로 바꿨어요: ${news[0]}${news.length > 1 ? ` 외 ${news.length - 1}개` : ''}`);
  // 트레이에서 조용히 켜졌으면 창을 처음 열 때 알린다.
  if (hidden) tellLater = tell;
  else tell();
}).catch(() => { $('version').textContent = ''; });

// -------------------------------------------------------------------- 시작

seop.onDaouReady(() => { toast('다우오피스에 로그인했어요'); document.dispatchEvent(new Event('daou-ready')); });
seop.onFollowed(({ slips, outside, daou, changed }) => {
  Object.assign(S, { slips, outside, daou });
  if (changed) paint();
  else paintFollowed();
});
seop.onInbox(({ what, watch, items }) => {
  S.ms.watch = watch;
  if (items) S.inbox = items;
  if (what === 'items') paintInbox();
  else if (pageNow() === 'inbox') $('inbox-state').textContent = watchText();
});
seop.onOpenInbox((id) => showInboxItem(id));
seop.onOpenPage((page) => openPage(page));
seop.onSlipsChanged(() => { document.dispatchEvent(new Event('leave-sent')); refresh(); });
seop.onFocusInput(() => {
  tellLater?.();
  tellLater = null;
  $('input').focus();
  refresh();
});
setInterval(() => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (today !== S.today) refresh();
  else { look(); if (pageNow() === 'home') scene.draw(); }
}, 30000);

$('input').placeholder = HINT;
grow();
refresh().then(loadTalk).catch((err) => toast(err.message)).then(() => $('input').focus());
