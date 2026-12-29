'use strict';
/* 회의록: 마이크 소리를 글자로 받아 적고, 몇 분마다 정리한다. 소리는 저장하지 않는다. */

const MEET = {
  state: null, // { model, installed, downloading, size, current, list }
  open: null, // 보고 있는 회의. 받아 적는 중이면 open.live가 있다
  mic: null, // { stop, track }
  sent: 0, // 보낸 소리 길이(0.1초 단위). 회의 시간 시계
  early: null, // 회의를 만드는 동안 들어온 소리. 첫 마디가 빠지지 않게 모아 뒀다가 보낸다
  level: 0,
  answers: [],
  confirmRemove: 0,
  pick: '', // 고른 음성 모델
  progress: {}, // 받는 중인 모델: 받은 비율
};
const CHUNK = 1600;
const RATE = 16000;

const clock = (s) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
const minutes = (s) => (s < 60 ? '1분 안' : `${Math.round(s / 60)}분`);
const isLive = () => Boolean(MEET.open?.live);
/** 아직 말하는 중인 문장. 끊기면 확정 문장으로 바뀐다. */
const setPartial = (text) => $('meet-partial').replaceChildren(...(text ? [el('time', { textContent: '…' }), el('span', { textContent: text })] : []));

// ------------------------------------------------------------------ 마이크

/** 마이크를 열고 0.1초마다 onChunk(Float32Array, 16kHz)를 부른다. */
async function openMic(deviceId, onChunk) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1,
      // 통화용 처리는 끈다. 멀리 앉은 사람의 말을 잡음으로 보고 지우거나, 스피커로 나오는 상대방 말을 지운다
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true,
    },
  });
  const ctx = new AudioContext({ sampleRate: RATE });
  const source = ctx.createMediaStreamSource(stream);
  const mute = ctx.createGain();
  mute.gain.value = 0; // 스피커로는 내보내지 않는다
  let node;
  try {
    await ctx.audioWorklet.addModule('js/mic-worklet.js');
    node = new AudioWorkletNode(ctx, 'mic-tap');
    node.port.onmessage = (e) => onChunk(e.data);
  } catch {
    // 오디오 전용 스레드를 못 쓰면 예전 방식으로 받는다
    node = ctx.createScriptProcessor(4096, 1, 1);
    let buf = new Float32Array(CHUNK);
    let n = 0;
    node.onaudioprocess = (e) => {
      for (const v of e.inputBuffer.getChannelData(0)) {
        buf[n] = v;
        n += 1;
        if (n === CHUNK) { onChunk(buf); buf = new Float32Array(CHUNK); n = 0; }
      }
    };
  }
  source.connect(node).connect(mute).connect(ctx.destination);
  const [track] = stream.getAudioTracks();
  return {
    track,
    async stop() {
      for (const t of stream.getTracks()) t.stop();
      try { await ctx.close(); } catch { /* 이미 닫혔다 */ }
    },
  };
}

/** 소리 크기 막대 */
function hear(chunk) {
  let sum = 0;
  for (let i = 0; i < chunk.length; i += 8) sum += chunk[i] * chunk[i];
  const db = 20 * Math.log10(Math.sqrt(sum / (chunk.length / 8)) + 1e-6);
  const now = Math.min(1, Math.max(0, (db + 60) / 50));
  MEET.level = Math.max(now, MEET.level * 0.8);
  $('meet-level').style.width = `${Math.round(MEET.level * 100)}%`;
}

function send(chunk) {
  seop.meetAudio(chunk);
  MEET.sent += 1;
}
function onSound(chunk) {
  if (MEET.early) {
    MEET.early.push(chunk);
    hear(chunk);
    return;
  }
  if (!isLive() || MEET.open.live.paused || MEET.open.live.stopping) {
    hear(new Float32Array(CHUNK));
    return;
  }
  hear(chunk);
  send(chunk);
  if (MEET.sent % 10 === 0) $('meet-clock').textContent = clock((MEET.sent * CHUNK) / RATE);
}

