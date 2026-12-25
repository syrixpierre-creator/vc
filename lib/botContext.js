'use strict';
/**
 * QUEEN AKUMA — HUB MODE: every bot runs inside ONE Node process (like INCONNU XD).
 *
 * The bot code was written for "one process = one bot": it reads/writes ./data,
 * ./session, baileys_store.*, reads process.env.OWNER_NUMBER, calls process.exit…
 * Instead of rewriting ~1000 commands, each bot runs inside its own *context*
 * (AsyncLocalStorage). While code runs for a bot:
 *   - file paths of the bot's private files (data/, session/, temp/, store files…)
 *     are redirected to instances/<number>/…            (fs is patched once)
 *   - process.env shows the bot's own variables (OWNER_NUMBER, PAIRING_NUMBER…)
 *   - timers are remembered, so stopping a bot clears them
 *   - process.exit() stops THAT bot only, never the whole hub
 *   - process.send / 'message' go through an in-process channel to the manager
 * Outside any bot context everything behaves normally.
 */
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { EventEmitter } = require('events');
const { fileURLToPath } = require('url');

const ROOT = path.resolve(__dirname, '..');
const als = new AsyncLocalStorage();
const HUB = process.env.HUB_MODE === '1';

// top-level names that belong to each bot (same list as manager/instances.js PRIVATE)
const PRIVATE_TOP = new Set(['command', 'store-plugins', 'assets', 'data', 'session', 'temp', 'tmp', 'baileys_store.json', 'eplugins', 'logs', 'bot.log', 'manager.pid']);
const isDbFile = (name) => /\.(db|sqlite3?)(-wal|-shm|-journal)?$/i.test(name);

function current() { return als.getStore() || null; }
function run(ctx, fn) { return als.run(ctx, fn); }
function exitSession() { return als.exit.bind(als); }

/** Map a path of the code folder to the current bot's folder when it is a private file. */
function mapPath(p) {
  const c = als.getStore();
  if (!c || !c.dir || p == null) return p;
  let s;
  if (typeof p === 'string') s = p;
  else if (p instanceof URL) { if (p.protocol !== 'file:') return p; s = fileURLToPath(p); }
  else if (Buffer.isBuffer(p)) s = p.toString();
  else return p;
  // relative paths: a bot's working directory is its own folder, as when it had its own process
  if (s && !path.isAbsolute(s)) return path.join(c.dir, s);
  const abs = path.resolve(s);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) return p;
  const rel = abs.slice(ROOT.length + 1);
  if (!rel) return p;
  const top = rel.split(path.sep)[0];
  if (top === 'instances') return p;
  if (PRIVATE_TOP.has(top) || isDbFile(top)) return path.join(c.dir, rel);
  return p;
}

// ───────────── install (hub only, once) ─────────────
let installed = false;
class SessionExit extends Error { constructor(code) { super('session exit ' + code); this.sessionExit = true; this.code = code; } }

function patchFs() {
  const one = ['access', 'appendFile', 'chmod', 'chown', 'createReadStream', 'createWriteStream', 'exists', 'lchown', 'lstat',
    'mkdir', 'mkdtemp', 'open', 'opendir', 'readdir', 'readFile', 'readlink', 'realpath', 'rm', 'rmdir', 'stat', 'statfs', 'truncate',
    'unlink', 'utimes', 'watch', 'watchFile', 'unwatchFile', 'writeFile'];
  const two = ['copyFile', 'cp', 'link', 'rename', 'symlink'];
  const wrap1 = (obj, name) => {
    const orig = obj[name];
    if (typeof orig !== 'function' || orig.__hub) return;
    const f = function (p, ...rest) { return orig.call(this, mapPath(p), ...rest); };
    Object.assign(f, orig); f.__hub = true;
    if (orig.native) f.native = function (p, ...rest) { return orig.native.call(this, mapPath(p), ...rest); };
    obj[name] = f;
  };
  const wrap2 = (obj, name) => {
    const orig = obj[name];
    if (typeof orig !== 'function' || orig.__hub) return;
    const f = function (a, b, ...rest) { return orig.call(this, mapPath(a), mapPath(b), ...rest); };
    f.__hub = true;
    obj[name] = f;
  };
  for (const n of one) { wrap1(fs, n); wrap1(fs, n + 'Sync'); if (fs.promises) wrap1(fs.promises, n); }
  for (const n of two) { wrap2(fs, n); wrap2(fs, n + 'Sync'); if (fs.promises) wrap2(fs.promises, n); }
  // existsSync has no async twin in the list above
  wrap1(fs, 'existsSync');
}

