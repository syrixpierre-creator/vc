/** QUEEN AKUMA tiny JSON storage helper (./data/<name>.json) */
const fs = require('fs');
const path = require('path');

const DIR = path.join(process.cwd(), 'data');
const cache = new Map();

function file(name) {
  if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });
  return path.join(DIR, `${name}.json`);
}

function load(name, fallback = {}) {
  if (cache.has(name)) return cache.get(name);
  let data;
  try { data = JSON.parse(fs.readFileSync(file(name), 'utf8')); }
  catch { data = JSON.parse(JSON.stringify(fallback)); }
  cache.set(name, data);
  return data;
}

function save(name) {
  if (!cache.has(name)) return;
  try { fs.writeFileSync(file(name), JSON.stringify(cache.get(name), null, 2)); }
  catch (e) { console.error(`[jsondb] save ${name}:`, e.message); }
}

// For data that changes at EVERY message (counters): written at most every 30 s, and when
// the bot stops. Rewriting the whole file at each message was the main CPU cost of a bot.
const later = new Map(); // name -> timer
function flush() { for (const [name, t] of later) { clearTimeout(t); later.delete(name); save(name); } }
function saveLater(name, ms = 30000) {
  if (later.has(name)) return;
  const t = setTimeout(() => { later.delete(name); save(name); }, ms);
  if (t.unref) t.unref();
  later.set(name, t);
}
process.on('exit', flush);                                        // own process
if (process.env.DEMON_MANAGED === '1') process.on('disconnect', flush); // hub: bot stopped

module.exports = { load, save, saveLater, flush };
