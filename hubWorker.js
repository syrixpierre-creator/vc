'use strict';
/**
 * QUEEN AKUMA — hub worker. Hosts a share of the bots in ONE process (lib/botContext.js),
 * so the heavy parts (Node, Baileys, Signal, WAProto…) are loaded once per worker instead
 * of once per bot. The manager runs one worker per CPU core (minus one), so the bots still
 * use every core and stay fast.
 *
 * manager -> worker: { t: 'start', n, dir, env } | { t: 'deliver', n, msg } | { t: 'kill', n, sig }
 * worker -> manager: { t: 'msg', n, msg } | { t: 'log', n, lines } | { t: 'exit', n, code } | { t: 'ready' } | { t: 'mem', rss, heap, bots }
 */
process.env.HUB_MODE = '1';
const path = require('path');
// the REAL channel to the manager, taken before botContext reroutes process.send for bots
const realSend = process.send.bind(process);
const realSetTimeout = setTimeout;
const bc = require('./lib/botContext');
bc.install();

const bots = new Map(); // number -> ctx
// always run outside any bot context (inside one, process.send / timers belong to the bot)
const send = (m) => bc.als.exit(() => { try { if (process.connected) realSend(m); } catch (_) {} });

// bot logs are batched (hundreds of lines/s across bots must not flood the IPC channel)
const pending = new Map();
setInterval(() => {
  for (const [n, lines] of pending) send({ t: 'log', n, lines });
  pending.clear();
}, 500).unref();
const log = (n, line) => { let a = pending.get(n); if (!a) pending.set(n, (a = [])); if (a.length < 400) a.push(line); };

function start({ n, dir, env }) {
  if (bots.has(n)) return;
  const ctx = bc.createContext({ number: n, dir, env: { ...env, HUB_MODE: '1' } });
  bots.set(n, ctx);
  ctx.log = (line) => log(n, line);
  ctx.ipc.on('to-manager', (msg) => send({ t: 'msg', n, msg }));
  ctx.ipc.once('exit', (code) => {
    bots.delete(n);
    bc.als.exit(() => realSetTimeout(() => { for (const [k, lines] of pending) if (k === n) { send({ t: 'log', n, lines }); pending.delete(k); } send({ t: 'exit', n, code }); }, 50));
  });
  setImmediate(() => {
    bc.run(ctx, () => {
      const idx = path.join(__dirname, 'index.js');
      try { require(idx); }
      catch (e) { if (!e || !e.sessionExit) { ctx.log('[hub] start failed: ' + (e && (e.stack || e.message))); ctx.stop(1); } }
    });
  });
}

process.on('message', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'start') return start(m);
  const ctx = bots.get(m.n);
  if (m.t === 'deliver' && ctx) { try { ctx.deliver(m.msg); } catch (_) {} }
  else if (m.t === 'kill' && ctx) { try { ctx.stop(m.sig === 'SIGKILL' ? 137 : 0); } catch (_) {} }
  else if (m.t === 'mem') {
    const u = process.memoryUsage();
    send({ t: 'mem', id: m.id, rss: u.rss, heap: u.heapUsed, bots: bots.size });
  }
});

// manager gone -> stop every bot cleanly and leave
const shutdown = () => {
  for (const ctx of bots.values()) { try { ctx.stop(0); } catch (_) {} }
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

send({ t: 'ready' });
