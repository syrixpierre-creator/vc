'use strict';
// Group status: a status shown only inside one group (ring on the group).
// Message.groupStatusMessageV2 { message: <image|video|audio|text> } with
// contextInfo.isGroupStatus. Ported from @synacwave/baileys lib/Utils/status-utils.js
// (MIT © Rajeh Taher/WhiskeySockets, Synacwave).
const { prepareWAMessageMedia, generateWAMessageFromContent, generateMessageIDV2, generateMessageID, jidNormalizedUser } = require('@whiskeysockets/baileys');

const SOURCE = { image: 0, video: 1, audio: 3, text: 4 };

function contextInfo(kind) {
  return {
    isGroupStatus: true,
    statusSourceType: SOURCE[kind] ?? 0,
    pairedMediaType: 0,
    statusAttributions: [{ type: 6 }],
  };
}
const argb = (hex) => (0xff000000 | parseInt(String(hex || '23313a').replace(/^#/, ''), 16)) >>> 0;

/** content: { image|video|audio: Buffer, caption?, text?, background? } */
async function sendGroupStatus(sock, groupJid, content) {
  if (!String(groupJid).endsWith('@g.us')) throw new Error('not a group');
  let inner;
  const kind = content.image ? 'image' : content.video ? 'video' : content.audio ? 'audio' : 'text';
  if (kind === 'text') {
    if (!content.text) throw new Error('empty status');
    inner = { extendedTextMessage: { text: content.text, font: 1, backgroundArgb: argb(content.background), contextInfo: contextInfo('text') } };
  } else {
    const input = kind === 'image' ? { image: content.image, caption: content.caption }
      : kind === 'video' ? { video: content.video, caption: content.caption }
      : { audio: content.audio, mimetype: content.mimetype || 'audio/ogg; codecs=opus', ptt: true };
    inner = await prepareWAMessageMedia(input, { upload: sock.waUploadToServer, mediaUploadTimeoutMs: 120000 });
    const node = inner[kind + 'Message'];
    node.contextInfo = contextInfo(kind);
    if (kind === 'audio') node.backgroundArgb = argb(content.background);
  }
  const msg = generateWAMessageFromContent(groupJid, { groupStatusMessageV2: { message: inner } }, {
    userJid: jidNormalizedUser(sock.user.id),
    messageId: typeof generateMessageIDV2 === 'function' ? generateMessageIDV2(sock.user.id) : generateMessageID(),
  });
  await sock.relayMessage(groupJid, msg.message, { messageId: msg.key.id });
  return msg;
}

module.exports = { sendGroupStatus };
