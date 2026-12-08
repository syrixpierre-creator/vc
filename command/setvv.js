'use strict';
const vvTrigger = require('../lib/vvTrigger');

module.exports = {
  command: 'setvv',
  aliases: [],
  category: 'owner',
  description: 'Secret word: reply to a view-once with it, the media goes to your DM',
  usage: '.setvv <word> | .setvv off',
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const say = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    const word = (args || []).join(' ').trim();

    if (!word) {
      const cur = vvTrigger.get();
      return say(cur
        ? `👁️ Secret word: *${cur}*\nReply to a view-once with a message starting with "${cur}" — it goes to your DM.\n\n.setvv <word> to change · .setvv off to disable`
        : '👁️ No secret word set.\n*Usage:* .setvv hello');
    }
    if (/^(off|disable|stop|reset)$/i.test(word)) {
      vvTrigger.set(null);
      return say('✅ Secret view-once word disabled.');
    }
    if (word.includes(' ') || word.length > 30) return say('❌ Use a single word (max 30 characters). Example: .setvv hello');
    const w = vvTrigger.set(word);
    return say(`✅ Secret word set: *${w}*\n\nReply to a view-once with "${w}", "${w} i love you"… — it is sent to your DM, nothing shows in the chat.`);
  },
};
