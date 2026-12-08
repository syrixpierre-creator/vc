'use strict';
// Native WhatsApp sound stickers (Nov 2026 format, not yet in Baileys' WAProto):
//   Message.audioStickerMessage (field 134, FutureProofMessage)
//     └─ message.stickerMessage
//          └─ StickerMessage.audioMessage (field 26, AudioMessage)
// Baileys' compiled proto drops unknown keys when encoding, so the two fields are
// added at runtime by wrapping the encoders (no file in node_modules is modified).
const crypto = require('crypto');
const { proto, prepareWAMessageMedia, generateMessageIDV2, generateMessageID, getMediaKeys } = require('@whiskeysockets/baileys');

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

// WhatsApp only plays the sticker's sound when the audio carries a streamingSidecar:
// HMAC-SHA256(macKey, previous 16 bytes (IV for the first) + 64 KiB block of the
// encrypted audio), first 10 bytes of each block. The audio is re-encrypted with its
// mediaKey (AES-CBC is deterministic) and checked against fileEncSha256.
async function streamingSidecar(plain, mediaKey, fileEncSha256) {
  const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), 'audio');
  const c = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  const mac = crypto.createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
  const hash = crypto.createHash('sha256').update(enc).update(mac).digest();
  if (fileEncSha256 && !hash.equals(Buffer.from(fileEncSha256))) throw new Error('re-encrypted audio does not match the upload');
  const parts = [];
  for (let i = 0; i < enc.length; i += 65536) {
    const prev = i === 0 ? iv : enc.subarray(i - 16, i);
    parts.push(crypto.createHmac('sha256', macKey).update(prev).update(enc.subarray(i, i + 65536)).digest().subarray(0, 10));
  }
  return Buffer.concat(parts);
}

/** webp: animated WebP buffer (with EXIF), ogg: Ogg/Opus buffer, size: sticker width/height */
async function sendSoundSticker(sock, jid, webp, ogg, size = 512, seconds = 5) {
  install();
  const opts = { upload: sock.waUploadToServer };
  const { stickerMessage } = await prepareWAMessageMedia({ sticker: webp }, opts);
  stickerMessage.isAnimated = true;
  stickerMessage.width = size;
  stickerMessage.height = size;
  stickerMessage.mimetype = 'image/webp';
  stickerMessage.stickerSentTs = Date.now();
  const { audioMessage } = await prepareWAMessageMedia({ audio: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: Math.max(1, Math.ceil(seconds)) }, opts);
  audioMessage.streamingSidecar = await streamingSidecar(ogg, audioMessage.mediaKey, audioMessage.fileEncSha256);
  stickerMessage.audioMessage = audioMessage;
  const message = { audioStickerMessage: { message: { stickerMessage } } };
  const messageId = typeof generateMessageIDV2 === 'function' ? generateMessageIDV2(sock.user && sock.user.id) : generateMessageID();
  await sock.relayMessage(jid, message, { messageId });
  return { key: { remoteJid: jid, fromMe: true, id: messageId }, message };
}

module.exports = { install, sendSoundSticker };
