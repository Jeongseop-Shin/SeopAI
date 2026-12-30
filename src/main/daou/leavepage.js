'use strict';
/**
 * 다우오피스 휴가 화면과 결재 문서 안에서 실행되는 코드.
 *
 * 사람이 하는 순서 그대로 움직인다.
 *   writeLeave   휴가 신청 창을 채우고 결재 상신을 눌러 결재 문서를 만든다. 아직 아무에게도 가지 않는다.
 *   fillLine     만들어진 문서에 결재선을 넣는다. 이 화면 안에서만 바뀐다.
 *   requestLeave 결재요청을 누른다. 이때 결재할 사람에게 간다.
 * 이 함수들은 글자로 바뀌어 화면에 들어가므로 바깥 변수를 쓰면 안 된다.
 *
 * 화면 구조 (2026-12 기준)
 *   휴가 신청 창  [role=dialog]. 종류 select, .datepicker_tit 달, td button.day 날짜,
 *                 li[data-accrual-date] 고른 날마다 한 줄 (select[aria-label=단위], 시작 시간과 종료 시간 버튼)
 *   결재 문서     #act_edit_apprflow 결재 정보, #act_draft 결재요청 (위아래에 하나씩 있다)
 *   결재 정보 창  .layer_approval_line. .activity_group[data-index] 결재 칸, tr.appr-activity[data-userid] 사람,
 *                 .member[data-org-member-node-id] 조직도 검색 결과
 */