async function micOn() {
  if (!(await seop.meetMic())) throw Object.assign(new Error('mic'), { name: 'SystemDenied' }); // Mac은 시스템 허락이 먼저다
  const id = $('meet-mic').value;
  MEET.mic = await openMic(id, onSound);
  MEET.mic.track.addEventListener('ended', () => {
    MEET.mic = null;
    $('meet-error').textContent = '마이크 연결이 끊겼어요. 마이크를 다시 꽂고 "마이크 다시 켜기"를 누르거나, 끝내기를 눌러 여기까지 정리하세요.';
    paintBar();
  });
  try { localStorage.setItem('meet-mic', id); } catch { /* 기억 못 해도 된다 */ }
}
async function micOff() {
  const mic = MEET.mic;
  MEET.mic = null;
  await mic?.stop();
  MEET.level = 0;
  $('meet-level').style.width = '0%';
}

const micError = (err) => {
  if (err?.name === 'NotAllowedError') return `마이크를 쓸 수 없어요. ${OS.micHelp}`;
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return '마이크를 찾지 못했어요. 마이크가 꽂혀 있는지 확인하고 목록에서 다시 골라 주세요.';
  if (err?.name === 'NotReadableError') return '다른 프로그램이 마이크를 쓰고 있어요. Teams 통화 같은 걸 끄고 다시 해 주세요.';
  if (err?.name === 'SystemDenied') return `마이크를 쓸 수 없어요. ${OS.micHelp}`;
  return `마이크를 열지 못했어요. ${err?.message || ''}`;
};

async function fillMics() {
  let list = [];
  try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* 목록 없이 기본 마이크 */ }
  let saved = '';
  try { saved = localStorage.getItem('meet-mic') || ''; } catch { /* 없음 */ }
  const was = $('meet-mic').value || saved;
  const options = list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => el('option', { value: d.deviceId, textContent: d.label || `마이크 ${i + 1}` }));
  $('meet-mic').replaceChildren(el('option', { value: '', textContent: '기본 마이크' }), ...options);
  if ([...$('meet-mic').options].some((o) => o.value === was)) $('meet-mic').value = was;
}

// ------------------------------------------------------------------ 그리기

async function loadMeet() {
  try {
    MEET.state = await seop.meetState();
  } catch (err) {
    $('meet-start-error').textContent = err.message;
    return;
  }
  if (!MEET.state.models.some((m) => m.id === MEET.pick)) MEET.pick = MEET.state.chosen;
  const cur = MEET.state.current;
  if (cur) MEET.open = cur;
  else if (MEET.open?.live) MEET.open = null; // 다른 곳에서 끝났다
  paintMeet();
}

function paintMeet() {
  const st = MEET.state;
  if (!st) return;
  $('meet-home').hidden = Boolean(MEET.open);
  $('meet-room').hidden = !MEET.open;
  $('meet-back').hidden = !MEET.open || isLive();
  $('page-meet').classList.toggle('in-room', Boolean(MEET.open));
  $('meet-dot').hidden = !st.current && !isLive();
  if (MEET.open) return paintRoom();
  fillMics();
  paintModels();
  return paintList();
}

const modelOf = (id) => MEET.state?.models.find((m) => m.id === id);
const modelName = (id) => MEET.state?.names?.[id] || modelOf(id)?.label || ''; // 지난 회의에는 이제 못 고르는 모델도 있다
const mb = (bytes) => `${Math.round(bytes / 1e6)}MB`;
const bar = (pct) => {
  const i = el('i');
  i.style.width = `${pct.toFixed(1)}%`;
  return i;
};

/** 음성 인식 모델 고르기. 안 받은 모델을 고르면 시작 버튼이 모델 받기로 바뀐다. */
function paintModels() {
  const st = MEET.state;
  $('meet-models').replaceChildren(...st.models.map((m) => {
    const pct = MEET.progress[m.id];
    const getting = m.downloading || pct != null;
    const state = m.ready ? '받아 둠' : getting ? `받는 중 ${Math.floor(pct || 0)}%` : `처음 한 번 ${mb(m.size)} 받기`;
    const input = el('input', { type: 'radio', name: 'meet-model', value: m.id, checked: m.id === MEET.pick });
    input.onchange = () => { MEET.pick = m.id; paintModels(); };
    return el('label', { className: `model-card${m.id === MEET.pick ? ' picked' : ''}${m.ready ? ' ready' : ''}` },
      input,
      el('span', { className: 'head' }, el('b', { textContent: m.label }), el('span', { className: 'state', textContent: state })),
      el('small', { textContent: m.about }),
      getting ? el('span', { className: 'meter wide' }, bar(pct || 0)) : null);
  }));
  const pick = modelOf(MEET.pick);
  const getting = pick && (pick.downloading || MEET.progress[pick.id] != null);
  $('meet-go-text').textContent = !pick ? '받아 적기 시작' : pick.ready ? '받아 적기 시작' : getting ? '모델 받는 중…' : `${pick.label} 받기 (${mb(pick.size)})`;
  $('meet-go').classList.toggle('getting', Boolean(pick && !pick.ready));
  $('meet-go').disabled = Boolean(getting) || !st.installed;
  if (!st.installed) $('meet-start-error').textContent = '음성 인식 부품이 아직 설치되지 않았어요. SeopAI를 끄고 SeopAI 폴더에서 npm install을 한 번 한 뒤 다시 켜 주세요.';
}

