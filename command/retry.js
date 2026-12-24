'use strict';
/**
 * QUEEN AKUMA v3.5.0 — .retry (raganork port).
 * Replied command ko dobara chalao. Quoted message me .command hona chahiye.
 * lib/cmdLookup se owning file dhoondhta hai, sirf wahi file require karta hai.
 */
const { loadEntry } = require('../lib/cmdLookup');
const sens = require('../lib/sensitive');

module.exports = {
  command: 'retry',
  aliases: ['rerun', 'again'],
  description: 'Replied command dobara chalao.',
  category: 'tools',
  handler: async (sock, message, args, context) => {
    const chatId = message.key.remoteJid;
    const reply = (text) => sock.sendMessage(chatId, { text }, { quoted: message });
    const ci = message.message && message.message.extendedTextMessage && message.message.extendedTextMessage.contextInfo;
    const qm = ci && ci.quotedMessage;
    if (!qm) {
      await reply('📌 *Usage:* reply to a command message with .retry');
      return;
    }
    const qText = qm.conversation || (qm.extendedTextMessage && qm.extendedTextMessage.text) || '';
    if (!qText.trim().startsWith('.')) {
      await reply('❌ *No command in the quoted message.*');
      return;
    }
    const parts = qText.trim().slice(1).split(/\s+/);
    const name = (parts[0] || '').toLowerCase();
    const qArgs = parts.slice(1);
    const loaded = loadEntry(name);
    if (!loaded || !loaded.found) {
      await reply('❌ *Command not found:* *.' + name + '*');
      return;
    }
    // .retry calls the handler directly: same locks as in messageHandler, on the real name
    const target = loaded.entry || { command: loaded.found.name };
    const names = [name, loaded.found.name, target.command];
    if (names.some((n) => sens.isBlocked(n) || sens.isDevCommand(target, n))) { await reply(sens.DEV_DENY_TEXT); return; }
    const owner = message.key.fromMe || context.senderIsOwnerOrSudo || context.isOwnerOrSudoCheck;
    if (!owner && (target.ownerOnly || target.strictOwnerOnly || names.some((n) => sens.isSensitive(target, n)))) { await reply(sens.DENY_TEXT); return; }
    if (loaded.error || !loaded.entry || typeof loaded.entry.handler !== 'function') {
      await reply('❌ *Command not loaded:* *.' + name + '* — ' + String(loaded.error || 'no handler').slice(0, 100));
      return;
    }
    // Synthetic message — jaise user ne command abhi bheja ho
    const fakeMsg = {
      key: { remoteJid: chatId, participant: message.key.participant || context.senderId, fromMe: false, id: 'retry-' + Date.now() },
      message: { conversation: qText },
      pushName: message.pushName || 'User',
      messageTimestamp: Date.now()
    };
    const fakeCtx = Object.assign({}, context, {
      rawText: qText, messageText: qText,
      userMessage: qText, chatId, senderId: message.key.participant || context.senderId
    });
    try {
      await loaded.entry.handler(sock, fakeMsg, qArgs, fakeCtx);
    } catch (e) {
      await reply('❌ *Retry failed:* *.' + name + '* — ' + String(e.message || e).slice(0, 150));
    }
  }
};
