'use strict';
/**
 * Graph에서 받은 채팅과 메일을 "메시지 정리"에 넣을 글로 바꾼다.
 * 내가 보낸 것, 시스템 알림, 지운 메시지는 뺀다.
 */
const LIMIT = 6000; // 한 건에서 모델에 넘기는 글자 수

const ENTITY = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
/** Teams 메시지 HTML을 글자로. 줄바꿈은 살리고 나머지 태그는 지운다. */
function plain(html) {
  return String(html || '')
    .replace(/<emoji[^>]*\balt="([^"]*)"[^>]*>(?:<\/emoji>)?/gi, '$1')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, '\n')
    .replace(/<attachment\b[^>]*>(?:<\/attachment>)?/gi, ' [첨부] ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, name) => {
      if (/^#x/i.test(name)) return String.fromCodePoint(parseInt(name.slice(2), 16));
      if (/^#\d/.test(name) && name !== '#39') return String.fromCodePoint(Number(name.slice(1)));
      return ENTITY[name.toLowerCase()] ?? m;
    })
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 이 PC 시간대의 날짜(YYYY-MM-DD) */
function localDate(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const after = (iso, since) => Date.parse(iso) > Date.parse(since);

/**
 * 한 1:1 채팅에서 since 뒤로 상대가 보낸 글을 하나로 묶는다. 없으면 null
 * @param me { id }
 */
function chatSource(messages, me, since, person) {
  const theirs = messages
    .filter((m) => m.messageType === 'message' && !m.deletedDateTime && m.from?.user?.id && m.from.user.id !== me.id
      && after(m.createdDateTime, since))
    .sort((a, b) => Date.parse(a.createdDateTime) - Date.parse(b.createdDateTime))
    .map((m) => ({ id: m.id, key: m.from.user.id, at: m.createdDateTime, who: m.from.user.displayName || person?.name || '상대', text: plain(m.body?.content) }))
    .filter((m) => m.text);
  if (!theirs.length) return null;
  const last = theirs[theirs.length - 1];
  const text = theirs.map((m) => `${m.text}`).join('\n').slice(-LIMIT);
  return { kind: 'teams', who: person?.name || last.who, date: localDate(last.at), at: last.at, count: theirs.length, text, messages: theirs };
}

/** 답장 메일 아래에 딸려 온 옛 메일을 자른다. uniqueBody가 없을 때를 위한 것이다. */
function cutQuote(text) {
  const marks = [/\n-{2,}\s*(?:Original Message|원본 메시지)\s*-{2,}/i, /\n_{8,}\s*\n/, /\n(?:보낸 사람|From)\s*:.*\n(?:보낸 날짜|날짜|Sent|Date)\s*:/i];
  let end = text.length;
  for (const mark of marks) {
    const at = text.search(mark);
    if (at > 0 && at < end) end = at;
  }
  return text.slice(0, end).trim();
}

/** 받은 메일 한 통. 내가 보낸 것은 null. @param me { mail } */
function mailSource(mail, me) {
  const from = mail.from?.emailAddress || {};
  if (!from.address || (me.mail && from.address.toLowerCase() === me.mail)) return null;
  const body = cutQuote(plain(mail.uniqueBody?.content || mail.bodyPreview || ''));
  const subject = String(mail.subject || '').trim();
  const who = from.name || from.address;
  const text = `제목: ${subject}\n\n${body}`.slice(0, LIMIT);
  return {
    kind: 'mail',
    who,
    address: from.address.toLowerCase(),
    title: subject || '(제목 없음)',
    date: localDate(mail.receivedDateTime),
    at: mail.receivedDateTime,
    count: 1,
    text,
    messages: [{ id: mail.id, key: from.address.toLowerCase(), at: mail.receivedDateTime, who, text }],
  };
}

module.exports = { plain, chatSource, mailSource, cutQuote, localDate };
