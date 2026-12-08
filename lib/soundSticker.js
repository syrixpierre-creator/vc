'use strict';
// Native WhatsApp sound stickers (Nov 2026 format, not yet in Baileys' WAProto):
//   Message.audioStickerMessage (field 134, FutureProofMessage)
//     └─ message.stickerMessage
//          └─ StickerMessage.audioMessage (field 26, AudioMessage)
// Baileys' compiled proto drops unknown keys when encoding, so the two fields are
// added at runtime by wrapping the encoders (no file in node_modules is modified).
const { proto, prepareWAMessageMedia, generateMessageIDV2, generateMessageID } = require('@whiskeysockets/baileys');

const TAG_STICKER_AUDIO = (26 << 3) | 2;   // 210
const TAG_AUDIO_STICKER = (134 << 3) | 2;  // 1074
const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k) && o[k] != null;

function install() {
  const M = proto.Message;
  if (M.__soundStickerPatched) return;
  const origSticker = M.StickerMessage.encode;
  M.StickerMessage.encode = function encode(m, w) {
    const out = origSticker.call(this, m, w);
    if (own(m, 'audioMessage')) M.AudioMessage.encode(m.audioMessage, out.uint32(TAG_STICKER_AUDIO).fork()).ldelim();
    return out;
  };
  const origMessage = M.encode;
  M.encode = function encode(m, w) {
    const out = origMessage.call(this, m, w);
    if (own(m, 'audioStickerMessage')) M.FutureProofMessage.encode(m.audioStickerMessage, out.uint32(TAG_AUDIO_STICKER).fork()).ldelim();
    return out;
  };
  Object.defineProperty(M, '__soundStickerPatched', { value: true });
}

/** webp: animated WebP buffer (with EXIF), ogg: Ogg/Opus buffer, size: sticker width/height */
async function sendSoundSticker(sock, jid, webp, ogg, size = 512) {
  install();
  const opts = { upload: sock.waUploadToServer };
  const { stickerMessage } = await prepareWAMessageMedia({ sticker: webp }, opts);
  stickerMessage.isAnimated = true;
  stickerMessage.width = size;
  stickerMessage.height = size;
  const { audioMessage } = await prepareWAMessageMedia({ audio: ogg, mimetype: 'audio/ogg; codecs=opus' }, opts);
  stickerMessage.audioMessage = audioMessage;
  const message = { audioStickerMessage: { message: { stickerMessage } } };
  const messageId = typeof generateMessageIDV2 === 'function' ? generateMessageIDV2(sock.user && sock.user.id) : generateMessageID();
  await sock.relayMessage(jid, message, { messageId });
  return { key: { remoteJid: jid, fromMe: true, id: messageId }, message };
}

module.exports = { install, sendSoundSticker };
