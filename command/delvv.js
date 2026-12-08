'use strict';
const vv = require('../lib/vvTrigger');

module.exports = {
  command: 'delvv',
  aliases: [],
  category: 'owner',
  description: 'Remove a secret view-once word (.delvv all = remove all)',
  usage: '.delvv <word>',
  ownerOnly: true,
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const say = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    const word = (args || []).join(' ').trim();
    if (!word) return say('❌ Usage: *.delvv word* (or *.delvv all*)');
    if (/^all$/i.test(word)) { vv.clear(); return say('✅ All secret words removed.'); }
    return say(vv.remove(word) ? `✅ Removed: ${word}` : '❌ Not found. See *.listvv*');
  },
};