/** 고른 모델을 받는다. 받는 동안 다른 모델로 바꿔도 계속 받는다. */
async function getModel(id) {
  $('meet-start-error').textContent = '';
  MEET.progress[id] = 0;
  paintModels();
  try {
    MEET.state = await seop.meetModel(id);
    toast(`${modelName(id)}을 받았어요. 이제 받아 적을 수 있어요.`);
  } catch (err) {
    $('meet-start-error').textContent = err.message;
  }
  delete MEET.progress[id];
  if (!MEET.open) paintModels();
}

function paintList() {
  const list = MEET.state.list.filter((m) => m.status !== 'live');
  $('meet-list').replaceChildren(...(list.length ? list.map((m) => {
    const cut = m.status === 'cut';
    const row = el('li', { className: `meet-item${cut ? ' cut' : ''}` },
      el('button', { type: 'button', className: 'open', onclick: () => openMeeting(m.id) },
        el('b', { textContent: m.title }),
        el('span', { className: 'dim', textContent: [shortDate(m.date), m.seconds ? minutes(m.seconds) : '', `${m.count}문장`, modelName(m.model || 'base')].filter(Boolean).join(', ') }),
        cut ? el('span', { className: 'tag', textContent: '앱이 꺼져서 끊긴 회의' }) : null,
        m.notes?.summary?.[0] ? el('span', { className: 'first', textContent: m.notes.summary[0] }) : null));
    return row;
  }) : [el('li', { className: 'empty', textContent: '아직 받아 적은 회의가 없어요.' })]));
}

function paintBar() {
  const live = MEET.open?.live;
  $('meet-bar').hidden = !live;
  if (!live) return;
  const paused = live.paused;
  $('meet-rec').classList.toggle('paused', paused || !MEET.mic);
  $('meet-dot').classList.toggle('paused', paused);
  $('meet-pause').textContent = !MEET.mic ? '마이크 다시 켜기' : paused ? '이어서 받아 적기' : '일시정지';
  $('meet-pause').disabled = live.stopping;
  $('meet-stop').disabled = live.stopping;
  $('meet-stop').textContent = live.stopping ? '마무리하는 중…' : '끝내기';
  $('meet-bar-text').textContent = live.stopping ? '마지막 문장까지 받아 적고 전체를 정리하고 있어요.'
    : paused ? '일시정지했어요. 지금 하는 말은 받아 적지 않아요.'
      : !MEET.mic ? '마이크가 꺼져 있어요.'
        : live.rolling ? '지금까지 한 얘기를 정리하는 중이에요.' : '받아 적는 중';
  $('meet-clock').textContent = clock((MEET.sent * CHUNK) / RATE || live.seconds || 0);
}

/** 받아 적은 문장 한 줄. 남기고 싶지 않은 말은 지울 수 있다. */
function lineNode(l, i) {
  return el('li', {}, el('time', { textContent: clock(l.t) }), el('span', { textContent: l.text }),
    el('button', { type: 'button', className: 'drop', textContent: '지우기', title: '이 문장을 회의록에서 지워요', 'data-i': String(i) }));
}
const paintLines = () => $('meet-lines').replaceChildren(...MEET.open.lines.map(lineNode));

