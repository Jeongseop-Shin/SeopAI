'use strict';
/**
 * Microsoft Graph에서 내 Teams 1:1 채팅과 받은 메일을 읽고, Teams 1:1 채팅을 보낸다.
 * 쓰는 권한: User.Read, Chat.Read, Mail.Read, ChatMessage.Send, Mail.Send (모두 "위임됨", 즉 로그인한 나로서)
 */
const BASE = () => process.env.SEOPAI_GRAPH_URL || 'https://graph.microsoft.com/v1.0';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** 채팅 번호를 주소에 넣기 전에 모양을 확인한다. 이상한 글자로 다른 주소를 부르지 못하게 한다. */
function chatPath(id) {
  if (!/^[\w:@.\-]{5,300}$/.test(String(id))) throw new Error('채팅 번호가 이상해요.');
  return `/chats/${id}`;
}
const q = (s) => encodeURIComponent(s);
function mailPath(id) {
  if (!/^[\w=+\-/]{1,500}$/.test(String(id))) throw new Error('메일 번호가 이상해요.');
  return `/me/messages/${encodeURIComponent(id)}`;
}
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** @param getToken ({ fresh }) => 출입증. 로그인이 필요하면 err.login이 붙은 오류를 던진다. */
function createGraph(getToken) {
  async function call(where, { method = 'GET', body, prefer } = {}) {
    const url = where.startsWith('/') ? BASE() + where : where;
    if (!url.startsWith(BASE())) throw new Error('Graph 밖의 주소는 부르지 않아요.');
    let fresh = false;
    for (let tries = 0; tries < 3; tries += 1) {
      const token = await getToken({ fresh });
      let res;
      try {
        res = await fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(prefer ? { prefer } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(20000),
        });
      } catch (err) {
        // 보내기는 실제로 나갔는지 모르니 따로 알린다.
        throw Object.assign(new Error('Microsoft에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'), { offline: true, unsure: method !== 'GET', cause: err });
      }
      if (res.status === 401 && !fresh) {
        fresh = true;
        continue;
      }
      if (res.status === 429 || res.status === 503) {
        const wait = Math.min(Number(res.headers.get('retry-after')) || 2, 10);
        if (tries < 2) {
          await sleep(wait * 1000);
          continue;
        }
      }
      const out = res.status === 204 ? {} : await res.json().catch(() => ({}));
      if (res.ok) return out;
      if (res.status === 401) throw Object.assign(new Error('Microsoft 로그인이 풀렸어요. 설정 > Microsoft 365에서 다시 로그인해 주세요.'), { login: true });
      if (res.status === 403) throw Object.assign(new Error('Microsoft가 거절했어요. 이 기능의 권한에 동의하지 않았거나 회사에서 막아 둔 것 같아요.'), { status: 403 });
      throw Object.assign(new Error(`Microsoft가 오류로 답했어요 (${res.status}). ${String(out.error?.message || '').slice(0, 120)}`.trim()), { status: res.status });
    }
    throw new Error('Microsoft가 너무 바쁘다고 해요. 조금 뒤에 다시 해 주세요.');
  }

  /** 다음 쪽(@odata.nextLink)까지 따라가며 max개까지 모은다. */
  async function list(where, max, opts) {
    const out = [];
    let next = where;
    while (next && out.length < max) {
      const page = await call(next, opts);
      out.push(...(page.value || []));
      next = page['@odata.nextLink'] || null;
    }
    return out.slice(0, max);
  }

  return {
    me: async () => {
      const m = await call('/me?$select=id,displayName,mail,userPrincipalName');
      return { id: m.id, name: m.displayName || '', mail: (m.mail || m.userPrincipalName || '').toLowerCase() };
    },
    /** 내 1:1 채팅과 상대. 그룹 채팅, 회의 채팅은 뺀다. */
    async people(meId) {
      const chats = await list('/me/chats?$expand=members&$top=50', 300);
      return chats.filter((c) => c.chatType === 'oneOnOne').map((c) => {
        const other = (c.members || []).find((m) => m.userId && m.userId !== meId) || {};
        return { chatId: c.id, name: other.displayName || '이름 없음', email: (other.email || '').toLowerCase(), userId: other.userId || '' };
      }).filter((p) => p.userId);
    },
    /**
     * 채팅마다 마지막 메시지 시각. 최근 것부터. 메시지 내용은 읽지 않아서 자주 불러도 가볍다.
     * 정렬해서 달라는 요청을 못 받아 주면 목록을 받아 직접 정렬한다.
     */
    async recent() {
      const shape = (c) => ({ id: c.id, chatType: c.chatType, last: c.lastMessagePreview?.createdDateTime || null });
      try {
        const page = await call(`/chats?$expand=lastMessagePreview&$orderby=${q('lastMessagePreview/createdDateTime desc')}&$top=50`);
        return (page.value || []).map(shape);
      } catch (err) {
        if (err.login || err.offline) throw err;
        const all = await list('/me/chats?$expand=lastMessagePreview&$top=50', 200);
        return all.map(shape).sort((a, b) => (Date.parse(b.last) || 0) - (Date.parse(a.last) || 0));
      }
    },
    /** since(ISO) 뒤로 바뀐 메시지 */
    messages: async (chatId, since) => list(`${chatPath(chatId)}/messages?$top=50&$orderby=${q('lastModifiedDateTime desc')}&$filter=${q(`lastModifiedDateTime gt ${since}`)}`, 150),
    /** 받은편지함에서 since(ISO) 뒤로 온 메일. 본문은 글자로, 답장에 딸린 옛 메일은 빼고(uniqueBody) 받는다. */
    mails: async (since) => list(
      `/me/mailFolders/inbox/messages?$filter=${q(`receivedDateTime ge ${since}`)}&$orderby=${q('receivedDateTime desc')}&$top=25&$select=id,subject,from,receivedDateTime,uniqueBody,bodyPreview,webLink`,
      50,
      { prefer: 'outlook.body-content-type="text"' },
    ),
    /** 받은 메일에 답장한다. 원문은 Outlook이 아래에 붙여 준다. */
    replyMail: async (mailId, text) => call(`${mailPath(mailId)}/reply`, {
      method: 'POST',
      body: { comment: toHtml(text) },
    }),
    /** 새 메일을 보낸다. 보낸 편지함에 남긴다. */
    async sendMail({ to, subject, text }) {
      if (!EMAIL.test(String(to))) throw new Error('받는 사람 메일 주소가 이상해요.');
      return call('/me/sendMail', {
        method: 'POST',
        body: {
          message: { subject: String(subject), body: { contentType: 'HTML', content: toHtml(text) }, toRecipients: [{ emailAddress: { address: to } }] },
          saveToSentItems: true,
        },
      });
    },
    /** 1:1 채팅에 글을 보낸다. 줄바꿈은 그대로 살린다. */
    send: async (chatId, text) => call(`${chatPath(chatId)}/messages`, {
      method: 'POST',
      body: { body: { contentType: 'html', content: toHtml(text) } },
    }),
  };
}

function toHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
    .replace(/\r?\n/g, '<br>');
}

module.exports = { createGraph, toHtml, chatPath, mailPath };
