/**
 * QUEEN AKUMA — .lang : language of the bot (owner only). English by default.
 *   .lang            -> current language + list
 *   .lang fr         -> every reply of this bot in French (fr, es, ht, si, hi, en)
 */
const i18n = require('../lib/i18n');

const ORDER = ['en', 'fr', 'es', 'ht', 'si', 'hi'];

module.exports = {
  command: 'lang',
  aliases: ['language', 'langue', 'setlang', 'idioma'],
  category: 'owner',
  description: 'Change the language of the bot',
  usage: '.lang fr',
  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const prefix = (String(context.messageText || '').trim().match(/^[^\w\s]/) || ['.'])[0];
    const send = (text, lang) => sock.sendMessage(chatId, { text: text }, { quoted: message });
    const list = ORDER.map((c) => `│ ✧ ${i18n.keep(c)} : ${i18n.keep(i18n.langName(c))}`).join('\n');
    const want = (args[0] || '').trim();

    if (!want) {
      const cur = i18n.getLang();
      const text = `╭─────────────❖\n│ ✧ Bot language : ${i18n.keep(i18n.langName(cur))}\n╰────────────❖\n\n╭───『 Available 』\n${list}\n╰───────────◇\n\nExample: ${i18n.keep(prefix + 'lang fr')}`;
      return send(await i18n.t(text, cur));
    }

    const code = i18n.normalize(want);
    if (!code) {
      const cur = i18n.getLang();
      return send(await i18n.t(`❌ Unknown language: ${i18n.keep(want)}\n\n${list}\n\nExample: ${i18n.keep(prefix + 'lang fr')}`, cur));
    }

    i18n.setLang(code);
    try { await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }); } catch (_) {}
    const done = `✅ Bot language: *${i18n.keep(i18n.langName(code))}*\nAll the replies of the bot are now in this language.`;
    return send(await i18n.t(done, code));
  },
};