function paintRoom() {
  const m = MEET.open;
  paintBar();
  if (document.activeElement !== $('meet-name')) $('meet-name').value = m.title;
  $('meet-when').textContent = [longDate(m.date), !isLive() && m.seconds ? minutes(m.seconds) : '', modelName(m.model || 'base')].filter(Boolean).join(', ');
  paintLines();
  if (!isLive()) setPartial('');
  $('meet-quiet').textContent = m.lines.length || isLive() ? '' : '받아 적은 문장이 없어요.';
  $('meet-tools').hidden = isLive();
  $('meet-roll').hidden = !isLive();
  $('meet-roll').disabled = Boolean(m.live?.rolling || m.live?.stopping);
  paintNotes();
  paintAnswers();
  if (isLive()) scrollLog(true);
}

function paintNotes() {
  const m = MEET.open;
  const n = m.notes;
  const box = $('meet-notes');
  $('meet-notes-at').textContent = n?.at ? `${new Date(n.at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })} 기준` : '';
  if (!n) {
    box.replaceChildren(el('p', { className: 'empty', textContent: isLive()
      ? '3분마다 지금까지 한 얘기를 정리해요. 바로 보려면 지금 정리를 누르세요.'
      : m.status === 'cut' ? '앱이 꺼져서 정리하지 못했어요. 처음부터 다시 정리를 누르면 여기까지 받아 적은 걸로 정리해요.' : '정리한 내용이 없어요.' }));
    return;
  }
  const part = (title, items) => (items.length ? el('section', {}, el('h3', { textContent: title }), el('ul', { className: 'dots' }, ...items.map((t) => el('li', { textContent: t })))) : null);
  const added = new Set(n.added || []);
  const picks = n.todos.map((t, i) => {
    const done = added.has(t.task);
    const due = whenText(t) || t.dueText;
    return el('label', { className: done ? 'added' : '' },
      el('input', { type: 'checkbox', className: 'tick', checked: !done, disabled: done, value: String(i) }),
      el('span', {}, t.task, el('small', { textContent: [t.who, due, done ? '할 일에 넣었어요' : ''].filter(Boolean).join(', ') })));
  });
  const todoPart = n.todos.length ? el('section', { className: 'todos' },
    el('h3', { textContent: '할 일' }), ...picks,
    picks.some((p) => !p.classList.contains('added')) ? el('button', { type: 'button', className: 'go', textContent: '고른 것 할 일에 넣기', onclick: addMeetTodos }) : null) : null;
  const how = n.engine === 'rule' ? '모델이 꺼져 있어서 정하는 말과 부탁하는 말만 골라 뒀어요.'
    : n.engine === 'failed' ? '모델이 답하지 않아서 정하는 말과 부탁하는 말만 골라 뒀어요.'
      : n.by ? `정리한 모델: ${n.by.model} (${n.by.server ? '사내 서버' : '이 PC'})` : '';
  const warn = m.live?.dirty ? '지운 문장은 끝낼 때 정리에서도 빠져요.'
    : n.stale ? '지운 문장이 정리에 남아 있을 수 있어요. 아래의 처음부터 다시 정리를 눌러 주세요.' : '';
  box.replaceChildren(...[
    warn ? el('p', { className: 'warn', textContent: warn }) : null,
    how ? el('p', { className: 'dim', textContent: how }) : null,
    part('요약', n.summary),
    part('정한 것', n.decisions),
    todoPart,
    n.next ? el('section', {}, el('h3', { textContent: '다음 일정' }), el('p', { textContent: n.next })) : null,
    !n.summary.length && !n.decisions.length && !n.todos.length && !n.next ? el('p', { className: 'empty', textContent: '아직 정리할 만한 얘기가 없어요.' }) : null,
  ].filter(Boolean));
}

function paintAnswers() {
  $('meet-answers').replaceChildren(...MEET.answers.map((a) => el('li', {},
    el('b', { textContent: a.q }),
    el('p', { className: a.wait ? 'dim' : a.bad ? 'error' : '', textContent: a.wait ? '기록을 찾아보는 중…' : a.a }))));
}

/** 맨 아래를 보고 있을 때만 따라 내려간다. 위로 올려 읽는 중이면 그대로 둔다. */
function scrollLog(force) {
  const log = $('meet-log');
  if (force || log.scrollHeight - log.scrollTop - log.clientHeight < 120) log.scrollTop = log.scrollHeight;
}

// ------------------------------------------------------------------ 할 일

