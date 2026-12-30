'use strict';
/**
 * 다우오피스에 있는 내 예약과 휴가를 따라간다.
 * 직접 잡은 것은 달력으로 가져오고, SeopAI로 신청한 것은 옮겨지거나 취소되거나 결재된 대로 기록을 고친다.
 * 읽는 방법(read)은 live.js가 준다. 여기서는 읽은 것과 가진 것을 견주기만 한다.
 */
const when = require('../../shared/when');
const timeoff = require('../../shared/timeoff');

const KEEP_DAYS = 365; // 지난 일정을 달력에 남겨 두는 기간
const FULL = 10; // 휴가 목록은 열 개까지만 온다. 꽉 찼으면 없어진 것인지 잘린 것인지 알 수 없다
const pad = (n) => String(n).padStart(2, '0');
function local(value) {
  const d = new Date(value);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** 예약에 적은 목적. 칸 이름은 오지 않아서 인원수와 내부/외부 구분을 빼고 남은 글을 쓴다. */
const titleOf = (detail) => (detail?.properties || []).map((p) => String(p.content || '').replace(/\s+/g, ' ').trim())
  .filter((t) => t && !/^\d+\s*명?$/.test(t) && !/^(내부|외부)\s*(손님)?\s*(미팅|회의)?$/.test(t)).pop() || '';

function toRoom(row, title, allday) {
  const from = local(row.reservedStartTime);
  const to = local(row.reservedEndTime);
  return {
    id: String(row.id), roomId: `${row.assetId}:${row.itemId}`, room: row.itemName || row.assetName || '', title,
    date: from.date, endDate: local(Date.parse(row.reservedEndTime) - 1).date,
    start: allday ? '' : from.time, end: allday ? '' : to.time,
  };
}
const sameTime = (a, b) => ['roomId', 'date', 'endDate', 'start', 'end'].every((k) => a[k] === b[k]);

/**
 * 예약을 맞춘다. 목록에서 안 보이는 예약은 그 예약을 직접 물어봐서 없다고 할 때만 취소된 것으로 본다.
 * @param before 지난번에 가져온 예약
 * @returns { kept: { rooms }, patches: [[신청 기록 id, 고칠 것]] }
 */
async function rooms({ slips, before, today, now, read }) {
  const rows = await read.rooms();
  if (!Array.isArray(rows)) throw new Error('다우오피스 예약 목록을 읽지 못했어요.');
  const found = [];
  for (const row of rows.filter((r) => !r.useRental && r.reservedStartTime && r.reservedEndTime).slice(0, 100)) {
    const known = before.rooms.find((r) => r.id === String(row.id));
    const plain = toRoom(row, known?.title || '', known ? !known.start : false);
    if (known?.title && sameTime(known, plain) && plain.date !== today) { found.push(known); continue; }
    const detail = await read.room(plain.roomId, plain.id).catch(() => null);
    found.push(detail ? toRoom(row, titleOf(detail), detail.allday) : plain);
  }

  const started = (r) => Date.parse(`${r.date}T${r.start || '00:00'}:00`) <= now;
  const gone = (r, id) => read.room(r.roomId, id).then(() => false, (err) => err.status === 404);
  const patches = [];
  for (const s of slips.filter((x) => x.type === 'room' && x.fields.roomId)) {
    const f = s.fields;
    const mine = found.find((r) => (s.reservationId ? r.id === s.reservationId
      : ['unsure', 'done'].includes(s.status) && r.roomId === f.roomId && r.date === f.date && r.start === f.start && r.end === f.end));
    if (mine && !s.reservationId) patches.push([s.id, { status: 'booked', reservationId: mine.id }]);
    if (s.status !== 'booked' || !s.reservationId) continue;
    if (mine) {
      const next = { roomId: mine.roomId, room: mine.room, date: mine.date, start: mine.start || '00:00', end: mine.end || '23:59', title: mine.title || f.title };
      if (Object.keys(next).some((k) => next[k] !== f[k])) patches.push([s.id, { fields: { ...f, ...next } }]);
    } else if (!started(f) && await gone(f, s.reservationId)) patches.push([s.id, { status: 'cancelled' }]);
  }

  // 이미 시작한 예약은 목록에서 빠지는 게 정상이라 달력에 남겨 둔다
  const old = when.addDays(today, -KEEP_DAYS);
  const kept = [];
  for (const r of before.rooms.filter((b) => b.endDate >= old && !found.some((x) => x.id === b.id))) {
    if (started(r) || !(await gone(r, r.id))) kept.push(r);
  }
  return { kept: { rooms: [...kept, ...found] }, patches, news: [] };
}

const STATUS = { INPROGRESS: 'sent', APPROVAL: 'approved' }; // 그 밖의 값은 결재 문서를 보고 판단한다
function toLeave(e, work) {
  const title = String(e.title || '휴가').trim();
  const dates = e.dateList?.length ? e.dateList : [];
  for (let d = e.startDate; !e.dateList?.length && d <= e.endDate && dates.length < 60; d = when.addDays(d, 1)) dates.push({ date: d });
  return {
    id: String(e.approvalDocsId || `${title} ${e.startDate}`), docId: String(e.approvalDocsId || ''), kind: title,
    date: e.startDate, endDate: e.endDate, status: STATUS[e.approvalStatusType] || 'unknown',
    days: dates.map((d) => {
      if (!d.startedAt || !d.endedAt) return { date: d.date, start: '', end: '', name: title };
      const [start, end] = [local(d.startedAt).time, local(d.endedAt).time];
      return { date: d.date, start, end, name: timeoff.nameOf(title, timeoff.spanOf(start, end, work), start, end, work) };
    }),
  };
}
/** 신청 기록과 같은 모양으로 */
const fieldsOf = (l) => ({ date: l.date, endDate: l.endDate, start: l.days.length === 1 ? l.days[0].start : '', end: l.days.length === 1 ? l.days[0].end : '', type: l.days[0]?.name || l.kind });

/**
 * 휴가를 맞추고, 새로 승인되거나 반려된 것을 찾는다.
 * @returns { kept: { leaves }, patches, news: [{ state: 'approved' | 'returned', fields, note }] }
 */
async function leaves({ slips, before, work, today, read }) {
  const { coming, past } = await read.leaves();
  const found = [...coming, ...past].filter((e) => !/RETURN|REJECT|CANCEL(L?ED)?$/.test(e.approvalStatusType)).map((e) => toLeave(e, work));
  const listed = (docId) => found.find((l) => l.docId && l.docId === docId);
  const stateOf = async (docId) => {
    if (listed(docId)?.status === 'approved') return { state: 'approved', note: '' };
    return read.doc(docId).catch((err) => ({ state: err.status === 404 ? 'cancelled' : null, note: '' }));
  };
  const patches = [];
  const news = [];
  const tell = ({ state, note }, fields) => { if (['approved', 'returned'].includes(state)) news.push({ state, note, fields }); };

  const mine = slips.filter((s) => s.type === 'leave');
  for (const s of mine.filter((x) => x.docId && ['sent', 'handed', 'unsure'].includes(x.status)).slice(0, 30)) {
    const now = await stateOf(s.docId);
    if (!now.state || now.state === s.status) continue;
    patches.push([s.id, { status: now.state, ...(now.note && { note: now.note }) }]);
    tell(now, s.fields);
  }
  // 문서 번호 없이 사람이 마무리한 신청(병가 등)은 같은 날 같은 종류의 휴가와 잇는다
  const owned = new Set(mine.map((s) => s.docId));
  for (const s of mine.filter((x) => !x.docId && ['handed', 'unsure', 'done'].includes(x.status))) {
    const same = found.find((l) => l.docId && !owned.has(l.docId) && l.kind === s.fields.kind && l.date === s.fields.date && l.endDate === s.fields.endDate);
    if (!same) continue;
    owned.add(same.docId);
    patches.push([s.id, { docId: same.docId, status: same.status === 'approved' ? 'approved' : 'sent' }]);
  }

  const whole = coming.length < FULL;
  // 승인된 휴가가 목록에 있다가 사라졌으면 다우오피스에서 취소한 것이다
  for (const s of mine.filter((x) => x.status === 'approved' && x.docId && x.fields.endDate >= today)) {
    if (whole && !listed(s.docId) && before.leaves.some((l) => l.docId === s.docId)) patches.push([s.id, { status: 'cancelled' }]);
  }

  const old = when.addDays(today, -KEEP_DAYS);
  const kept = [];
  for (const l of before.leaves) {
    const here = found.find((x) => x.id === l.id);
    const waiting = l.status === 'sent' && l.docId && !owned.has(l.docId) && here?.status !== 'sent';
    const now = waiting ? await stateOf(l.docId) : { state: null };
    if (waiting) tell(now, fieldsOf(l));
    if (here || l.endDate < old) continue;
    if (l.endDate < today || !whole || (waiting && [null, 'sent'].includes(now.state))) kept.push(l);
  }
  return { kept: { leaves: [...kept, ...found] }, patches, news };
}

/** 신청 기록이 이미 달력에 보여 주는 것은 뺀다. */
function rest({ rooms: r, leaves: l }, slips) {
  return {
    rooms: r.filter((x) => !slips.some((s) => s.status === 'booked' && s.reservationId === x.id)),
    leaves: l.filter((x) => !x.docId || !slips.some((s) => s.docId === x.docId)),
  };
}

module.exports = { rooms, leaves, rest, titleOf, local };
