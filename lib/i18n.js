'use strict';
/**
 * QUEEN AKUMA — bot language (.lang). English is the default.
 *
 * Every reply of a command (text, caption, footer, buttons, lists) is translated
 * on the way out into the language chosen by the bot owner. Command names,
 * links, @mentions, numbers, code, the bot/dev names and fancy-font text are
 * never translated. Translations are cached (memory + data/i18n/<lang>.jsonl,
 * shared by all bots), so the same text is translated only once.
 * If the translator is slow or down, the original English text is sent.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LANGS = {
  en: { name: 'English', label: 'English' },
  fr: { name: 'Français', label: 'Français' },
  es: { name: 'Español', label: 'Español' },
  ht: { name: 'Kreyòl ayisyen', label: 'Kreyòl' },
  si: { name: 'සිංහල', label: 'Sinhala' },
  hi: { name: 'हिन्दी', label: 'Hindi' },
};
const ALIASES = {
  en: 'en', eng: 'en', english: 'en', anglais: 'en', ingles: 'en', 'inglés': 'en',
  fr: 'fr', fra: 'fr', french: 'fr', francais: 'fr', 'français': 'fr', 'francés': 'fr',
  es: 'es', esp: 'es', spanish: 'es', espagnol: 'es', espanol: 'es', 'español': 'es',
  ht: 'ht', kr: 'ht', cr: 'ht', creole: 'ht', 'créole': 'ht', kreyol: 'ht', 'kreyòl': 'ht', haitian: 'ht',
  si: 'si', sin: 'si', sinhala: 'si', sinhla: 'si', singhala: 'si', 'සිංහල': 'si',
  hi: 'hi', hin: 'hi', hindi: 'hi', 'हिन्दी': 'hi', 'हिंदी': 'hi',
};
const KEEP = '\u2060'; // keep(text): never translated

// Commands whose output is the user's own content (or already in a language): left as is.
const SKIP_CMDS = new Set([
  'tr', 'trt', 'translate', 'lang', 'say', 'echo', 'readmore', 'fancy', 'fancytext', 'styletext', 'style', 'font', 'fonts',
  'vv', 'vv2', 'viewonce', 'savestatus', 'save', 'quoted', 'getquoted', 'lyrics', 'lyric', 'getcode', 'eval', 'exec', 'shell', '$', '>',
]);
const AI_CMD = /^(ai|gpt|chatgpt|gemini|llama|claude|bard|deepseek|openai|blackbox|meta|metaai|copilot|qwen|mistral|bot)\d*$/i;

// ───────── language of this bot ─────────
let cache = { v: 'en', t: 0 };
function getLang() {
  if (Date.now() - cache.t < 5000) return cache.v;
  let v = 'en';
  try { v = String(require('./botVars').get('BOT_LANG') || 'en').toLowerCase(); } catch (_) {}
  if (!LANGS[v]) v = 'en';
  cache = { v, t: Date.now() };
  return v;
}
function setLang(code) {
  const c = normalize(code);
  if (!c) return null;
  require('./botVars').set('BOT_LANG', c);
  cache = { v: c, t: Date.now() };
  return c;
}
function normalize(code) { return ALIASES[String(code || '').trim().toLowerCase()] || null; }
function langName(code) { return (LANGS[code || getLang()] || LANGS.en).name; }
function keep(s) { return KEEP + String(s).replace(new RegExp(KEEP, 'g'), '') + KEEP; }

// ───────── cache (memory + shared disk) ─────────
const mem = new Map(); // `${lang}\u0001${src}` -> dst
const loaded = new Set();
const DISK_DIR = path.join(ROOT, 'data', 'i18n');
function loadDisk(lang) {
  if (loaded.has(lang)) return;
  loaded.add(lang);
  try {
    const f = path.join(DISK_DIR, lang + '.jsonl');
    if (!fs.existsSync(f) || fs.statSync(f).size > 16 * 1048576) return;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line) continue;
      try { const [s, d] = JSON.parse(line); if (typeof s === 'string' && typeof d === 'string') mem.set(lang + '\u0001' + s, d); } catch (_) {}
    }
  } catch (_) {}
}
function remember(lang, src, dst) {
  if (mem.size > 50000) mem.clear();
  mem.set(lang + '\u0001' + src, dst);
  try {
    fs.mkdirSync(DISK_DIR, { recursive: true });
    fs.appendFileSync(path.join(DISK_DIR, lang + '.jsonl'), JSON.stringify([src, dst]) + '\n');
  } catch (_) {}
}

// ───────── translator (Google, no key) ─────────
let pausedUntil = 0;
let lastLog = 0;
function logFail(e) { if (Date.now() - lastLog > 60000) { lastLog = Date.now(); console.log('[i18n] translation failed, sent in English: ' + (e && e.message)); } }
async function google(text, lang) {
  if (Date.now() < pausedUntil) throw new Error('translator paused');
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl=' + encodeURIComponent(lang);
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'User-Agent': 'Mozilla/5.0' },
      body: 'q=' + encodeURIComponent(text),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) { pausedUntil = Date.now() + 60000; throw e; }
  if (r.status === 429 || r.status >= 500) { pausedUntil = Date.now() + 5 * 60000; throw new Error('HTTP ' + r.status); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return (j && Array.isArray(j[0]) ? j[0] : []).map((seg) => (seg && seg[0]) || '').join('');
}

// ───────── protect what must not change ─────────
let protectedNames = null;
function names() {
  if (protectedNames) return protectedNames;
  const set = new Set(['QUEEN AKUMA', 'INCONNU BOY SENSEI', 'INCONNU BOY', 'AKUMA', 'WhatsApp', 'YouTube', 'TikTok', 'Instagram', 'Telegram']);
  try { const s = require('../settings'); for (const k of ['botName', 'botOwner', 'channelName']) if (s[k]) set.add(String(s[k])); } catch (_) {}
  protectedNames = [...set].filter((x) => x && x.length > 2).sort((a, b) => b.length - a.length);
  return protectedNames;
}
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
let maskRe = null;
function maskRegex() {
  if (maskRe) return maskRe;
  maskRe = new RegExp([
    '```[\\s\\S]*?```',                       // code block
    '`[^`\\n]+`',                             // inline code
    KEEP + '[^' + KEEP + ']*' + KEEP,         // keep()
    '\\{[^{}\\n]*\\}',                        // literal braces (our placeholder syntax)
    '(?:https?:\\/\\/|www\\.)[^\\s*_~]+',     // links
    '[\\w.+-]+@[\\w-]+\\.[\\w.]+',            // emails
    '@[\\w\\u00C0-\\uFFFF.-]+',               // mentions
    '(?<![\\p{L}\\p{N}])[.!#/][a-zA-Z][\\w-]*', // .command
    ...names().map((n) => '(?<![\\p{L}])' + esc(n) + '(?![\\p{L}])'),
    '\\d+(?:[.,:/]\\d+)*',                    // numbers, times, sizes
  ].join('|'), 'gu');
  return maskRe;
}
function mask(text, slots) {
  return text.replace(maskRegex(), (m) => { slots.push(m.replace(new RegExp(KEEP, 'g'), '')); return '{' + (slots.length - 1) + '}'; });
}
function unmask(text, slots) {
  return text.replace(/\{\s*(\d+)\s*\}/g, (m, i) => (slots[+i] !== undefined ? slots[+i] : m));
}
function tidy(t) {
  // translators sometimes add spaces inside WhatsApp markers: "* text *" -> "*text*"
  return t.replace(/([*_~])\s+([^*_~\n]+?)\s+\1/g, '$1$2$1').replace(/([*_~]) ([^*_~\n]+?)\1/g, '$1$2$1').replace(/([*_~])([^*_~\n]+?) \1/g, '$1$2$1');
}

// a line = lead deco + body + tail deco; only the body is translated
const LINE_RE = /^([^\p{L}{*_~]*)([\s\S]*?)([^\p{L}}*_~]*)$/u;
function translatable(body) {
  const letters = body.replace(/\{\d+\}/g, '');
  if (!/[A-Za-z].*[A-Za-z]/.test(letters)) return false; // nothing English-like (fonts, other scripts, symbols)
  if (/^[a-z][\w-]*$/.test(body.trim())) return false;   // single lowercase token: a command name in a list
  return true;
}

async function translateBodies(bodies, lang) {
  // bodies: unique masked strings -> returns Map(src -> dst)
  loadDisk(lang);
  const out = new Map();
  const todo = [];
  for (const b of bodies) {
    const hit = mem.get(lang + '\u0001' + b);
    if (hit !== undefined) out.set(b, hit); else todo.push(b);
  }
  // batches of lines joined by \n (~3500 chars)
  const batches = [];
  let cur = [];
  let len = 0;
  for (const b of todo) {
    if (cur.length && len + b.length > 3500) { batches.push(cur); cur = []; len = 0; }
    cur.push(b); len += b.length + 1;
  }
  if (cur.length) batches.push(cur);
  for (const batch of batches) {
    let lines = null;
    try {
      const res = (await google(batch.join('\n'), lang)).replace(/\r/g, '').replace(/\n+$/, '').split('\n');
      if (res.length === batch.length) lines = res;
    } catch (e) { logFail(e); break; }
    if (!lines) { // line count changed: translate those lines one by one
      lines = [];
      for (const b of batch) { try { lines.push((await google(b, lang)).replace(/\n/g, ' ')); } catch (_) { lines.push(null); } }
    }
    batch.forEach((b, i) => {
      const d = lines[i];
      if (typeof d === 'string' && d.trim()) { const t = tidy(d.trim()); out.set(b, t); remember(lang, b, t); }
    });
  }
  return out;
}

/** Translate a text into the bot language (or `lang`). Never throws. */
async function t(text, lang) {
  lang = lang || getLang();
  if (lang === 'en' || typeof text !== 'string' || !text.trim() || text.length > 20000) return text;
  try {
    const slots = [];
    const lines = mask(text, slots).split('\n').map((l) => {
      const m = l.match(LINE_RE) || ['', '', l, ''];
      return { lead: m[1], body: m[2], tail: m[3] };
    });
    // placeholders renumbered per line ({0},{1}…) so the same sentence is cached whatever is around it
    for (const x of lines) {
      if (!x.body || !translatable(x.body)) continue;
      const ids = [];
      x.key = x.body.replace(/\{(\d+)\}/g, (m, i) => { let k = ids.indexOf(i); if (k < 0) { ids.push(i); k = ids.length - 1; } return '{' + k + '}'; });
      x.ids = ids;
    }
    const bodies = [...new Set(lines.filter((x) => x.key).map((x) => x.key))];
    if (!bodies.length) return text;
    const map = await translateBodies(bodies, lang);
    const joined = lines.map((x) => {
      if (!x.key || !map.has(x.key)) return x.lead + x.body + x.tail;
      const back = map.get(x.key).replace(/\{\s*(\d+)\s*\}/g, (m, k) => (x.ids[+k] !== undefined ? '{' + x.ids[+k] + '}' : m));
      return x.lead + back + x.tail;
    }).join('\n');
    return unmask(joined, slots);
  } catch (_) {
    return text;
  }
}

