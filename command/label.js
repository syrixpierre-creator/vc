'use strict';
const { setMemberLabel } = require('../lib/memberLabel');

module.exports = {
  command: 'label',
  aliases: ['setlabel'],
  category: 'group',
  description: "Set the bot's label in this group (any text, max 30)",
  usage: '.label <text> | .label --admin <text> | .label off',
  ownerOnly: true,

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const say = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    if (!String(chatId).endsWith('@g.us')) return say('❌ Use this command inside a group.');
    let words = (args || []).slice();
    const badge = words[0] === '--admin';
    if (badge) words = words.slice(1);
    let text = words.join(' ').trim();
    if (!text && !badge) {
      return say('🏷️ *Label*\n\n• *.label QUEEN AKUMA 👑* — any text (max 30)\n• *.label --admin* — "Admin" with the admin badge\n• *.label --admin your text* — your text with the badge\n• *.label off* — remove');
    }
    if (/^(off|remove|reset)$/i.test(text) && !badge) text = '';
    else if (badge && !text) text = 'Admin';
    if (text.length > 30) return say('❌ Max 30 characters.');
    try {
      await setMemberLabel(sock, chatId, text, badge);
      return say(text ? '✅ Label updated.' : '✅ Label removed.');
    } catch (e) {
      return say('❌ Could not set the label: ' + (e.message || e));
    }
  },
};