function patchEnv() {
  const base = process.env;
  const proxy = new Proxy(base, {
    // Inside a bot ONLY its own variables exist (the manager already gives it the common ones).
    // Falling back to the server's variables showed TG_BOT_TOKEN, ADMIN_PASSWORD… to every bot:
    // 400 bots then answered on the same Telegram bot.
    get(t, k) { const c = als.getStore(); return c && c.env ? (typeof k === 'string' && Object.prototype.hasOwnProperty.call(c.env, k) ? c.env[k] : Object.prototype[k]) : t[k]; },
    set(t, k, v) { const c = als.getStore(); if (c && c.env) { c.env[k] = String(v); return true; } t[k] = String(v); return true; },
    has(t, k) { const c = als.getStore(); return c && c.env ? k in c.env : k in t; },
    deleteProperty(t, k) { const c = als.getStore(); if (c && c.env) { delete c.env[k]; return true; } delete t[k]; return true; },
    ownKeys(t) { const c = als.getStore(); return c && c.env ? Reflect.ownKeys(c.env) : Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, k) {
      const c = als.getStore(), e = c && c.env ? c.env : t;
      return Object.prototype.hasOwnProperty.call(e, k) ? { value: e[k], writable: true, enumerable: true, configurable: true } : undefined;
    },
  });
  process.env = proxy;
}

function patchTimers() {
  const origI = global.setInterval, origT = global.setTimeout;
  const origCI = global.clearInterval, origCT = global.clearTimeout;
  const owner = new WeakMap(); // timer handle -> { ctx, entry } (so clear* forgets it)
  global.setInterval = function (...args) {
    const h = origI.apply(this, args);
    const c = als.getStore();
    if (c && c.stopped) { origCI.call(this, h); return h; }
    if (c && c.timers) { const entry = { h, kind: 'i' }; c.timers.add(entry); if (h && typeof h === 'object') owner.set(h, { c, entry }); }
    return h;
  };
  const forget = (h) => { if (h && typeof h === 'object') { const o = owner.get(h); if (o) { o.c.timers.delete(o.entry); owner.delete(h); } } };
  global.clearInterval = function (h) { forget(h); return origCI.call(this, h); };
  global.clearTimeout = function (h) { forget(h); return origCT.call(this, h); };
  global.setTimeout = function (fn, ...rest) {
    const c = als.getStore();
    if (!c || !c.timers || typeof fn !== 'function') return origT.call(this, fn, ...rest);
    if (c.stopped) return origT.call(this, () => {}, 0); // stopped bot: nothing runs any more
    const entry = { h: null, kind: 't' };
    entry.h = origT.call(this, (...a) => { c.timers.delete(entry); return fn(...a); }, ...rest);
    c.timers.add(entry);
    if (entry.h && typeof entry.h === 'object') owner.set(entry.h, { c, entry });
    return entry.h;
  };
  // util.promisify(setTimeout) keeps working
  const custom = require('util').promisify.custom;
  Object.defineProperty(global.setTimeout, custom, { configurable: true, value: (ms, v) => new Promise((r) => global.setTimeout(r, ms, v)) });
}

function patchProcess() {
  const realCwd = process.cwd.bind(process);
  process.cwd = () => { const c = als.getStore(); return c && c.dir ? c.dir : realCwd(); };
  const realExit = process.exit.bind(process);
  process.exit = function (code) {
    const c = als.getStore();
    if (c && c.stop) { c.stop(code == null ? 0 : code); throw new SessionExit(code); }
    return realExit(code);
  };
  // process.send / process.on('message'|'disconnect') inside a bot -> its own channel
  const realOn = process.on.bind(process);
  process.on = function (ev, fn) {
    const c = als.getStore();
    if (c && c.ipc && (ev === 'message' || ev === 'disconnect')) { c.ipc.on(ev, fn); return process; }
    // signal / crash handlers registered by each bot copy would pile up: keep the hub's own
    if (c && /^(SIGINT|SIGTERM|exit|beforeExit|uncaughtException|unhandledRejection)$/.test(ev)) return process;
    return realOn(ev, fn);
  };
  process.addListener = process.on;
  const realSend = process.send;
  Object.defineProperty(process, 'send', {
    configurable: true,
    get() {
      const c = als.getStore();
      if (c && c.ipc) return (msg) => { c.ipc.emit('to-manager', msg); return true; };
      return realSend;
    },
    set(v) { /* keep ours */ },
  });
  realOn('uncaughtException', (e) => { if (e && e.sessionExit) return; console.error('[hub] uncaught:', e && (e.stack || e.message || e)); });
  realOn('unhandledRejection', (e) => { if (e && e.sessionExit) return; console.error('[hub] unhandled:', e && (e.message || e)); });
}