/** @returns 문서 주소 { url }. 만들지 못했으면 { before: 이유 } */
async function writeLeave(job) {
  const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const until = async (find, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
      const found = find();
      if (found) return found;
    }
    return null;
  };
  const seen = (n) => Boolean(n && n.getClientRects().length);
  const put = (node, value) => {
    const proto = { SELECT: HTMLSelectElement, TEXTAREA: HTMLTextAreaElement }[node.tagName] || HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(node, value);
    node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const button = (root, text) => [...root.querySelectorAll('button')].find((b) => seen(b) && b.textContent.trim() === text);

  const open = await until(() => button(document.querySelector('main') || document, '휴가 신청'), 15000);
  if (!open) return { before: '휴가 신청 버튼을 찾지 못했어요' };
  open.click();
  const box = await until(() => [...document.querySelectorAll('[role=dialog]')].find((d) => /휴가유형/.test(d.textContent)), 10000);
  if (!box) return { before: '휴가 신청 창이 열리지 않았어요' };
  const stop = (before) => { button(box, '취소')?.click(); return { before }; };

  const kind = () => box.querySelector('select');
  if (!(await until(() => [...(kind()?.options || [])].some((o) => o.value === job.typeId), 8000))) return stop('휴가 종류를 찾지 못했어요');
  if (kind().value !== job.typeId) put(kind(), job.typeId);
  if (!(await until(() => kind().value === job.typeId && box.querySelector('td button.day'), 8000))) return stop('달력이 열리지 않았어요');
  await sleep(900); // 종류를 바꾼 뒤 남은 휴가와 단위를 다시 읽는 동안

  const picked = () => [...box.querySelectorAll('li[data-accrual-date]')].map((n) => n.dataset.accrualDate).sort();
  const line = (date) => box.querySelector(`li[data-accrual-date="${date}"]`);
  if (picked().length) return stop('이미 골라진 날짜가 있어요');
  const month = () => {
    const m = (box.querySelector('.datepicker_tit')?.textContent || '').match(/(\d{4})년\s*(\d{1,2})월/);
    return m ? Number(m[1]) * 12 + Number(m[2]) : 0;
  };
  for (const date of job.days) {
    const [y, m, d] = date.split('-').map(Number);
    for (let i = 0; i < 24 && month() !== y * 12 + m; i += 1) {
      const was = month();
      const arrows = box.querySelectorAll('.datepicker_header button');
      if (!was || arrows.length < 2) return stop('달력을 넘기지 못했어요');
      arrows[was < y * 12 + m ? arrows.length - 1 : 0].click();
      if (!(await until(() => month() !== was, 4000))) return stop('달력을 넘기지 못했어요');
      await sleep(500);
    }
    const cell = [...box.querySelectorAll('td button.day')].find((b) => b.textContent.trim() === String(d));
    if (!cell || cell.disabled) return stop(`${date}은 고를 수 없는 날이에요`);
    cell.click();
    if (!(await until(() => line(date), 4000))) return stop(`${date}을 고르지 못했어요`);
  }

  const clock = (date, label) => line(date).querySelector(`button[aria-label="${label}"]`);
  const pickTime = async (date, label, time) => {
    if (clock(date, label)?.textContent.trim() === time) return true;
    clock(date, label)?.click();
    const option = await until(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => seen(o) && o.textContent.trim() === time), 3000);
    if (!option) return false;
    option.click();
    return Boolean(await until(() => clock(date, label)?.textContent.trim() === time, 3000));
  };
  if (job.unit !== 'ALL_DAY') {
    for (const date of job.days) {
      const unit = () => line(date)?.querySelector('select[aria-label="단위"]');
      if (![...(unit()?.options || [])].some((o) => o.value === job.unit)) return stop('이 휴가는 시간을 나눠 낼 수 없어요');
      put(unit(), job.unit);
      if (!(await until(() => unit()?.value === job.unit && clock(date, '시작 시간'), 4000))) return stop('반차로 바꾸지 못했어요');
      await sleep(400);
      if (!(await pickTime(date, '시작 시간', job.start)) || !(await pickTime(date, '종료 시간', job.end))) {
        return stop(`${job.start}~${job.end}을 고르지 못했어요. 30분 단위로만 고를 수 있어요`);
      }
      await sleep(400);
    }
  }
  if (job.reason) {
    const area = box.querySelector('textarea');
    if (!area) return stop('사유 칸을 찾지 못했어요');
    put(area, job.reason);
  }
  await sleep(700);

  // 누르기 직전에 적힌 값이 요청과 같은지 다시 본다.
  const right = JSON.stringify(picked()) === JSON.stringify([...job.days].sort())
    && kind().value === job.typeId
    && (!job.reason || box.querySelector('textarea').value === job.reason)
    && job.days.every((date) => line(date).querySelector('select[aria-label="단위"]')?.value === job.unit
      && (job.unit === 'ALL_DAY' || (clock(date, '시작 시간').textContent.trim() === job.start && clock(date, '종료 시간').textContent.trim() === job.end)));
  if (!right) return stop('날짜나 시간이 신청 창에 제대로 들어가지 않았어요');
  const total = (box.querySelector('.summary_total')?.textContent || '').trim();
  if (total !== job.total) return stop(`다우오피스는 ${total || '0일'}, SeopAI는 ${job.total}로 계산했어요. 설정의 출퇴근과 점심 시간을 확인해 주세요`);
  const send = button(box, '결재 상신');
  if (!send || send.disabled) return stop('결재 상신 버튼을 누를 수 없어요');

  // 화면은 만든 문서를 새 창으로 연다. 창을 띄우는 대신 주소만 받는다.
  const lines = () => new Set(box.innerText.split('\n').map((t) => t.trim()).filter(Boolean));
  const before = lines();
  let url = '';
  window.open = (to) => { url = String(to || ''); return { closed: false, focus() {}, close() {} }; };
  send.click();
  await until(() => url || [...lines()].some((t) => !before.has(t)), 20000);
  if (!url) await until(() => url, 5000); // 누른 직후에 잠깐 바뀌는 글자일 수 있다
  if (url) return { url };
  const said = [...lines()].filter((t) => !before.has(t)).join(' ').slice(0, 150);
  return stop(said ? `다우오피스: ${said}` : '결재 문서가 만들어지지 않았어요');
}

