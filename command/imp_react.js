/*****************************************************************************
 * QUEEN AKUMA — Restored wrapper for react.js
 *****************************************************************************/
const { run } = require('../lib/compat');

const META = {
  file: "react.js",
  family: "B",
  command: "react",
  perms: { owner: false, group: false, admin: false, botAdmin: false, private: false }
};

module.exports = {
  command: "react",
  aliases: [],
  category: "restored",
  description: "Restored: react",
  usage: ".react",
  async handler(sock, message, args, context = {}) {
    // .react <saved sticker> [count]: react with a sticker (WhatsApp sticker reactions)
    const sr = require('../lib/stickerReact');
    const name = (args || [])[0];
    if (name && sr.has(name)) {
      const chatId = context.chatId || message.key.remoteJid;
      const ci = message.message?.extendedTextMessage?.contextInfo;
      if (!ci?.stanzaId) return sock.sendMessage(chatId, { text: '📌 Reply to a message with *.react ' + name + ' 5*' }, { quoted: message });
      const fromMe = (ci.participant || '').split('@')[0].split(':')[0] === String(sock.user?.id || '').split('@')[0].split(':')[0];
      try {
        await sr.sendStickerReaction(sock, chatId, { remoteJid: chatId, id: ci.stanzaId, participant: ci.participant, fromMe }, name, (args || [])[1]);
      } catch (e) {
        return sock.sendMessage(chatId, { text: '❌ Sticker reaction failed: ' + (e.message || e) }, { quoted: message });
      }
      return;
    }
    // not a saved sticker: explain (the old restored .react only answered "not available")
    const chatId = context.chatId || message.key.remoteJid;
    const saved = sr.list();
    return sock.sendMessage(chatId, { text:
      (name ? `❌ No reaction sticker named *${name}*.\n\n` : '') +
      '*🎭 Sticker reactions*\n\n1️⃣ Reply to a *sticker* with *.addrstik name*\n2️⃣ Reply to any message with *.react name* or *.react name 5*\n\n' +
      (saved.length ? 'Saved: ' + saved.join(', ') : 'No sticker saved yet.') }, { quoted: message });
  }
};
