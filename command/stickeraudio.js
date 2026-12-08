'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const { writeExifVid } = require('../lib/exif');
const settings = require('../settings');
const { sendSoundSticker } = require('../lib/soundSticker');

const MAX_SEC = 5;

function unwrap(m) {
  let cur = m;
  for (let i = 0; i < 6 && cur; i++) {
    const inner = cur.viewOnceMessageV2?.message || cur.viewOnceMessage?.message
      || cur.ephemeralMessage?.message || cur.documentWithCaptionMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
}

function ffmpeg(args) {
  return new Promise((ok, ko) => execFile('ffmpeg', args, { timeout: 90000, maxBuffer: 1 << 24 }, (e) => (e ? ko(e) : ok())));
}

module.exports = {
  command: 'stickeraudio',
  aliases: [],
  category: 'sticker',
  description: 'Reply to a video: sticker with sound (tap 🔊 to play)',
  usage: '.stickeraudio (reply to a video)',

  async handler(sock, message, args, context = {}) {
    const chatId = context.chatId || message.key.remoteJid;
    const root = unwrap(message.message) || {};
    const ci = root.extendedTextMessage?.contextInfo;
    const quoted = unwrap(ci?.quotedMessage);
    const video = quoted?.videoMessage;
    if (!video) {
      return sock.sendMessage(chatId, { text: '📌 *Usage:* reply to a video with .stickeraudio' }, { quoted: message });
    }

    await sock.sendMessage(chatId, { react: { text: '⏳', key: message.key } }).catch(() => {});
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const inFile = path.join(os.tmpdir(), `sa-${id}.mp4`);
    const audioFile = path.join(os.tmpdir(), `sa-${id}.ogg`);
    let stickerFile = null;
    try {
      const buffer = await downloadMediaMessage(
        { key: { remoteJid: chatId, id: ci.stanzaId, participant: ci.participant }, message: { videoMessage: video } },
        'buffer', {}, { reuploadRequest: sock.updateMediaMessage },
      );
      fs.writeFileSync(inFile, buffer);

      stickerFile = await writeExifVid(buffer, { packname: settings.packname, author: settings.author });
      const webp = fs.readFileSync(stickerFile);

      let hasAudio = true;
      try {
        const step1 = audioFile + '.1.ogg';
        await ffmpeg(['-y', '-v', 'error', '-i', inFile, '-vn', '-t', String(MAX_SEC), '-c:a', 'libopus', '-b:a', '64k', step1]);
        await ffmpeg(['-y', '-v', 'error', '-i', step1, '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', audioFile]);
        try { fs.unlinkSync(step1); } catch (_) {}
        hasAudio = fs.existsSync(audioFile) && fs.statSync(audioFile).size > 1000;
      } catch (_) { hasAudio = false; }

      if (!hasAudio) {
        await sock.sendMessage(chatId, { sticker: webp }, { quoted: message });
        await sock.sendMessage(chatId, { text: '🔇 This video has no sound — normal sticker sent.' }, { quoted: message });
      } else {
        try {
          await sendSoundSticker(sock, chatId, webp, fs.readFileSync(audioFile), 320, MAX_SEC);
        } catch (e) {
          console.log('[stickeraudio] native sound sticker failed:', e && e.message);
          const sent = await sock.sendMessage(chatId, { sticker: webp }, { quoted: message });
          await sock.sendMessage(chatId, { audio: fs.readFileSync(audioFile), mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: sent || message });
        }
      }
      await sock.sendMessage(chatId, { react: { text: '✅', key: message.key } }).catch(() => {});
    } catch (e) {
      await sock.sendMessage(chatId, { react: { text: '❌', key: message.key } }).catch(() => {});
      await sock.sendMessage(chatId, { text: '❌ Could not make the sticker: ' + (e.message || e) }, { quoted: message });
    } finally {
      for (const f of [inFile, audioFile, stickerFile]) { try { if (f) fs.unlinkSync(f); } catch (_) {} }
    }
  },
};
