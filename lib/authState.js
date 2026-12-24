'use strict';
/**
 * QUEEN AKUMA — safe session files (replaces Baileys' useMultiFileAuthState; same files,
 * same format, so existing sessions are used as they are).
 *  - ABSOLUTE folder, fixed when the bot starts: whatever code calls it, a bot can only
 *    ever read/write its own session (hub mode);
 *  - atomic writes (temp file + rename): a kill / full disk never leaves a half-written file;
 *  - creds.json.bak: last good linked credentials, used if creds.json is damaged;
 *  - damaged creds without backup -> error, NEVER replaced by new empty credentials.
 */
const fs = require('fs');
const path = require('path');
const fsp = fs.promises;

const pending = new Set(); // writes in progress in this process

// Group keys RECEIVED from other members change at every group message: each file is written at
// once the first time, then at most every 30 s. A crash can only lose steps that Signal does again
// by itself (a receiver catches up from an older key). The bot's own keys, sessions and creds are
// always written at once.
const LAZY_MS = 30000;
const lazy = new Map(); // file -> { at, v (newer value not written yet), write }
let lazyTimer = null;
function writeLazy(all) {
  const now = Date.now();
  for (const [file, l] of lazy) {
    if (l.v !== undefined) { if (all || now - l.at >= LAZY_MS) { const v = l.v; l.v = undefined; l.at = now; l.write(v).catch(() => {}); } }
    else if (now - l.at >= LAZY_MS) lazy.delete(file);
  }
}
const fixName = (f) => f.replace(/\//g, '__').replace(/:/g, '-');

function parseCreds(txt, reviver) {
  const c = JSON.parse(txt, reviver);
  if (!c || !c.noiseKey || !c.signedIdentityKey || !c.signedPreKey) throw new Error('incomplete creds');
  return c;
}

/** creds.json missing/damaged but a good backup exists -> put the backup back. Returns true if restored. */
function restoreCredsIfDamaged(folder) {
  const dir = path.resolve(folder), file = path.join(dir, 'creds.json'), bak = file + '.bak';
  try { parseCreds(fs.readFileSync(file, 'utf8')); return false; } catch (_) {}
  try {
    const good = fs.readFileSync(bak, 'utf8');
    parseCreds(good);
    if (fs.existsSync(file)) fs.renameSync(file, file + '.damaged');
    fs.writeFileSync(file + '.tmp', good);
    fs.renameSync(file + '.tmp', file);
    return true;
  } catch (_) { return false; }
}

async function useSafeAuthState(folder) {
  const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');
  const dir = path.resolve(folder);
  try { const c = require('./botContext').current(); if (c) c.flushKeys = () => writeLazy(true); } catch (_) {} // hub: one bot stopped alone
  await fsp.mkdir(dir, { recursive: true });

  const chains = new Map(); // one operation at a time per file
  const locked = (name, fn) => {
    const p = (chains.get(name) || Promise.resolve()).then(fn, fn);
    const tail = p.catch(() => {});
    chains.set(name, tail);
    pending.add(tail);
    tail.then(() => { pending.delete(tail); if (chains.get(name) === tail) chains.delete(name); });
    return p;
  };
  const atomicWrite = async (file, txt) => {
    await fsp.writeFile(file + '.tmp', txt);
    await fsp.rename(file + '.tmp', file);
  };
  const write = (data, name) => {
    const file = path.join(dir, fixName(name));
    const txt = JSON.stringify(data, BufferJSON.replacer); // state as it is now
    return locked(name, () => atomicWrite(file, txt));
  };
  const waiting = (name) => { const l = lazy.get(path.join(dir, fixName(name))); return l && l.v !== undefined ? l.v : null; };
  const read = (name) => waiting(name) !== null ? Promise.resolve(waiting(name)) : locked(name, async () => {
    try { return JSON.parse(await fsp.readFile(path.join(dir, fixName(name)), 'utf8'), BufferJSON.reviver); }
    catch (_) { return null; }
  });
  const writeKey = (cat, id, v, name) => {
    const file = path.join(dir, fixName(name)), l = lazy.get(file);
    const me = [creds.me && creds.me.id, creds.me && creds.me.lid].map((j) => String(j || '').split(/[:@]/)[0]).filter(Boolean);
    const sender = String(id.split('::')[1] || '').split('_')[0];
    if (cat !== 'sender-key' || !me.length || !sender || me.includes(sender)) { if (l) lazy.delete(file); return write(v, name); }
    if (l && Date.now() - l.at < LAZY_MS) { l.v = v; return null; }
    lazy.set(file, { at: Date.now(), v: undefined, write: (x) => write(x, name) });
    if (!lazyTimer) { lazyTimer = setInterval(() => writeLazy(false), 5000); if (lazyTimer.unref) lazyTimer.unref(); }
    return write(v, name);
  };
  const remove = (name) => (lazy.delete(path.join(dir, fixName(name))), locked(name, () => fsp.unlink(path.join(dir, fixName(name))).catch(() => {})));

  restoreCredsIfDamaged(dir);
  const credsFile = path.join(dir, 'creds.json');
  let creds, raw = null;
  try { raw = await fsp.readFile(credsFile, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; } // e.g. too many open files: retry later, do not reset
  if (raw !== null) {
    try { creds = parseCreds(raw, BufferJSON.reviver); }
    catch (e) { throw new Error(`session damaged (${credsFile}: ${e.message}) — kept, not replaced`); }
    if (creds.registered) await atomicWrite(credsFile + '.bak', raw).catch(() => {});
  } else creds = initAuthCreds();
  let bakAt = Date.now(), bakDone = !!creds.registered;

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(ids.map(async (id) => {
            let v = await read(`${type}-${id}.json`);
            if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[id] = v;
          }));
          return out;
        },
        set: async (data) => {
          const tasks = [];
          for (const cat in data) for (const id in data[cat]) {
            const v = data[cat][id], name = `${cat}-${id}.json`;
            tasks.push(v ? writeKey(cat, id, v, name) : remove(name));
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: async () => {
      await write(creds, 'creds.json');
      if (creds.registered && (!bakDone || Date.now() - bakAt > 10 * 60000)) {
        bakDone = true; bakAt = Date.now();
        await write(creds, 'creds.json.bak').catch(() => {});
      }
    },
  };
}

/** Wait (max ms) for the session files being written: call before exiting. */
function flush(ms = 700) {
  writeLazy(true);
  return Promise.race([Promise.all([...pending]), new Promise((r) => setTimeout(r, ms))]);
}

module.exports = { useSafeAuthState, restoreCredsIfDamaged, flush };