// ffmpeg, yt-dlp… started by a bot run in that bot's folder and get its real file paths
function patchChildProcess() {
  const cp = require('child_process');
  const custom = require('util').promisify.custom;
  const priv = new RegExp(ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/(?=(?:data|session|temp|tmp)(?:[/"\'\\s]|$))', 'g');
  const fixCmd = (c, s) => (typeof s === 'string' ? s.replace(priv, c.dir + '/') : s);
  const opts = (c, o) => ({ ...(o || {}), cwd: o && o.cwd ? mapPath(o.cwd) : c.dir });
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']) {
    const orig = cp[name];
    const f = function (file, ...rest) {
      const c = als.getStore();
      if (!c || !c.dir) return orig.call(this, file, ...rest);
      const args = Array.isArray(rest[0]) ? rest.shift().map((a) => fixCmd(c, a)) : (rest[0] == null && rest.length ? (rest.shift(), []) : []);
      const o = rest[0] && typeof rest[0] === 'object' ? rest.shift() : (rest[0] == null && rest.length ? (rest.shift(), {}) : {});
      return orig.call(this, file, args, opts(c, o), ...rest);
    };
    cp[name] = f;
  }
  for (const name of ['exec', 'execSync']) {
    const orig = cp[name];
    cp[name] = function (cmd, ...rest) {
      const c = als.getStore();
      if (!c || !c.dir) return orig.call(this, cmd, ...rest);
      const o = rest[0] && typeof rest[0] === 'object' ? rest.shift() : (rest[0] == null && rest.length ? (rest.shift(), {}) : {});
      return orig.call(this, fixCmd(c, cmd), opts(c, o), ...rest);
    };
  }
  // promisify(exec) / promisify(execFile) -> { stdout, stderr }
  for (const name of ['exec', 'execFile']) {
    const f = cp[name];
    Object.defineProperty(f, custom, { configurable: true, value: (...a) => {
      let child;
      const p = new Promise((res, rej) => { child = f(...a, (err, stdout, stderr) => (err ? rej(Object.assign(err, { stdout, stderr })) : res({ stdout, stderr }))); });
      p.child = child;
      return p;
    } });
  }
}

// libsignal keeps ONE job queue per contact for the whole process, and runs every queued job in
// the context of whoever started the queue. With several bots in the process, a job of bot B
// (message from a contact both know) ran as bot A: B's Signal keys were read from / written to
// A's session folder. Both sessions were damaged and the bots could not stay connected.
// Now: one queue per bot, and each job always runs in the context of its own bot.
function patchSignalQueue() {
  const { createRequire } = require('module');
  const { AsyncResource } = require('async_hooks');
  const file = createRequire(createRequire(__filename).resolve('@whiskeysockets/baileys')).resolve('libsignal/src/queue_job.js');
  const orig = require(file);
  if (orig.__hub) return;
  const f = function (bucket, job) {
    const c = als.getStore();
    if (!c) return orig(bucket, job);
    const bound = AsyncResource.bind(job);
    return orig(`${c.number}|${bucket}`, () => bound());
  };
  f.__hub = true;
  require.cache[file].exports = f;
}

// console output of a bot goes to that bot's log (panel / bot.log), not to the
// hub output (100 bots printing everything is what flooded the logs before)
function patchConsole() {
  const util = require('util');
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
    const orig = console[m].bind(console);
    console[m] = (...a) => {
      const c = als.getStore();
      if (c && c.log) { try { c.log(util.format(...a)); } catch (_) {} return; }
      orig(...a);
    };
  }
}

// Each bot gets its OWN copy of the bot's code modules (lib/, command/, index.js,
// settings.js…): their in-memory state (caches, flags, loaded JSON) can never mix
// between bots. npm packages (Baileys, axios…) — the heavy part — stay shared:
// they are loaded once for all bots, which is where the RAM is saved.
// `global.xxx = …` in the bot code (game data, warnings, caches…) must not be shared
// by all the bots of a hub: each bot's code modules get their own `global`, which
// falls back to the real one for everything they did not set (Buffer, setTimeout…).
// Old commands also use those names as free variables (`fakeSender`, `exec`, `db`…): each name
// set by a bot gets an accessor on the real global that returns the value of the bot running.
const routed = new Set();
const NONE = Object.create(null);
const ownOf = () => { const c = als.getStore(); return (c && c.globalOwn) || NONE; };
function route(k) {
  if (typeof k !== 'string' || routed.has(k) || k in globalThis) return;
  routed.add(k);
  Object.defineProperty(globalThis, k, { configurable: true, enumerable: false, get: () => ownOf()[k], set: (v) => { const o = ownOf(); if (o !== NONE) o[k] = v; } });
}
function botGlobal(c) {
  if (c.global) return c.global;
  const own = Object.create(null);
  c.globalOwn = own;
  const real = (k) => k in globalThis && !routed.has(k);
  c.global = new Proxy(own, {
    get(t, k) { if (k in t) return t[k]; if (k === 'global' || k === 'globalThis') return c.global; return real(k) ? globalThis[k] : undefined; },
    set(t, k, v) { route(k); t[k] = v; return true; },
    defineProperty(t, k, d) { route(k); return Reflect.defineProperty(t, k, { ...d, configurable: true }); },
    has(t, k) { return k in t || real(k); },
    deleteProperty(t, k) { delete t[k]; return true; },
    ownKeys(t) { return [...new Set([...Reflect.ownKeys(globalThis).filter((k) => !routed.has(k)), ...Reflect.ownKeys(t)])]; },
    getOwnPropertyDescriptor(t, k) {
      if (k in t) return Reflect.getOwnPropertyDescriptor(t, k);
      const d = real(k) ? Reflect.getOwnPropertyDescriptor(globalThis, k) : undefined;
      return d ? { ...d, configurable: true } : undefined;
    },
  });
  return c.global;
}
// Each file is compiled ONCE per process; every bot then only gets its own instance of it
// (own variables, shared machine code). Compiling again for each bot froze the worker.
const scripts = new Map(); // filename -> { content, fn }
function compileWithBotGlobal(Module, c) {
  const vm = require('vm');
  const dyn = vm.constants && vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER;
  return function _compile(content, filename) {
    let hit = scripts.get(filename);
    if (!hit || hit.content !== content) {
      let src = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
      if (src.startsWith('#!')) src = '//' + src;
      const opt = { filename, ...(dyn ? { importModuleDynamically: dyn } : {}) };
      hit = { content, script: new vm.Script('(function (exports, require, module, __filename, __dirname, global) {' + src + '\n})', opt) };
      scripts.set(filename, hit);
    }
    const fn = hit.script.runInThisContext();
    const mod = this;
    const req = function require(id) { return mod.require(id); };
    req.resolve = (r, o) => Module._resolveFilename(r, mod, false, o);
    req.resolve.paths = (r) => Module._resolveLookupPaths(r, mod);
    req.cache = Module._cache;
    req.main = process.mainModule;
    req.extensions = Module._extensions;
    return fn.call(mod.exports, mod.exports, req, mod, filename, path.dirname(filename), botGlobal(c));
  };
}

function patchModules() {
  const Module = require('module');
  const SELF = __filename;
  const origLoad = Module._load;
  const scoped = (f) => typeof f === 'string' && f.startsWith(ROOT + path.sep) && f !== SELF
    && !f.includes(path.sep + 'node_modules' + path.sep)
    && !f.startsWith(path.join(ROOT, 'manager') + path.sep) && f !== path.join(ROOT, 'manager.js');
  Module._load = function (request, parent, isMain) {
    const c = als.getStore();
    if (!c || !c.modules) return origLoad.apply(this, arguments);
    let filename;
    try { filename = Module._resolveFilename(request, parent, isMain); }
    catch (_) {
      // a plugin installed by this bot only (instances/<number>/command/…)
      const own = path.isAbsolute(String(request)) ? mapPath(request) : request;
      if (own === request) return origLoad.apply(this, arguments);
      filename = Module._resolveFilename(own, parent, isMain);
    }
    if (!scoped(filename)) return origLoad.apply(this, arguments);
    const hit = c.modules.get(filename);
    if (hit) return hit.exports;
    const m = new Module(filename, parent);
    m.filename = filename;
    m.paths = Module._nodeModulePaths(path.dirname(filename));
    if (filename.endsWith('.js')) m._compile = compileWithBotGlobal(Module, c);
    c.modules.set(filename, m);
    let ok = false;
    try { m.load(filename); m.loaded = true; ok = true; } finally { if (!ok) c.modules.delete(filename); }
    return m.exports;
  };
}

// Baileys creates one AsyncLocalStorage per CONNECTION and Node never forgets one that was used:
// every promise of the process then goes through all of them. After a night of reconnections a
// worker spent 40% of its CPU there (and as much cleaning the memory it filled).
// Now all of them share a single native one: the cost no longer grows with reconnections.
function patchAsyncStorage() {
  const hooks = require('async_hooks');
  const root = new AsyncLocalStorage(), EMPTY = new Map();
  const frame = (key, store) => { const m = new Map(root.getStore() || EMPTY); if (store === undefined) m.delete(key); else m.set(key, store); return m; };
  class SharedStorage {
    static bind(fn) { return AsyncLocalStorage.bind(fn); }
    static snapshot() { return AsyncLocalStorage.snapshot(); }
    getStore() { const m = root.getStore(); return m && m.get(this); }
    run(store, fn, ...args) { return root.run(frame(this, store), fn, ...args); }
    exit(fn, ...args) { return root.run(frame(this), fn, ...args); }
    enterWith(store) { root.enterWith(frame(this, store)); }
    disable() { this.enterWith(undefined); }
  }
  Object.defineProperty(hooks, 'AsyncLocalStorage', { configurable: true, enumerable: true, value: SharedStorage });
}

function install() {
  if (installed || !HUB) return;
  installed = true;
  patchAsyncStorage(); // before Baileys is loaded
  patchSignalQueue();
  patchModules();
  patchConsole();
  patchFs();
  patchEnv();
  patchTimers();
  patchProcess();
  patchChildProcess();
  // ESM packages (Baileys) that import { readFile… } from 'fs' see the patched functions too
  require('module').syncBuiltinESMExports();
}

/**
 * Create a bot context. opts: { number, dir, env }.
 * The returned ctx is an EventEmitter-like host for the manager:
 *   ctx.ipc 'to-manager' events  = what the bot sends to the manager
 *   ctx.deliver(msg)             = manager -> bot ('message')
 *   ctx.stop(code)               = stop this bot (timers cleared, socket closed)
 */
function createContext({ number, dir, env }) {
  const ipc = new EventEmitter();
  ipc.setMaxListeners(100);
  const ctx = {
    number, dir, env: { ...(env || {}) }, ipc, timers: new Set(), stopped: false,
    sockets: new Set(), store: null, settings: null, data: {}, modules: new Map(),
    deliver(msg) { als.run(ctx, () => ipc.emit('message', msg)); },
    stop(code) {
      if (ctx.stopped) return;
      ctx.stopped = true;
      for (const t of ctx.timers) { try { t.kind === 'i' ? clearInterval(t.h) : clearTimeout(t.h); } catch (_) {} }
      ctx.timers.clear();
      for (const s of ctx.sockets) {
        try { s.ev && s.ev.removeAllListeners && s.ev.removeAllListeners(); } catch (_) {}
        try { s.end && s.end(undefined); } catch (_) {}
        try { s.ws && s.ws.close && s.ws.close(); } catch (_) {}
      }
      ctx.sockets.clear();
      try { if (ctx.flushKeys) als.run(ctx, ctx.flushKeys); } catch (_) {}
      try { if (ctx.store && ctx.store.close) ctx.store.close(); } catch (_) {}
      setTimeout(() => { try { ctx.modules.clear(); } catch (_) {} }, 5000);
      try { als.run(ctx, () => ipc.emit('disconnect')); } catch (_) {}
      ipc.emit('exit', code == null ? 0 : code);
    },
  };
  return ctx;
}

const shared = {}; // read-only data common to all the bots of this process
module.exports = { shared, HUB, ROOT, als, current, run, mapPath, install, createContext, SessionExit, exitSession };
