'use strict';
const { downloadMediaMessage, downloadContentFromMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');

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
function findMedia(c) {
  if (!c) return null;
  if (c.imageMessage) return { kind: 'image', node: c.imageMessage };
  if (c.videoMessage) return { kind: 'video', node: c.videoMessage };
  if (c.audioMessage) return { kind: 'audio', node: c.audioMessage };
  return null;
}
const textOf = (c) => (c && (c.conversation || c.extendedTextMessage?.text)) || '';

async function download(sock, key, media) {
  const msg = { key, message: { [media.kind + 'Message']: media.node } };
  try { return await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage }); } catch (_) {}
  try {
    const chunks = [];
    for await (const c of await downloadContentFromMessage(media.node, media.kind)) chunks.push(c);
    return Buffer.concat(chunks);
  } catch (_) { return null; }
}

module.exports = {
  command: 'savestatus',
  aliases: [],
  category: 'owner',
  description: 'Reply to a status: it is saved in your DM',
  usage: '.savestatus (reply to a status)',
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const root = unwrap(message.message) || {};
    const ci = root.extendedTextMessage?.contextInfo || root.imageMessage?.contextInfo || root.videoMessage?.contextInfo;
    if (!ci?.quotedMessage) {
      return sock.sendMessage(chatId, { text: '📌 *Usage:* open a status, reply to it with *.savestatus* — it is saved in your DM.' }, { quoted: message });
    }

    const dm = jidNormalizedUser(sock.user.id);
    const poster = ci.participant || chatId;
    const tag = '@' + String(poster).split('@')[0].split(':')[0];
    const head = `*📥 STATUS SAVED*\n\n*👤 From:* ${tag}\n*🕒 Time:* ${new Date().toLocaleString()}`;

    const sources = [];
    try {
      const orig = await require('../lib/lightweight_store').loadMessage('status@broadcast', ci.stanzaId);
      if (orig && orig.message) sources.push({ key: orig.key, content: unwrap(orig.message) });
    } catch (_) {}
    sources.push({ key: { remoteJid: 'status@broadcast', id: ci.stanzaId, participant: ci.participant, fromMe: false }, content: unwrap(ci.quotedMessage) });

    for (const src of sources) {
      const media = findMedia(src.content);
      if (!media) continue;
      const buffer = await download(sock, src.key, media);
      if (!buffer || !buffer.length) continue;
      const caption = head + (media.node.caption ? `\n\n*📝* ${media.node.caption}` : '');
      if (media.kind === 'image') await sock.sendMessage(dm, { image: buffer, caption, mentions: [poster] });
      else if (media.kind === 'video') await sock.sendMessage(dm, { video: buffer, mimetype: 'video/mp4', caption, mentions: [poster] });
      else {
        await sock.sendMessage(dm, { audio: buffer, mimetype: media.node.mimetype || 'audio/ogg; codecs=opus', ptt: !!media.node.ptt });
        await sock.sendMessage(dm, { text: head, mentions: [poster] });
      }
      return;
    }

    const text = sources.map((s) => textOf(s.content)).find(Boolean);
    if (text) return sock.sendMessage(dm, { text: `${head}\n\n*📝* ${text}`, mentions: [poster] });

    return sock.sendMessage(dm, { text: `❌ Status from ${tag} could not be saved (expired or not available).`, mentions: [poster] });
  },
};
