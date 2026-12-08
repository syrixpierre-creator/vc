'use strict';
// .setvv <word>: when the owner/sudo replies to a view-once with a message starting with
// <word> ("hello", "Hello i love you"…), the view-once is recovered silently and sent
// to the owner's DM. Per session (data/ of this bot).
const fs = require('fs');
const path = require('path');
const { downloadMediaMessage, downloadContentFromMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');

const file = () => path.join(process.cwd(), 'data', 'vvtrigger.json');
let cached;

function get() {
  if (cached !== undefined) return cached;
  try { cached = String(JSON.parse(fs.readFileSync(file(), 'utf8')).word || '').trim().toLowerCase() || null; }
  catch (_) { cached = null; }
  return cached;
}
function set(word) {
  const w = String(word || '').trim().toLowerCase() || null;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ word: w }));
  cached = w;
  return w;
}

function matches(text) {
  const w = get();
  if (!w) return false;
  const t = String(text || '').trim().toLowerCase();
  if (!t.startsWith(w)) return false;
  const next = t.charAt(w.length);
  return !next || !/[\p{L}\p{N}]/u.test(next);
}

function unwrap(msg) {
  let cur = msg;
  for (let i = 0; i < 8 && cur; i++) {
    const inner = cur.viewOnceMessageV2?.message || cur.viewOnceMessageV2Extension?.message
      || cur.viewOnceMessage?.message || cur.ephemeralMessage?.message
      || cur.documentWithCaptionMessage?.message || cur.editedMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur || null;
}
function isViewOnce(msg) {
  let cur = msg;
  for (let i = 0; i < 8 && cur; i++) {
    if (cur.viewOnceMessage || cur.viewOnceMessageV2 || cur.viewOnceMessageV2Extension) return true;
    const node = cur.imageMessage || cur.videoMessage || cur.audioMessage;
    if (node && node.viewOnce) return true;
    cur = cur.ephemeralMessage?.message || cur.documentWithCaptionMessage?.message || null;
  }
  return false;
}
function findMedia(c) {
  if (!c) return null;
  if (c.imageMessage) return { kind: 'image', node: c.imageMessage };
  if (c.videoMessage) return { kind: 'video', node: c.videoMessage };
  if (c.audioMessage) return { kind: 'audio', node: c.audioMessage };
  return null;
}
function contextOf(message) {
  const m = unwrap(message.message) || {};
  return m.extendedTextMessage?.contextInfo || m.imageMessage?.contextInfo || m.videoMessage?.contextInfo
    || m.stickerMessage?.contextInfo || m.audioMessage?.contextInfo || null;
}

/** Called for every message of the owner/sudo. Returns true when it handled the message. */
async function handle(sock, message, chatId, text) {
  if (!matches(text)) return false;
  const ci = contextOf(message);
  if (!ci || !ci.quotedMessage) return false;
  let cached = null;
  try { cached = require('./vvCache').get(ci.stanzaId); } catch (_) {}
  if (!cached && !isViewOnce(ci.quotedMessage)) return false;

  let kind, buffer, node = {};
  if (cached) { kind = cached.kind; buffer = cached.buffer; node = cached; }
  else {
    const media = findMedia(unwrap(ci.quotedMessage));
    if (!media) return false;
    kind = media.kind; node = media.node;
    const msg = { key: { remoteJid: chatId, id: ci.stanzaId, participant: ci.participant, fromMe: false }, message: { [kind + 'Message']: media.node } };
    try { buffer = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage }); } catch (_) {}
    if (!buffer || !buffer.length) {
      try {
        const chunks = [];
        for await (const c of await downloadContentFromMessage(media.node, kind)) chunks.push(c);
        buffer = Buffer.concat(chunks);
      } catch (_) {}
    }
  }

  const settings = require('../settings');
  const ownerDigits = String(settings.ownerNumber || '').replace(/\D/g, '');
  const dm = ownerDigits ? ownerDigits + '@s.whatsapp.net' : jidNormalizedUser(sock.user.id);
  const from = ci.participant || chatId;
  const where = /@g\.us$/.test(chatId) ? 'group' : 'private chat';
  if (!buffer || !buffer.length) {
    await sock.sendMessage(dm, { text: `❌ View-once from @${String(from).split('@')[0]} (${where}) could not be downloaded (expired or already opened).`, mentions: [from] }).catch(() => {});
    return true;
  }
  const caption = `👁️ *View once* from @${String(from).split('@')[0]} (${where})`;
  const payload = kind === 'image' ? { image: buffer, caption, mentions: [from] }
    : kind === 'video' ? { video: buffer, caption, mentions: [from] }
    : { audio: buffer, mimetype: node.mimetype || 'audio/ogg; codecs=opus', ptt: !!node.ptt };
  await sock.sendMessage(dm, payload).catch(() => {});
  return true;
}

module.exports = { get, set, matches, handle };
