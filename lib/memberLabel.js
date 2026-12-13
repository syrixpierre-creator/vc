'use strict';
// Group member label ("member tag"): text shown next to the bot's own name in a group.
// protocolMessage GROUP_MEMBER_LABEL_CHANGE + <meta appdata="member_tag">, like
// Baileys' updateMemberLabel. showAdminBadge (MemberLabel field 3) is newer than the
// bundled proto, so it is written by a small encoder wrapper.
const { proto } = require('@whiskeysockets/baileys');

function install() {
  const ML = proto.MemberLabel;
  if (!ML || ML.__badgePatched) return;
  const orig = ML.encode;
  ML.encode = function encode(m, w) {
    const out = orig.call(this, m, w);
    if (m && Object.prototype.hasOwnProperty.call(m, 'showAdminBadge') && m.showAdminBadge != null) out.uint32(24).bool(!!m.showAdminBadge);
    return out;
  };
  Object.defineProperty(ML, '__badgePatched', { value: true });
}

async function setMemberLabel(sock, groupJid, label, showAdminBadge = false) {
  install();
  const memberLabel = { label: String(label || '').slice(0, 30), labelTimestamp: Math.floor(Date.now() / 1000) };
  if (showAdminBadge) memberLabel.showAdminBadge = true;
  return sock.relayMessage(groupJid, {
    protocolMessage: { type: proto.Message.ProtocolMessage.Type.GROUP_MEMBER_LABEL_CHANGE, memberLabel },
  }, { additionalNodes: [{ tag: 'meta', attrs: { tag_reason: 'user_update', appdata: 'member_tag' }, content: undefined }] });
}

module.exports = { setMemberLabel };
