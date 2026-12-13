'use strict';
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const { sendGroupStatus } = require('../lib/groupStatus');

function unwrap(m) {
  let cur = m;
  for (let i = 0; i < 6 && cur; i++) {
    const inner = cur.ephemeralMessage?.message || cur.viewOnceMessageV2?.message || cur.viewOnceMessage?.message || cur.documentWithCaptionMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur || {};
}

module.exports = {
  command: 'gstatus',
  aliases: [],
  category: 'group',
  description: 'Post a status inside this group (text, or reply to a photo/video/audio)',
  usage: '.gstatus <text> | reply to a photo/video/audio with .gstatus [caption]',
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const say = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    if (!String(chatId).endsWith('@g.us')) return say('❌ Use this command inside a group.');
    const text = (args || []).join(' ').trim();
    const root = unwrap(message.message);
    const ci = root.extendedTextMessage?.contextInfo || root.imageMessage?.contextInfo || root.videoMessage?.contextInfo;
    const q = unwrap(ci?.quotedMessage);
    const own = root.imageMessage ? { kind: 'image', node: root.imageMessage, key: message.key }
      : root.videoMessage ? { kind: 'video', node: root.videoMessage, key: message.key } : null;
    const quoted = q.imageMessage ? { kind: 'image', node: q.imageMessage }
      : q.videoMessage ? { kind: 'video', node: q.videoMessage }
      : q.audioMessage ? { kind: 'audio', node: q.audioMessage } : null;
    const media = own || quoted;

    if (!media && !text) {
      return say('📢 *Group status*\n\n• *.gstatus Hello everyone* — text status\n• Reply to a photo/video/audio with *.gstatus caption*\n\nOnly the members of this group see it.');
    }
    await sock.sendMessage(chatId, { react: { text: '⏳', key: message.key } }).catch(() => {});
    try {
      if (media) {
        const key = media.key || { remoteJid: chatId, id: ci.stanzaId, participant: ci.participant };
        const buffer = await downloadMediaMessage({ key, message: { [media.kind + 'Message']: media.node } }, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
        const caption = text || (own ? '' : (media.node.caption || ''));
        await sendGroupStatus(sock, chatId, { [media.kind]: buffer, caption, mimetype: media.node.mimetype });
      } else {
        const q2 = q.conversation || q.extendedTextMessage?.text;
        await sendGroupStatus(sock, chatId, { text: text || q2 });
      }
      await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
    } catch (e) {
      await sock.sendMessage(chatId, { react: { text: '❌', key: message.key } }).catch(() => {});
      return say('❌ Group status failed: ' + (e.message || e));
    }
  },
};
