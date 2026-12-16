'use strict';
/**
 * 다우오피스 예약 화면 안에서 실행되는 코드.
 *
 * 사람이 하는 순서 그대로 움직인다: 날짜 넘기기, 시간표 누르기, 양식 채우기, 확인.
 * 이 함수들은 글자로 바뀌어 화면에 들어가므로 바깥 변수를 쓰면 안 된다.
 *
 * 화면 구조 (2026-12 기준)
 *   #datePickerBtn 보고 있는 날짜, #prev #next 하루씩 넘기기
 *   [data-matrix-row][data-row-key=회의실번호] 회의실 한 줄, [data-column-key] 30분 칸
 *   .go_popup 예약 양식. #startDate #startTime #endDate #endTime, tr[data-type=attribute] 추가 항목
 */

/** 예약 양식을 채우고 확인을 누른다. 확인을 누르기 전에 문제가 생기면 { before: 이유 }를 준다. */
async function submitBooking(job) {
  const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const until = async (find, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
      const found = find();
      if (found) return found;
    }
    return null;
  };
  const one = (q) => document.querySelector(q);
  const rowQ = `[data-matrix-row][data-row-key="${job.itemId}"]`;
  const shown = () => (one('#datePickerBtn')?.textContent || '').trim().slice(0, 10);

  if (!(await until(() => shown() && one(rowQ), 15000))) return { before: '예약 시간표를 찾지 못했어요' };
  for (let i = 0; i < 120 && shown() !== job.date; i += 1) {
    const was = shown();
    one(was < job.date ? '#next' : '#prev').click();
    if (!(await until(() => shown() && shown() !== was, 8000))) return { before: '날짜를 넘기지 못했어요' };
  }
  if (shown() !== job.date) return { before: '너무 먼 날짜예요' };
  await sleep(700); // 날짜를 바꾼 뒤 예약 목록이 다시 그려질 때까지

  // 화면은 누른 좌표 아래의 칸을 찾는다. 다른 것에 가려지지 않은 칸을 하나 고른다. 시간은 양식에서 다시 적는다.
  const row = await until(() => one(rowQ), 5000);
  if (!row) return { before: '회의실을 시간표에서 찾지 못했어요' };
  row.scrollIntoView({ block: 'center' });
  const box = row.getBoundingClientRect();
  const y = box.top + box.height / 2;
  const body = row.closest('[data-matrix-body]') || row.parentElement;
  let x = null;
  body.style.display = 'none';
  for (let i = 1; i < 48 && x === null; i += 1) {
    const at = box.left + (box.width * i) / 48 + 2;
    if (document.elementFromPoint(at, y)?.closest('[data-column-key]')) x = at;
  }
  body.style.display = '';
  if (x === null) return { before: '시간표를 누를 수 없었어요' };
  for (const type of ['mousedown', 'mouseup']) {
    row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0, clientX: x, clientY: y }));
  }
  const form = await until(() => one('.go_popup #startDate')?.closest('.go_popup'), 8000);
  if (!form) return { before: '예약 양식이 열리지 않았어요' };
  await until(() => form.querySelector('tr[data-type="attribute"]'), 2000);

  const put = (input, value) => {
    input.value = value;
    for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
  };
  const close = () => [...form.querySelectorAll('.btn_minor_s')].find((b) => b.textContent.trim() === '취소')?.click();
  put(form.querySelector('#startTime'), job.start);
  put(form.querySelector('#endTime'), job.end);
  for (const tr of form.querySelectorAll('tr[data-type="attribute"]')) {
    const label = tr.querySelector('th')?.textContent.trim() || '';
    const value = /인원/.test(label) ? String(job.people)
      : /내부|외부/.test(label) ? job.visit
        : /내용|목적|제목|회의명/.test(label) ? job.title : null;
    if (value === null) { close(); return { before: `모르는 필수 항목이 있어요: ${label}` }; }
    put(tr.querySelector('input.txt, input, textarea'), value);
  }
  await sleep(300);

  // 누르기 직전에 양식에 적힌 값이 요청과 같은지 다시 본다.
  const read = (id) => form.querySelector(id).value;
  if (read('#startDate') !== job.date || read('#endDate') !== job.date || read('#startTime') !== job.start || read('#endTime') !== job.end) {
    close();
    return { before: '날짜나 시간이 양식에 제대로 들어가지 않았어요' };
  }
  const ok = [...form.querySelectorAll('.btn_major_s')].find((b) => b.textContent.trim() === '확인');
  if (!ok) { close(); return { before: '확인 버튼을 찾지 못했어요' }; }
  ok.click();
  const gone = await until(() => !form.isConnected || !form.offsetParent, 8000);
  return { submitted: true, closed: Boolean(gone) };
}

/** 예약 첫 화면의 "내 예약" 목록에서 이 예약 하나만 취소한다. */
async function cancelBooking(id) {
  const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const until = async (find, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
      const found = find();
      if (found) return found;
    }
    return null;
  };
  const row = await until(() => document.querySelector(`tr[data-reservationid="${id}"]`), 15000);
  if (!row) return { before: '내 예약 목록에서 찾지 못했어요' };
  if (row.dataset.recurrence === 'true') return { before: '반복 예약은 여기서 취소할 수 없어요' };
  const button = row.querySelector('[data-btntype="reservationCancel"]');
  if (!button) return { before: '취소 버튼을 찾지 못했어요' };
  button.click();
  const ok = await until(() => [...document.querySelectorAll('.go_popup .btn_major_s')].find((b) => b.offsetParent), 5000);
  if (!ok) return { before: '취소 확인 창이 열리지 않았어요' };
  ok.click();
  await sleep(1200);
  return { submitted: true };
}

module.exports = { submitBooking, cancelBooking };