/** Translate the visible parts of a Baileys message content (text, caption, footer, buttons, lists). */
async function content(c, lang) {
  lang = lang || getLang();
  if (lang === 'en' || !c || typeof c !== 'object' || Buffer.isBuffer(c)) return c;
  const out = { ...c };
  const jobs = [];
  const tr = (obj, key) => { if (obj && typeof obj[key] === 'string' && obj[key].trim()) jobs.push(t(obj[key], lang).then((v) => { obj[key] = v; })); };
  for (const k of ['text', 'caption', 'footer', 'title']) tr(out, k);
  if (Array.isArray(out.buttons)) {
    out.buttons = out.buttons.map((b) => {
      if (!b || typeof b !== 'object') return b;
      const nb = { ...b };
      if (nb.buttonText && typeof nb.buttonText === 'object') { nb.buttonText = { ...nb.buttonText }; tr(nb.buttonText, 'displayText'); }
      return nb;
    });
  }
  if (Array.isArray(out.sections)) {
    out.sections = out.sections.map((s) => {
      if (!s || typeof s !== 'object') return s;
      const ns = { ...s };
      tr(ns, 'title');
      if (Array.isArray(ns.rows)) ns.rows = ns.rows.map((r) => { if (!r || typeof r !== 'object') return r; const nr = { ...r }; tr(nr, 'title'); tr(nr, 'description'); return nr; });
      return ns;
    });
  }
  if (typeof out.buttonText === 'string') tr(out, 'buttonText');
  await Promise.all(jobs);
  return out;
}

