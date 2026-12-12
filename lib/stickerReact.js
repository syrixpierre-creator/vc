'use strict';
// Sticker reactions ("sticker annotation"): react to a message with a sticker instead
// of an emoji (WhatsApp, Dec 2026, up to 20 per message). Ported from
// @eduh_dev021/baileys lib/Utils/sticker-reaction.js (MIT © Rajeh Taher/WhiskeySockets,
// Lia Wynn, eduh_dev021). The official Baileys proto already knows the fields.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = require('@whiskeysockets/baileys');

const MAX_SAVED = 50;
const dir = () => path.join(process.cwd(), 'data', 'rstickers');
const safe = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);

function list() { try { return fs.readdirSync(dir()).filter((f) => f.endsWith('.webp')).map((f) => f.slice(0, -5)).sort(); } catch (_) { return []; } }
function has(name) { const n = safe(name); return !!n && fs.existsSync(path.join(dir(), n + '.webp')); }
function save(name, buffer) {
  const n = safe(name);
  if (!n) return { error: 'name' };
  if (!has(n) && list().length >= MAX_SAVED) return { error: 'full' };
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(path.join(dir(), n + '.webp'), buffer);
  return { ok: true, name: n, count: list().length };
}
function remove(name) { try { fs.unlinkSync(path.join(dir(), safe(name) + '.webp')); return true; } catch (_) { return false; } }

const uploaded = new Map(); // name -> prepared stickerMessage (reuse the upload)
async function prepare(sock, name) {
  const n = safe(name);
  const file = path.join(dir(), n + '.webp');
  const mtime = fs.statSync(file).mtimeMs;
  const hit = uploaded.get(n);
  if (hit && hit.mtime === mtime) return hit.node;
  const buffer = fs.readFileSync(file);
  const animated = buffer.includes(Buffer.from('ANMF')) || buffer.includes(Buffer.from('ANIM'));
  const { stickerMessage: node } = await prepareWAMessageMedia({ sticker: buffer }, { upload: sock.waUploadToServer });
  node.height = 64; node.width = 64; node.mimetype = 'image/webp';
  node.isAnimated = animated; node.isAvatar = false; node.isAiSticker = false; node.isLottie = false;
  node.contextInfo = node.contextInfo || {};
  node.stickerSentTs = Date.now();
  if (!node.url && node.directPath) node.url = `https://mmg.whatsapp.net${node.directPath}`;
  uploaded.set(n, { mtime, node });
  return node;
}

function parentKeyOf(chatId, key) {
  const isGroup = String(chatId).endsWith('@g.us');
  const fromMe = !!key.fromMe;
  return { remoteJid: key.remoteJid || chatId, fromMe, id: key.id, ...(isGroup && !fromMe && key.participant ? { participant: key.participant } : {}) };
}

/** target: key of the message to react to; count 1..20 */
async function sendStickerReaction(sock, chatId, target, name, count = 1) {
  const n = Math.max(1, Math.min(parseInt(count, 10) || 1, 20));
  const stickerMessage = await prepare(sock, name);
  const parentMessageKey = parentKeyOf(chatId, target);
  for (let i = 0; i < n; i++) {
    const content = proto.Message.fromObject({
      messageContextInfo: {
        messageSecret: crypto.randomBytes(32),
        messageAssociation: { associationType: proto.MessageAssociation.AssociationType.STICKER_ANNOTATION, parentMessageKey },
      },
      associatedChildMessage: { message: { stickerMessage } },
    });
    const msg = generateWAMessageFromContent(chatId, content, { userJid: sock.user && sock.user.id });
    await sock.relayMessage(chatId, msg.message, { messageId: msg.key.id, additionalAttributes: { type: 'text' } });
    if (i < n - 1) await new Promise((r) => setTimeout(r, 300));
  }
  return n;
}

module.exports = { list, has, save, remove, sendStickerReaction, MAX_SAVED };
