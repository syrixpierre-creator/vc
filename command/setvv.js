'use strict';
const vv = require('../lib/vvTrigger');

module.exports = {
  command: 'setvv',
  aliases: [],
  category: 'owner',
  description: 'Secret word: reply to a view-once with it, the media goes to your DM',
  usage: '.setvv <word>',
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const say = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    const word = (args || []).join(' ').trim();
    if (!word) {
      return say(`*👁️ SETVV*\n\n— Save a word or emoji: *.setvv hello*\n— Then reply to a view-once with "hello" or "hello …" (no prefix): it goes to your DM.\n\n— Saved: ${vv.list().length}/${vv.MAX} · *.listvv* · *.delvv word*`);
    }
    if (/^[.!/#]/.test(word)) return say('❌ The word cannot start with a prefix.');
    if (word.length > 30) return say('❌ Too long (max 30).');
    const r = vv.add(word);
    if (r.error === 'exists') return say('⚠️ Already saved.');
    if (r.error === 'full') return say(`❌ Limit reached (${vv.MAX}). Remove one with *.delvv word*`);
    return say(`✅ Saved (${r.count}/${vv.MAX}): *${word}*\n\nReply to a view-once with "${word}" or "${word} …" — it is sent to your DM, nothing shows in the chat.`);
  },
};
