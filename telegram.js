'use strict';
/**
 * QUEEN AKUMA — Telegram pairing bot (runs next to manager.js, own pm2 process).
 *
 *   /start, /menu        menu with the bot image
 *   /pair 55xxxx         get a WhatsApp pairing code (with a "copy" button)
 *   /delpair 55xxxx      remove a bot (only the Telegram user who paired it, or a TG admin)
 *   /runtime 55xxxx      status + connected time of one bot
 *   /alive               days online, active sessions
 *   /donate              donation in Telegram Stars (50/100/500/1000/2500/custom)
 *   /chatid              (in a group) shows the group id for TG_GROUP_ID
 *
 * Before /pair the user must follow the channel and join the group.
 *
 * .env:
 *   TG_BOT_TOKEN=123:abc            (from @BotFather)
 *   TG_CHANNEL=@inconnuboysensei    (the bot must be ADMIN of the channel)
 *   TG_GROUP_ID=-100xxxxxxxxxx      (the bot must be a member of the group; get it with /chatid)
 *   TG_GROUP_LINK=https://t.me/+dn30FfcvafY3N2Zh
 *   TG_ADMINS=123456789,987654321   (optional: Telegram user ids allowed to /delpair anything)
 *   TG_MAX_PAIRS=3                  (optional: bots per Telegram user)
 * Start: pm2 start telegram.js --name akuma-telegram
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.TG_BOT_TOKEN || '';
if (!TOKEN) { console.error('TG_BOT_TOKEN missing in .env'); process.exit(1); }
const API = `https://api.telegram.org/bot${TOKEN}/`;
const PANEL = `http://127.0.0.1:${process.env.PORT || 5000}`;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const CHANNEL = process.env.TG_CHANNEL || '@inconnuboysensei';
const CHANNEL_LINK = process.env.TG_CHANNEL_LINK || `https://t.me/${CHANNEL.replace(/^@/, '')}`;
const GROUP_ID = process.env.TG_GROUP_ID || '';
const GROUP_LINK = process.env.TG_GROUP_LINK || 'https://t.me/+dn30FfcvafY3N2Zh';
const ADMINS = String(process.env.TG_ADMINS || '').split(/[,\s]+/).filter(Boolean);
const MAX_PAIRS = parseInt(process.env.TG_MAX_PAIRS || '3', 10) || 3;
const VERSION = (() => { try { return require('./package.json').version; } catch (_) { return '1.0.0'; } })();
const IMAGE = path.join(__dirname, 'manager', 'bot.jpg');
const DATA = path.join(__dirname, 'data', 'telegram.json');

// ── small persistent state: who paired which number, first start date ──
let state = { since: Date.now(), owners: {}, photoId: null };
try { state = { ...state, ...JSON.parse(fs.readFileSync(DATA, 'utf8')) }; } catch (_) {}
const save = () => { try { fs.mkdirSync(path.dirname(DATA), { recursive: true }); fs.writeFileSync(DATA, JSON.stringify(state, null, 2)); } catch (_) {} };
save();

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clean = (n) => String(n || '').replace(/\D/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tg(method, body, isForm = false) {
  const r = await fetch(API + method, isForm
    ? { method: 'POST', body }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || `telegram ${method} failed`);
  return j.result;
}
const sendText = (chat, text, extra = {}) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

async function panel(pathname, opts = {}) {
  const headers = { 'content-type': 'application/json', ...(opts.headers || {}) };
  if (opts.admin) headers.authorization = 'Basic ' + Buffer.from('admin:' + ADMIN_PASSWORD).toString('base64');
  const r = await fetch(PANEL + pathname, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: AbortSignal.timeout(20000) });
  let body = {};
  try { body = await r.json(); } catch (_) {}
  return { status: r.status, body };
}
async function botInfo(n) {
  const r = await panel('/api/bots', { admin: true });
  return ((r.body && r.body.bots) || []).find((b) => b.number === n) || null;
}

function fmtDur(ms) {
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`, !d && `${s}s`].filter(Boolean).join(' ');
}

// ── must follow the channel + join the group ──
const OK_STATUS = new Set(['creator', 'administrator', 'member', 'restricted']);
async function isIn(chatId, userId) {
  if (!chatId) return true;
  try {
    const m = await tg('getChatMember', { chat_id: chatId, user_id: userId });
    return OK_STATUS.has(m.status) && (m.status !== 'restricted' || m.is_member);
  } catch (e) {
    console.log(`[tg] membership check failed for ${chatId}: ${e.message} (is the bot admin/member there?)`);
    return true; // misconfigured: do not block users
  }
}
async function mustJoin(chat, userId) {
  const [ch, gr] = await Promise.all([isIn(CHANNEL, userId), isIn(GROUP_ID, userId)]);
  if (ch && gr) return false;
  await sendText(chat,
    '🔒 <b>Before pairing</b>, please:\n\n' +
    `${ch ? '✅' : '❌'} Follow the channel\n${gr ? '✅' : '❌'} Join the group\n\nThen send your command again.`,
    { reply_markup: { inline_keyboard: [
      [{ text: '📢 Channel', url: CHANNEL_LINK }, { text: '👥 Group', url: GROUP_LINK }],
      [{ text: '✅ I joined', callback_data: 'joined' }],
    ] } });
  return true;
}

// ── commands ──
async function cmdMenu(chat, from) {
  const caption =
    '<b>👑 QUEEN AKUMA</b>\n\n' +
    '<b>Name:</b> QUEEN AKUMA\n' +
    '<b>Dev:</b> INCONNU BOY SENSEI\n' +
    `<b>Version:</b> ${esc(VERSION)}\n\n` +
    '<b>Commands</b>\n' +
    '/pair <code>55xxxxxxxxx</code> — get your WhatsApp code\n' +
    '/delpair <code>55xxxxxxxxx</code> — remove your bot\n' +
    '/runtime <code>55xxxxxxxxx</code> — bot runtime\n' +
    '/alive — bot status\n' +
    '/donate — support the bot ❤️\n' +
    '/menu — this menu\n\n' +
    `Hi ${esc(from.first_name || '')} 👋`;
  const reply_markup = { inline_keyboard: [[{ text: '📢 Channel', url: CHANNEL_LINK }, { text: '👥 Group', url: GROUP_LINK }]] };
  try {
    if (state.photoId) return await tg('sendPhoto', { chat_id: chat, photo: state.photoId, caption, parse_mode: 'HTML', reply_markup });
    const form = new FormData();
    form.append('chat_id', String(chat));
    form.append('caption', caption);
    form.append('parse_mode', 'HTML');
    form.append('reply_markup', JSON.stringify(reply_markup));
    form.append('photo', new Blob([fs.readFileSync(IMAGE)], { type: 'image/jpeg' }), 'bot.jpg');
    const msg = await tg('sendPhoto', form, true);
    const ph = msg.photo && msg.photo[msg.photo.length - 1];
    if (ph) { state.photoId = ph.file_id; save(); }
  } catch (e) {
    await sendText(chat, caption, { reply_markup });
  }
}

const pairing = new Set();
async function cmdPair(chat, from, arg) {
  const n = clean(arg);
  if (n.length < 10 || n.length > 15) return sendText(chat, '📌 Usage: /pair <code>55xxxxxxxxx</code>\n(country code + number, no + or spaces)');
  if (await mustJoin(chat, from.id)) return;
  const uid = String(from.id);
  const owner = state.owners[n];
  if (owner && owner !== uid && !ADMINS.includes(uid)) return sendText(chat, '❌ This number was paired by another Telegram account.');
  const mine = Object.values(state.owners).filter((o) => o === uid).length;
  if (!owner && mine >= MAX_PAIRS && !ADMINS.includes(uid)) return sendText(chat, `❌ Limit reached (${MAX_PAIRS} bots). Remove one with /delpair.`);
  if (pairing.has(n)) return sendText(chat, '⏳ A code is already being generated for this number…');
  pairing.add(n);
  try {
    const wait = await sendText(chat, `⏳ Generating the code for <code>${n}</code>…`);
    const r = await panel('/pair', { method: 'POST', body: { number: n }, headers: { 'x-forwarded-for': 'tg-' + uid } });
    if (!r.body || !r.body.ok) {
      return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: '❌ ' + esc((r.body && r.body.error) || 'Pairing failed, try again.'), parse_mode: 'HTML' });
    }
    state.owners[n] = uid; save();
    let code = null, status = '';
    for (let i = 0; i < 45 && !code; i++) {
      await sleep(2000);
      const s = await panel('/pair/status?number=' + n).catch(() => ({ body: {} }));
      status = (s.body && s.body.status) || '';
      if (s.body && s.body.code) code = s.body.code;
      if (status === 'connected') break;
    }
    if (status === 'connected' && !code) {
      return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: `✅ <code>${n}</code> is already connected.`, parse_mode: 'HTML' });
    }
    if (!code) {
      return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: '❌ No code received. Try /pair again in a minute.', parse_mode: 'HTML' });
    }
    await tg('editMessageText', {
      chat_id: chat, message_id: wait.message_id, parse_mode: 'HTML',
      text: `🔑 <b>Pairing code</b> for <code>${n}</code>:\n\n<code>${esc(code)}</code>\n\n` +
        'WhatsApp → ⋮ → <b>Linked devices</b> → <b>Link a device</b> → <b>Link with phone number</b>, then enter the code.\n' +
        '⏱ Valid for about 3 minutes.',
      reply_markup: { inline_keyboard: [[{ text: '📋 Copy code', copy_text: { text: code } }]] },
    });
  } catch (e) {
    console.log('[tg] pair error:', e.message);
    await sendText(chat, '❌ Server unreachable, try again later.');
  } finally { pairing.delete(n); }
}

async function cmdDelpair(chat, from, arg) {
  const n = clean(arg);
  if (!n) return sendText(chat, '📌 Usage: /delpair <code>55xxxxxxxxx</code>');
  const uid = String(from.id);
  if (state.owners[n] !== uid && !ADMINS.includes(uid)) return sendText(chat, '❌ Only the Telegram account that paired this number can remove it.');
  const r = await panel('/api/bots/' + n, { method: 'DELETE', admin: true }).catch(() => ({ status: 0, body: {} }));
  if (r.status === 200 || r.status === 404) {
    delete state.owners[n]; save();
    return sendText(chat, `✅ Bot <code>${n}</code> removed.\nAlso remove it in WhatsApp → Linked devices.`);
  }
  return sendText(chat, '❌ Could not remove it, try again later.');
}

async function cmdRuntime(chat, arg) {
  const n = clean(arg);
  if (!n) return sendText(chat, '📌 Usage: /runtime <code>55xxxxxxxxx</code>');
  const b = await botInfo(n).catch(() => null);
  if (!b) return sendText(chat, `❌ No bot for <code>${n}</code>.`);
  const on = b.status === 'connected';
  return sendText(chat,
    `🤖 <b>Bot</b> <code>${n}</code>\n\n` +
    `<b>Status:</b> ${on ? '🟢 online' : '🔴 ' + esc(b.status || 'offline')}\n` +
    (on && b.connectedSince ? `<b>Connected for:</b> ${fmtDur(Date.now() - b.connectedSince)}\n` : '') +
    (b.uptime ? `<b>Process uptime:</b> ${fmtDur(b.uptime)}\n` : ''));
}

async function cmdAlive(chat) {
  const st = await panel('/pair/stats').catch(() => ({ body: {} }));
  const days = Math.floor((Date.now() - state.since) / 86400000);
  return sendText(chat,
    '✅ <b>QUEEN AKUMA is alive!</b>\n\n' +
    `<b>Online since:</b> ${new Date(state.since).toISOString().slice(0, 10)} (${days} day${days === 1 ? '' : 's'})\n` +
    `<b>Telegram bot uptime:</b> ${fmtDur(process.uptime() * 1000)}\n` +
    (st.body && st.body.ok ? `<b>Active sessions:</b> ${st.body.active}/${st.body.linked}\n` : '') +
    `<b>Version:</b> ${esc(VERSION)}`);
}

// ── donations in Telegram Stars (XTR): no payment provider needed ──
const DONATE_AMOUNTS = [50, 100, 500, 1000, 2500];
const awaitingAmount = new Set();
let BOT_USERNAME = '';
async function cmdDonate(chat) {
  const rows = [
    DONATE_AMOUNTS.slice(0, 3).map((a) => ({ text: `⭐ ${a}`, callback_data: 'don:' + a })),
    [...DONATE_AMOUNTS.slice(3).map((a) => ({ text: `⭐ ${a}`, callback_data: 'don:' + a })), { text: '✏️ …', callback_data: 'don:custom' }],
  ];
  if (BOT_USERNAME) rows.push([{ text: '↗️ Share the bot', url: `https://t.me/share/url?url=${encodeURIComponent('https://t.me/' + BOT_USERNAME)}&text=${encodeURIComponent('QUEEN AKUMA — free WhatsApp bot')}` }]);
  return sendText(chat, '❤️ <b>Thank you for supporting the bot!</b>\n\nChoose how much you want to give:', { reply_markup: { inline_keyboard: rows } });
}
function sendInvoice(chat, amount) {
  return tg('sendInvoice', {
    chat_id: chat,
    title: 'Support QUEEN AKUMA',
    description: `Donation of ${amount} ⭐ to INCONNU BOY SENSEI — keeps the free bot online.`,
    payload: `donate:${amount}:${Date.now()}`,
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: 'Donation', amount }],
  });
}

async function onMessage(msg) {
  const uidMsg = String((msg.from || {}).id || '');
  if (msg.successful_payment) {
    const p = msg.successful_payment;
    console.log(`[tg] donation ${p.total_amount} ⭐ from ${uidMsg}`);
    awaitingAmount.delete(uidMsg);
    return sendText(msg.chat.id, `🎉 <b>Thank you!</b> You donated ${p.total_amount} ⭐ — it really helps keep QUEEN AKUMA free. ❤️`);
  }
  if (awaitingAmount.has(uidMsg) && /^\d{1,6}$/.test(String(msg.text || '').trim())) {
    awaitingAmount.delete(uidMsg);
    const amount = parseInt(msg.text.trim(), 10);
    if (amount < 1 || amount > 10000) return sendText(msg.chat.id, '❌ Choose between 1 and 10000 ⭐.');
    return sendInvoice(msg.chat.id, amount);
  }
  const text = String(msg.text || '').trim();
  if (!text.startsWith('/')) return;
  const [rawCmd, ...rest] = text.split(/\s+/);
  const cmd = rawCmd.slice(1).split('@')[0].toLowerCase();
  const arg = rest.join(' ');
  const chat = msg.chat.id;
  const from = msg.from || {};
  if (cmd === 'start' || cmd === 'menu' || cmd === 'help') return cmdMenu(chat, from);
  if (cmd === 'pair') return cmdPair(chat, from, arg);
  if (cmd === 'delpair') return cmdDelpair(chat, from, arg);
  if (cmd === 'runtime') return cmdRuntime(chat, arg);
  if (cmd === 'alive') return cmdAlive(chat);
  if (cmd === 'donate') return cmdDonate(chat);
  if (cmd === 'chatid') return sendText(chat, `🆔 Chat id: <code>${chat}</code>`);
}

async function onCallback(q) {
  if (String(q.data || '').startsWith('don:')) {
    const v = q.data.slice(4);
    const chat = q.message ? q.message.chat.id : q.from.id;
    if (v === 'custom') {
      awaitingAmount.add(String(q.from.id));
      await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
      return sendText(chat, '✏️ Send the number of ⭐ you want to give (1 – 10000).');
    }
    await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    return sendInvoice(chat, parseInt(v, 10));
  }
  if (q.data === 'joined') {
    const [ch, gr] = await Promise.all([isIn(CHANNEL, q.from.id), isIn(GROUP_ID, q.from.id)]);
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: ch && gr ? '✅ Thanks! Now send /pair 55xxxx' : '❌ Not yet: follow the channel and join the group.', show_alert: !(ch && gr) }).catch(() => {});
  }
}

(async function loop() {
  let offset = 0;
  const me = await tg('getMe', {}).catch((e) => { console.error('[tg] bad token?', e.message); process.exit(1); });
  BOT_USERNAME = me.username;
  console.log(`[tg] @${me.username} running — channel ${CHANNEL}, group ${GROUP_ID || '(TG_GROUP_ID not set)'}`);
  await tg('setMyCommands', { commands: [
    { command: 'menu', description: 'Menu' },
    { command: 'pair', description: 'Get a WhatsApp pairing code' },
    { command: 'delpair', description: 'Remove your bot' },
    { command: 'runtime', description: 'Runtime of a bot' },
    { command: 'alive', description: 'Bot status' },
    { command: 'donate', description: 'Support the bot' },
  ] }).catch(() => {});
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'] });
      for (const u of ups) {
        offset = u.update_id + 1;
        if (u.message) onMessage(u.message).catch((e) => console.log('[tg]', e.message));
        if (u.callback_query) onCallback(u.callback_query).catch(() => {});
        if (u.pre_checkout_query) tg('answerPreCheckoutQuery', { pre_checkout_query_id: u.pre_checkout_query.id, ok: true }).catch((e) => console.log('[tg] checkout:', e.message));
      }
    } catch (e) {
      console.log('[tg] polling:', e.message);
      await sleep(3000);
    }
  }
})();
