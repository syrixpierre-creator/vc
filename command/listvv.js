'use strict';
const vv = require('../lib/vvTrigger');

module.exports = {
  command: 'listvv',
  aliases: [],
  category: 'owner',
  description: 'List the secret view-once words',
  usage: '.listvv',
  ownerOnly: true,
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const l = vv.list();
    const text = l.length
      ? `*👁️ Secret view-once words (${l.length}/${vv.MAX})*\n\n` + l.map((w, i) => `*${i + 1}.* ${w}`).join('\n')
      : '📭 No word saved. Use *.setvv word*';
    return sock.sendMessage(chatId, { text }, { quoted: message });
  },
};
