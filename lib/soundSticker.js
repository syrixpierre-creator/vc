'use strict';
// Native WhatsApp sound stickers (Nov 2026 format, not yet in Baileys' WAProto).
// Recipe captured from a real sound sticker by sticker-sonoro-bot (MIT), tested on phones:
//
//   Message {
//     35  messageContextInfo { messageSecret }
//     134 { 1: Message {                         ← new wrapper (FutureProofMessage-like)
//       26 stickerMessage {                      ← normal sticker (image/webp, isAnimated…)
//         26 audioMessage {                      ← its sound: audio/ogg; codecs=opus, seconds,
//              18 streamingSidecar                   NOT ptt, NO waveform
//              17 contextInfo { 74 { 1: 1, 2: <mediaKey of this audio> } }
//         }
//       }
//     } }
//   }
//
// protobufjs cannot write unknown fields, so the new parts are written as raw bytes and
// appended by a wrapped proto.Message.encode (fields may come in any order).
const crypto = require('crypto');
const { proto, prepareWAMessageMedia, generateMessageIDV2, generateMessageID, getMediaKeys } = require('@whiskeysockets/baileys');

const RAW = Symbol.for('queen-akuma.rawFields');

function varint(n) {
  const out = [];
  let v = BigInt(n);
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
const lenField = (n, bytes) => { const b = Buffer.from(bytes); return Buffer.concat([varint((n << 3) | 2), varint(b.length), b]); };
const varintField = (n, v) => Buffer.concat([varint(n << 3), varint(v)]);

function install() {
  const M = proto.Message;
  if (M.__rawFieldsPatched) return;
  const original = M.encode;
  M.encode = function encode(m, w) {
    const out = original.call(this, m, w);
    const extra = m && m[RAW];
    if (Array.isArray(extra)) for (const f of extra) out.uint32(((f.n << 3) | 2) >>> 0).bytes(f.bytes);
    return out;
  };
  Object.defineProperty(M, '__rawFieldsPatched', { value: true });
}

// streamingSidecar ("ivBody"): data = IV + encrypted body (without the 10-byte MAC);
// for each 64 KiB step, HMAC-SHA256(macKey, data[i : i+64K+16]) → first 10 bytes.
async function streamingSidecar(plain, mediaKey, fileEncSha256) {
  const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), 'audio');
  const c = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  const mac = crypto.createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
  const hash = crypto.createHash('sha256').update(enc).update(mac).digest();
  if (fileEncSha256 && !hash.equals(Buffer.from(fileEncSha256))) throw new Error('re-encrypted audio does not match the upload');
  const data = Buffer.concat([Buffer.from(iv), enc]);
  const parts = [];
  for (let i = 0; i < data.length; i += 65536) {
    parts.push(crypto.createHmac('sha256', macKey).update(data.subarray(i, i + 65536 + 16)).digest().subarray(0, 10));
  }
  return Buffer.concat(parts);
}

/** webp: animated WebP (with EXIF), ogg: Ogg/Opus, size: sticker px, seconds: audio length */
async function sendSoundSticker(sock, jid, webp, ogg, size = 512, seconds = 5) {
  install();
  const opts = { upload: sock.waUploadToServer, mediaUploadTimeoutMs: 60000 };
  const { stickerMessage } = await prepareWAMessageMedia(
    { sticker: webp, isAnimated: true, width: size, height: size, mimetype: 'image/webp' }, opts);
  stickerMessage.isAnimated = true;
  stickerMessage.width = size;
  stickerMessage.height = size;
  stickerMessage.mimetype = 'image/webp';
  stickerMessage.stickerSentTs = Date.now();

  const { audioMessage } = await prepareWAMessageMedia(
    { audio: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: Math.max(1, Math.ceil(seconds)) }, opts);
  if (!audioMessage || !audioMessage.mediaKey) throw new Error('audio upload failed');
  audioMessage.streamingSidecar = await streamingSidecar(ogg, audioMessage.mediaKey, audioMessage.fileEncSha256);

  const audio = { ...audioMessage };
  delete audio.ptt; delete audio.waveform; delete audio.contextInfo;
  const audioBytes = Buffer.concat([
    Buffer.from(proto.Message.AudioMessage.encode(proto.Message.AudioMessage.fromObject(audio)).finish()),
    lenField(17, lenField(74, Buffer.concat([varintField(1, 1), lenField(2, audioMessage.mediaKey)]))),
  ]);
  const stickerBytes = Buffer.from(proto.Message.StickerMessage.encode(proto.Message.StickerMessage.fromObject(stickerMessage)).finish());
  const wrapper = lenField(1, lenField(26, Buffer.concat([stickerBytes, lenField(26, audioBytes)])));

  // Baileys sees `stickerMessage` through the prototype (to send it as media/sticker),
  // but protobufjs only writes own properties: the sticker is only inside the wrapper.
  const message = Object.create({ stickerMessage });
  message.messageContextInfo = { messageSecret: crypto.randomBytes(32) };
  message[RAW] = [{ n: 134, bytes: wrapper }];

  const messageId = typeof generateMessageIDV2 === 'function' ? generateMessageIDV2(sock.user && sock.user.id) : generateMessageID();
  await sock.relayMessage(jid, message, { messageId });
  return { key: { remoteJid: jid, fromMe: true, id: messageId }, message };
}

module.exports = { install, sendSoundSticker, streamingSidecar };