function currentCmd() {
  try { const s = require('./simpleReply').als.getStore(); return s && s.cmd ? String(s.cmd).toLowerCase() : null; } catch (_) { return null; }
}
function shouldTranslate(c) {
  if (!c || typeof c !== 'object' || Buffer.isBuffer(c)) return false;
  if (c.__i18n === false) return false;
  if (c.__i18n === true) return true;
  const cmd = currentCmd();
  if (!cmd) return false;                 // not a command reply (antidelete, vv auto-save, chatbot…)
  if (SKIP_CMDS.has(cmd) || AI_CMD.test(cmd)) return false;
  return true;
}

/** Wrap sock.sendMessage once: command replies (and messages flagged __i18n) go out in the bot language. */
function attach(sock) {
  if (!sock || sock.__i18n) return sock;
  const orig = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, c, opts) => {
    let out = c;
    try {
      if (c && typeof c === 'object' && !Buffer.isBuffer(c) && '__i18n' in c) { out = { ...c }; delete out.__i18n; }
      if (getLang() !== 'en' && shouldTranslate(c)) out = await content(out);
    } catch (_) {}
    return orig(jid, out, opts);
  };
  sock.__i18n = true;
  return sock;
}

module.exports = { LANGS, getLang, setLang, normalize, langName, keep, t, content, attach };
