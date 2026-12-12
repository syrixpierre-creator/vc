'use strict';
const sr = require('../lib/stickerReact');

module.exports = {
  command: 'listrstik',
  aliases: [],
  category: 'sticker',
  description: 'List the saved reaction stickers',
  usage: '.listrstik',
  ownerOnly: true,
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const l = sr.list();
    const text = l.length ? `*🎭 Reaction stickers (${l.length}/${sr.MAX_SAVED})*\n\n` + l.map((n, i) => `*${i + 1}.* ${n}`).join('\n') + '\n\nUse: reply → *.react name 5*'
      : '📭 No sticker saved. Reply to a sticker with *.addrstik name*';
    return sock.sendMessage(chatId, { text }, { quoted: message });
  },
};
