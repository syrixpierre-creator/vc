'use strict';
const sr = require('../lib/stickerReact');

module.exports = {
  command: 'delrstik',
  aliases: [],
  category: 'sticker',
  description: 'Remove a saved reaction sticker',
  usage: '.delrstik <name>',
  ownerOnly: true,
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const name = (args || [])[0];
    const text = !name ? '📌 *Usage:* .delrstik name' : sr.remove(name) ? `✅ Removed: ${name}` : '❌ Not found. See *.listrstik*';
    return sock.sendMessage(chatId, { text }, { quoted: message });
  },
};