/** @returns { ready: true } 결재요청만 남은 상태. 아니면 { stop: 이유 } */
async function fillLine(job) {
  const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const until = async (find, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
      const found = find();
      if (found) return found;
    }
    return null;
  };
  const seen = (n) => Boolean(n && n.getClientRects().length);
  const shown = (q) => [...document.querySelectorAll(q)].find(seen);
  // 조직도는 click만으로는 선택되지 않아서 누르고 떼는 과정까지 보낸다.
  const press = (node) => {
    node.scrollIntoView({ block: 'nearest' });
    const r = node.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const pointer = { ...at, pointerId: 1, isPrimary: true };
    node.dispatchEvent(new PointerEvent('pointerdown', pointer));
    node.dispatchEvent(new MouseEvent('mousedown', at));
    node.dispatchEvent(new PointerEvent('pointerup', pointer));
    node.dispatchEvent(new MouseEvent('mouseup', at));
    node.dispatchEvent(new MouseEvent('click', at));
  };

  if (!(await until(() => shown('#act_draft') && shown('#act_edit_apprflow'), 20000))) return { stop: '결재 문서가 열리지 않았어요' };
  await sleep(800);
  shown('#act_edit_apprflow').click();
  const box = await until(() => document.querySelector('.layer_approval_line'), 8000);
  const group = () => box?.querySelector(`.activity_group[data-index="${job.group}"]`);
  if (!box || !(await until(() => group()?.querySelector('.add_activity'), 8000))) return { stop: '결재 정보 창이 열리지 않았어요' };
  const foot = (text, kind) => [...box.querySelectorAll(kind)].find((b) => b.textContent.trim() === text);
  const stop = (reason) => { foot('취소', '.btn_minor_s')?.click(); return { stop: reason }; };
  const rows = () => [...group().querySelectorAll('tr.appr-activity')];
  const ids = () => rows().map((r) => r.dataset.userid).join(' ');
  const want = job.people.map((p) => p.userId).join(' ');

  if (ids() !== want) {
    if (rows().length) return stop('문서에 다른 결재선이 이미 들어 있어요');
    const search = await until(() => [...box.querySelectorAll('.sidetab-item input[type=search]')].find(seen), 8000);
    if (!search) return stop('조직도를 찾지 못했어요');
    await sleep(1000);
    for (const who of job.people) {
      const count = rows().length;
      search.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, who.loginId);
      search.dispatchEvent(new Event('input', { bubbles: true }));
      for (const type of ['keydown', 'keyup']) search.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', keyCode: 13, bubbles: true }));
      const member = await until(() => [...box.querySelectorAll(`.member[data-org-member-node-id="${who.userId}"]`)].find(seen), 8000);
      if (!member) return stop(`조직도에서 ${who.name}님을 찾지 못했어요`);
      press(member);
      await until(() => member.classList.contains('active'), 1500);
      press(group().querySelector('.add_activity'));
      if (!(await until(() => rows().length === count + 1, 4000)) || rows()[count].dataset.userid !== who.userId) return stop(`${who.name}님을 결재선에 넣지 못했어요`);
      await sleep(300);
    }
  }
  // 결재, 합의 같은 역할도 지난 문서와 맞춘다.
  for (const [i, who] of job.people.entries()) {
    const role = rows()[i].querySelector('select');
    if (!role || role.value === who.type) continue;
    role.value = who.type;
    role.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(300);
  }
  if (ids() !== want || rows().some((r, i) => (r.querySelector('select')?.value ?? job.people[i].type) !== job.people[i].type)) return stop('결재선이 지난 휴가와 다르게 들어갔어요');
  const ok = foot('확인', '.btn_major_s');
  if (!ok) return stop('결재 정보 창의 확인 버튼을 찾지 못했어요');
  ok.click();
  if (!(await until(() => !box.isConnected || !seen(box), 8000))) return stop('결재선을 저장하지 못했어요');

  // 문서에 이름과 날짜가 실제로 보이는지 확인한다. 화면에 안 보이는 글자는 세지 않는다.
  const text = () => {
    const docs = [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch { return null; } })].filter(Boolean);
    return docs.map((d) => `${d.body?.innerText || ''} ${[...d.querySelectorAll('input, textarea')].map((n) => n.value).join(' ')}`).join(' ');
  };
  if (!(await until(() => job.people.every((p) => text().includes(p.name)), 8000))) return { stop: '문서에서 결재선을 확인하지 못했어요' };
  if (!(await until(() => text().includes(job.days[0]), 4000))) return { stop: '문서에서 휴가 날짜를 확인하지 못했어요' };
  return { ready: true };
}

/** 결재요청을 누른다. @returns { pressed: true, said } 또는 누르지 못했으면 { stop: 이유 } */
async function requestLeave() {
  const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const until = async (find, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
      const found = find();
      if (found) return found;
    }
    return null;
  };
  const seen = (n) => Boolean(n && n.getClientRects().length);
  const popup = () => [...document.querySelectorAll('.go_popup')].filter(seen).at(-1);
  const send = [...document.querySelectorAll('#act_draft')].find(seen);
  if (!send) return { stop: '결재요청 버튼을 찾지 못했어요' };
  send.click();
  const box = await until(popup, 10000);
  if (!box) return { stop: '결재요청 확인 창이 열리지 않았어요' };
  await sleep(400);
  const ok = [...box.querySelectorAll('.btn_major_s')].find((b) => b.textContent.trim() === '결재요청');
  if (!ok) return { stop: `다우오피스가 물어보는 게 있어요: ${box.innerText.replace(/\s+/g, ' ').trim().slice(0, 100)}` };
  if (seen(box.querySelector('#apprPassword, input[type=password]'))) return { stop: '결재 비밀번호가 필요해요' };
  ok.click();
  await until(() => !box.isConnected || !seen(box), 15000);
  return { pressed: true };
}

module.exports = { writeLeave, fillLine, requestLeave };