async function openMeeting(id) {
  try {
    MEET.open = await seop.meetGet(id);
    if (!MEET.open) throw new Error('없는 회의예요.');
    MEET.answers = [];
    MEET.confirmRemove = 0;
    $('meet-error').textContent = '';
    paintMeet();
    $('meet-log').scrollTop = 0;
  } catch (err) {
    toast(err.message);
  }
}

async function startMeeting(event) {
  event.preventDefault();
  const pick = modelOf(MEET.pick);
  if (pick && !pick.ready) {
    getModel(pick.id);
    return;
  }
  $('meet-start-error').textContent = '';
  $('meet-go').disabled = true;
  $('meet-go-text').textContent = '모델 여는 중…';
  try {
    MEET.early = [];
    MEET.sent = 0;
    try {
      await micOn(); // 마이크부터 열어 본다. 안 되면 회의를 만들지 않는다
    } catch (err) {
      throw new Error(micError(err));
    }
    try {
      MEET.open = await seop.meetStart($('meet-title').value, MEET.pick);
    } catch (err) {
      await micOff();
      throw err;
    }
    const early = MEET.early;
    MEET.early = null;
    early.forEach(send);
    MEET.answers = [];
    $('meet-title').value = '';
    $('meet-error').textContent = '';
    setPartial('');
    await loadMeet();
  } catch (err) {
    MEET.early = null;
    $('meet-start-error').textContent = err.message;
  } finally {
    $('meet-go').disabled = false;
    if (!MEET.open) paintModels();
    else $('meet-go-text').textContent = '받아 적기 시작';
  }
}

async function pauseMeeting() {
  $('meet-error').textContent = '';
  if (!MEET.mic) {
    try { await micOn(); } catch (err) { $('meet-error').textContent = micError(err); }
    paintBar();
    return;
  }
  try {
    MEET.open.live = await seop.meetPause(!MEET.open.live.paused);
    if (MEET.open.live.paused) setPartial('');
    paintBar();
  } catch (err) {
    $('meet-error').textContent = err.message;
  }
}

async function stopMeeting() {
  $('meet-error').textContent = '';
  MEET.open.live = { ...MEET.open.live, stopping: true };
  paintBar();
  await new Promise((ok) => { setTimeout(ok, 300); }); // 마이크에 남은 마지막 0.3초까지 보낸다
  await micOff();
  try {
    const done = await seop.meetStop();
    setPartial('');
    MEET.open = done;
    MEET.sent = 0;
    await loadMeet();
    toast('회의록을 저장했어요');
  } catch (err) {
    $('meet-error').textContent = err.message;
    await loadMeet();
  }
}

async function addMeetTodos() {
  const picks = [...$('meet-notes').querySelectorAll('.todos input:checked:enabled')].map((i) => Number(i.value));
  if (!picks.length) return;
  try {
    const { todos, meeting } = await seop.meetTodos(MEET.open.id, picks);
    S.todos = todos;
    MEET.open = isLive() ? { ...MEET.open, notes: meeting.notes } : meeting;
    paintNotes();
    paint();
    toast(`할 일 ${picks.length}개를 넣었어요`);
  } catch (err) {
    $('meet-error').textContent = err.message;
  }
}

/** 붙여 넣기 좋은 회의록 글 */
function minutesText(m) {
  const n = m.notes;
  const out = [m.title, [longDate(m.date), m.seconds ? minutes(m.seconds) : ''].filter(Boolean).join(', '), ''];
  const list = (title, items) => { if (items?.length) out.push(title, ...items.map((t) => `- ${t}`), ''); };
  if (n) {
    list('요약', n.summary);
    list('정한 것', n.decisions);
    list('할 일', n.todos.map((t) => [t.task, [t.who, whenText(t) || t.dueText].filter(Boolean).join(', ')].filter(Boolean).join(' / ')));
    if (n.next) out.push('다음 일정', n.next, '');
  }
  out.push('받아 적은 말 (음성 인식이라 틀린 글자가 있을 수 있어요)', ...m.lines.map((l) => `[${clock(l.t)}] ${l.text}`));
  return out.join('\n');
}

