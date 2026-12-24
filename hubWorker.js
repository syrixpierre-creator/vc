'use strict';
/**
 * QUEEN AKUMA — hub worker. Hosts a share of the bots in ONE process (lib/botContext.js),
 * so the heavy parts (Node, Baileys, Signal, WAProto…) are loaded once per worker instead
 * of once per bot. Few bots per worker (HUB_BOTS_PER_WORKER, default 8): a slow or crashed bot
 * can only disturb those. Bots of a worker start ONE AT A TIME, when the event loop is free.
 *
 * manager -> worker: { t: 'start', n, dir, env } | { t: 'deliver', n, msg } | { t: 'kill', n, sig }
 * worker -> manager: { t: 'msg', n, msg } | { t: 'log', n, lines } | { t: 'exit', n, code } | { t: 'ready' } | { t: 'hb', rss, lag }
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

// ── start queue: the next bot starts once the previous one is connected (or after 10 s)
// and the event loop is calm, so the bots already connected keep answering WhatsApp's pings.
const queue = [];
let starting = null; // { n, until }
const loop = require('perf_hooks').monitorEventLoopDelay({ resolution: 20 });
loop.enable();
let lastTick = Date.now(), lagNow = 0;
setInterval(() => { const t = Date.now(); lagNow = Math.max(0, t - lastTick - 250); lastTick = t; pump(); }, 250);
function pump() {
  if (starting && Date.now() < starting.until && bots.has(starting.n)) return;
  starting = null;
  if (!queue.length || lagNow > 150) return;
  const m = queue.shift();
  starting = { n: m.n, until: Date.now() + 10000 };
  start(m);
}
// heartbeat: the manager restarts a worker that no longer answers
setInterval(() => {
  send({ t: 'hb', rss: Math.round(process.memoryUsage().rss / 1048576), lag: Math.round(loop.max / 1e6), p99: Math.round(loop.percentile(99) / 1e6) });
  loop.reset();
}, 10000);

function start({ n, dir, env }) {
  if (bots.has(n)) return;
  const ctx = bc.createContext({ number: n, dir, env: { ...env, HUB_MODE: '1' } });
  bots.set(n, ctx);
  ctx.log = (line) => log(n, line);
  ctx.ipc.on('to-manager', (msg) => {
    if (msg && msg.type === 'status' && msg.status === 'connected' && starting && starting.n === n) starting = null;
    send({ t: 'msg', n, msg });
  });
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
  if (m.t === 'start') { if (!queue.some((q) => q.n === m.n)) queue.push(m); return; }
  if (m.t === 'kill') {
    const i = queue.findIndex((q) => q.n === m.n);
    if (i >= 0) { queue.splice(i, 1); return send({ t: 'exit', n: m.n, code: 0 }); }
  }
  const ctx = bots.get(m.n);
  if (m.t === 'deliver' && ctx) { try { ctx.deliver(m.msg); } catch (_) {} }
  else if (m.t === 'kill' && ctx) { try { ctx.stop(m.sig === 'SIGKILL' ? 137 : 0); } catch (_) {} }
});

// manager gone -> stop every bot cleanly and leave
let leaving = false;
const shutdown = () => {
  if (leaving) return;
  leaving = true; queue.length = 0;
  for (const ctx of bots.values()) { try { ctx.stop(0); } catch (_) {} }
  // time for the session files being written (atomic writes: a kill cannot damage them)
  setTimeout(() => process.exit(0), 800);
};
process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

send({ t: 'ready' });
