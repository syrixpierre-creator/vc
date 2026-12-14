'use strict';
// WhatsApp now delivers statuses as <status> stanzas. Baileys only decrypts <message>
// stanzas, so statuses never reached messages.upsert (auto view/react did nothing) and
// the stanza was never acked (Baileys issue #2858: "Stream Errored (ack) every 50 min").
// Fix: ack it, then hand it to Baileys as a normal message from status@broadcast.
// Decrypting every status of every contact costs a lot of CPU with hundreds of bots.
// The stanza is always acked (stability); it is only decrypted when this bot uses
// auto view / auto react (STATUS_DECRYPT=1 forces it, e.g. for .savestatus from the store).
let wanted = { at: 0, value: false };
async function statusesWanted() {
  if (process.env.STATUS_DECRYPT === '1') return true;
  if (Date.now() - wanted.at < 30000) return wanted.value;
  let v = false;
  try {
    const a = require('../command/autostatus');
    v = !!((await a.isAutoStatusEnabled()) || (await a.isStatusReactionEnabled()));
  } catch (_) {}
  wanted = { at: Date.now(), value: v };
  return v;
}

function start(sock) {
  if (!sock || !sock.ws || sock.__statusBridge) return;
  sock.__statusBridge = true;
  sock.ws.on('CB:status', async (node) => {
    try {
      const a = node.attrs || {};
      const ack = { id: a.id, to: a.from, class: 'status' };
      if (a.participant) ack.participant = a.participant;
      try { await sock.sendNode({ tag: 'ack', attrs: ack }); } catch (_) {}

      if (!Array.isArray(node.content) || !node.content.some((c) => c && c.tag === 'enc')) return;
      if (!(await statusesWanted())) return;
      const attrs = { ...a, from: 'status@broadcast' };
      const author = a.participant || (a.from !== 'status@broadcast' ? a.from : null);
      if (author) attrs.participant = author; else delete attrs.participant;
      for (const k of Object.keys(attrs)) if (attrs[k] === undefined) delete attrs[k];
      sock.ws.emit('CB:message', { ...node, tag: 'message', attrs });
    } catch (_) {}
  });
}
module.exports = { start };
