'use strict';
// .setvv <word>: when the owner/sudo replies to a view-once with a message starting with
// <word> ("hello", "Hello i love you"…), the view-once is recovered silently and sent
// to the owner's DM. Per session (data/ of this bot).
const fs = require('fs');
const path = require('path');
const { downloadMediaMessage, downloadContentFromMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');

const file = () => path.join(process.cwd(), 'data', 'vvtrigger.json');
const MAX = 5;
let cachedList;

function list() {
  if (cachedList !== undefined) return cachedList;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    cachedList = (Array.isArray(j.words) ? j.words : (j.word ? [j.word] : [])).map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  } catch (_) { cachedList = []; }
  return cachedList;
}
function save(words) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ words }));
  cachedList = words;
  return words;
}
function add(word) {
  const w = String(word || '').trim().toLowerCase();
  const l = list();
  if (!w) return { error: 'empty' };
  if (l.includes(w)) return { error: 'exists' };
  if (l.length >= MAX) return { error: 'full' };
  save([...l, w]);
  return { ok: true, count: l.length + 1 };
}
function remove(word) {
  const w = String(word || '').trim().toLowerCase();
  const l = list();
  if (!l.includes(w)) return false;
  save(l.filter((x) => x !== w));
  return true;
}
function clear() { save([]); }
const norm = (s) => String(s || '').replace(/\uFE0F/g, '').trim().toLowerCase();

function matches(text) {
  const t = norm(text);
  if (!t) return false;
  return list().some((raw) => {
    const w = norm(raw);
    if (!w || !t.startsWith(w)) return false;
    const next = t.charAt(w.length);
    return !next || !/[\p{L}\p{N}]/u.test(next);
  });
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
  if (!ci || !ci.quotedMessage) { console.log(`[setvv] "${text}" matched but it is not a reply`); return false; }
  let hit = null;
  try { hit = require('./vvCache').get(ci.stanzaId); } catch (_) {}
  const media = findMedia(unwrap(ci.quotedMessage));
  console.log(`[setvv] trigger "${text}" — quoted ${media ? media.kind : 'no media'}, viewOnce=${isViewOnce(ci.quotedMessage)}, cache=${!!hit}`);

  let kind, buffer, node = {};
  if (hit) { kind = hit.kind; buffer = hit.buffer; node = hit; }
  else {
    // same sources as .vv: the original message kept by the store (full media keys), then the quote
    const sources = [];
    try {
      const orig = await require('./lightweight_store').loadMessage(chatId, ci.stanzaId);
      if (orig && orig.message) {
        const m = findMedia(unwrap(orig.message));
        if (m) sources.push({ key: orig.key, media: m });
      }
    } catch (_) {}
    if (media) sources.push({ key: { remoteJid: chatId, id: ci.stanzaId, participant: ci.participant, fromMe: false }, media });
    if (!sources.length) return false;
    kind = sources[0].media.kind; node = sources[0].media.node;
    for (const src of sources) {
      const msg = { key: src.key, message: { [src.media.kind + 'Message']: src.media.node } };
      try { buffer = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage }); }
      catch (e) {
        console.log('[setvv] download:', e.message);
        try { buffer = await downloadMediaMessage(msg, 'buffer', {}); } catch (_) {}
        if (!buffer || !buffer.length) {
          try {
            const chunks = [];
            for await (const c of await downloadContentFromMessage(src.media.node, src.media.kind)) chunks.push(c);
            buffer = Buffer.concat(chunks);
          } catch (e2) { console.log('[setvv] download 2:', e2.message); }
        }
      }
      if (buffer && buffer.length) { kind = src.media.kind; node = src.media.node; break; }
    }
  }

  const dm = jidNormalizedUser(sock.user.id);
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

module.exports = { list, add, remove, clear, matches, handle, MAX };
