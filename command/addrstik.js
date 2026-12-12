'use strict';
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const sr = require('../lib/stickerReact');

module.exports = {
  command: 'addrstik',
  aliases: [],
  category: 'sticker',
  description: 'Save a sticker to react with it (.react name count)',
  usage: '.addrstik <name> (reply to a sticker)',
  ownerOnly: true,
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const say = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    const name = (args || [])[0];
    const ci = message.message?.extendedTextMessage?.contextInfo;
    const st = ci?.quotedMessage?.stickerMessage;
    if (!name || !st) return say('📌 *Usage:* reply to a sticker with *.addrstik name*\nThen: reply to any message with *.react name 5*');
    let buf = null;
    try {
      buf = await downloadMediaMessage({ key: { remoteJid: chatId, id: ci.stanzaId, participant: ci.participant }, message: { stickerMessage: st } },
        'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    } catch (_) {}
    if (!buf || !buf.length) return say('❌ Could not download that sticker.');
    const r = sr.save(name, buf);
    if (r.error === 'name') return say('❌ Use letters/numbers only for the name.');
    if (r.error === 'full') return say(`❌ Limit reached (${sr.MAX_SAVED}). Remove one with *.delrstik name*`);
    return say(`✅ Sticker *${r.name}* saved (${r.count}/${sr.MAX_SAVED})\n\nUse: reply to a message → *.react ${r.name}* or *.react ${r.name} 5*`);
  },
};
