'use strict';
// WhatsApp now delivers statuses as <status> stanzas. Baileys only decrypts <message>
// stanzas, so statuses never reached messages.upsert (auto view/react did nothing) and
// the stanza was never acked (Baileys issue #2858: "Stream Errored (ack) every 50 min").
// Fix: ack it, then hand it to Baileys as a normal message from status@broadcast.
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
      const attrs = { ...a, from: 'status@broadcast' };
      const author = a.participant || (a.from !== 'status@broadcast' ? a.from : null);
      if (author) attrs.participant = author; else delete attrs.participant;
      for (const k of Object.keys(attrs)) if (attrs[k] === undefined) delete attrs[k];
      sock.ws.emit('CB:message', { ...node, tag: 'message', attrs });
    } catch (_) {}
  });
}
module.exports = { start };
