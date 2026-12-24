// Push: the lines the assistant says to you (morning brief, reminders, change news) can also go to
// your phone. One exit, send-only: a Telegram bot of your own writes to your own chat.
//
//   push.send({ id, text }) -> { sent: true } | { sent: false, reason }
//
// Off by default. The bot token is a secret (secrets/telegram.key or TELEGRAM_API_KEY); the chat id
// is a setting. The ledger records only that a line was sent or why not — never the text or token.

export const TELEGRAM_SECRET = 'telegram';
const TIMEOUT_MS = 10000;
const TOKEN_RE = /^\d{3,}:[A-Za-z0-9_-]{20,}$/;
const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const TEXT_MAX = 4000; // Telegram takes up to 4096 characters per message

// The window says each reason in the person's language (catalog key per reason; status as a param).
export function reasonKey(reason) {
  const fixed = {
    off: 'push.reason.off',
    'no token': 'push.reason.no_token',
    'token does not look like a bot token': 'push.reason.bad_token',
    'no chat id': 'push.reason.no_chat',
    'chat id does not look like one': 'push.reason.bad_chat',
    empty: 'push.reason.empty',
    'no answer in time': 'push.reason.timeout',
    'cannot reach Telegram': 'push.reason.unreachable',
    'Telegram refused the token': 'push.reason.token_refused',
    'Telegram refused the chat (start a chat with the bot first)': 'push.reason.chat_refused',
  };
  if (fixed[reason]) return { key: fixed[reason] };
  const m = /^Telegram answered (\d+)$/.exec(String(reason));
  return m ? { key: 'push.reason.http', params: { status: m[1] } } : { key: 'push.reason.other', params: { reason: String(reason).slice(0, 120) } };
}

export function createPush({ settings, token, fetchImpl, ledger }) {
  async function send(note, { record = true } = {}) {
    const done = (out) => {
      if (record) ledger.append(out.sent ? 'push.sent' : 'push.not_sent', { to: 'telegram', ...(note.id !== undefined ? { note: note.id } : {}), ...(out.reason ? { reason: out.reason } : {}) });
      return out;
    };
    if (!settings.get('core.push.telegram')) return { sent: false, reason: 'off' }; // off: nothing to record
    const key = String(token() || '').trim();
    const chat = String(settings.get('core.push.telegram_chat_id') || '').trim();
    if (!key) return done({ sent: false, reason: 'no token' });
    if (!TOKEN_RE.test(key)) return done({ sent: false, reason: 'token does not look like a bot token' });
    if (!CHAT_RE.test(chat)) return done({ sent: false, reason: chat ? 'chat id does not look like one' : 'no chat id' });
    const text = String(note.text || '').slice(0, TEXT_MAX);
    if (!text.trim()) return done({ sent: false, reason: 'empty' });
    let r;
    try {
      r = await fetchImpl(`https://api.telegram.org/bot${key}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const why = e && e.name === 'TimeoutError' ? 'no answer in time' : 'cannot reach Telegram';
      return done({ sent: false, reason: why });
    }
    if (r.status === 401 || r.status === 404) return done({ sent: false, reason: 'Telegram refused the token' });
    if (r.status === 400 || r.status === 403) return done({ sent: false, reason: 'Telegram refused the chat (start a chat with the bot first)' });
    if (!r.ok) return done({ sent: false, reason: `Telegram answered ${r.status}` });
    return done({ sent: true });
  }
  return { send };
}