$('meet-start').addEventListener('submit', startMeeting);
$('meet-pause').title = OS.trayPause;
$('meet-lines').addEventListener('click', async (event) => {
  const btn = event.target.closest('.drop');
  if (!btn || !MEET.open) return;
  const i = Number(btn.dataset.i);
  const line = MEET.open.lines[i];
  if (!line) return;
  btn.disabled = true;
  try {
    const next = await seop.meetRemoveLine(MEET.open.id, i, line.text);
    MEET.open = isLive() ? { ...MEET.open, lines: next.lines, live: next.live || MEET.open.live } : next;
    paintLines();
    paintNotes();
    toast('문장을 지웠어요');
  } catch (err) {
    btn.disabled = false;
    $('meet-error').textContent = err.message;
  }
});
$('meet-pause').onclick = pauseMeeting;
$('meet-stop').onclick = stopMeeting;
$('meet-back').onclick = async () => { MEET.open = null; MEET.answers = []; await loadMeet(); };
$('meet-roll').onclick = async () => {
  $('meet-error').textContent = '';
  try { await seop.meetRoll(); } catch (err) { $('meet-error').textContent = err.message; }
};
$('meet-copy').onclick = async () => { await seop.copyText(minutesText(MEET.open)); toast('회의록을 복사했어요. 메일이나 Teams에 붙여 넣으세요.'); };
$('meet-redo').onclick = async () => {
  $('meet-error').textContent = '';
  $('meet-redo').disabled = true;
  $('meet-redo').textContent = '정리하는 중…';
  try {
    MEET.open = await seop.meetRedo(MEET.open.id);
    paintRoom();
  } catch (err) {
    $('meet-error').textContent = err.message;
  } finally {
    $('meet-redo').disabled = false;
    $('meet-redo').textContent = '처음부터 다시 정리';
  }
};
$('meet-remove').onclick = async () => {
  if (Date.now() - MEET.confirmRemove > 4000) {
    MEET.confirmRemove = Date.now();
    $('meet-remove').textContent = '한 번 더 누르면 지워요';
    setTimeout(() => { $('meet-remove').textContent = '지우기'; }, 4000);
    return;
  }
  try {
    await seop.meetRemove(MEET.open.id);
    MEET.open = null;
    await loadMeet();
    toast('회의록을 지웠어요');
  } catch (err) {
    $('meet-error').textContent = err.message;
  }
};
$('meet-name').addEventListener('change', async () => {
  try { MEET.open = { ...MEET.open, title: (await seop.meetRename(MEET.open.id, $('meet-name').value)).title }; } catch (err) { $('meet-error').textContent = err.message; }
});
$('meet-ask').addEventListener('submit', async (event) => {
  event.preventDefault();
  const q = $('meet-q').value.trim();
  if (!q) return;
  const a = { q, a: '', wait: true };
  MEET.answers.unshift(a);
  MEET.answers.length = Math.min(MEET.answers.length, 5);
  $('meet-q').value = '';
  paintAnswers();
  try {
    a.a = await seop.meetAsk(MEET.open.id, q);
  } catch (err) {
    a.a = err.message;
    a.bad = true;
  }
  a.wait = false;
  paintAnswers();
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (!MEET.open) fillMics(); });

seop.onMeet((e) => {
  if (e.type === 'model') {
    MEET.progress[e.model] = e.total ? Math.min(100, (e.got / e.total) * 100) : 0;
    if (!MEET.open && MEET.state) paintModels();
    return;
  }
  const m = MEET.open;
  // 받아 적는 중인 회의에만 반영한다. 끝낸 뒤 늦게 도착한 알림이 회의를 되살리지 않게 한다.
  const mine = Boolean(m?.live && e.live && m.id === e.live.id);
  if (mine) m.live = e.live;
  if (e.type === 'partial' && mine) {
    setPartial(e.text);
    scrollLog();
  } else if (e.type === 'line' && mine) {
    m.lines.push(e.line);
    $('meet-lines').append(lineNode(e.line, m.lines.length - 1));
    $('meet-quiet').textContent = '';
    scrollLog();
  } else if (e.type === 'state' && mine && e.live.paused) {
    setPartial(''); // 트레이 메뉴로 멈췄을 때도 말하던 문장을 지운다
  } else if (e.type === 'notes' && mine) {
    m.notes = e.notes;
    paintNotes();
  } else if (e.type === 'error') {
    $('meet-error').textContent = e.message;
  }
  if (mine) {
    paintBar();
    $('meet-roll').disabled = Boolean(m.live.rolling || m.live.stopping);
  }
});
