'use strict';
/** Hub mode safety checks (no WhatsApp connection, nothing touched outside a temp folder): node test-hub.js */
process.env.HUB_MODE = '1';
process.env.TG_BOT_TOKEN = 'server-secret'; // must stay invisible to the bots
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { createRequire } = require('module');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akuma-hub-'));
const bc = require('./lib/botContext');
bc.install();
const signalQueue = require(createRequire(createRequire(__filename).resolve('@whiskeysockets/baileys')).resolve('libsignal/src/queue_job.js'));
const mk = (n) => { for (const d of ['session', 'temp', 'data']) fs.mkdirSync(path.join(tmp, n, d), { recursive: true }); return bc.createContext({ number: n, dir: path.join(tmp, n), env: { WHO: n } }); };
const A = mk('A'), B = mk('B');
const inBot = (c, fn) => new Promise((ok, ko) => bc.run(c, () => Promise.resolve().then(fn).then(ok, ko)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tests = {
  async 'same contact in two bots: each Signal key stays in its own session'() {
    const job = (c) => inBot(c, async () => {
      const { state } = await require('./lib/authState').useSafeAuthState('./session');
      await sleep(50);
      await signalQueue('22500.0', async () => { await sleep(10); assert.equal(bc.current(), c); await state.keys.set({ session: { '22500.0': c.number } }); });
    });
    await Promise.all([job(A), job(B)]);
    for (const n of ['A', 'B']) assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, n, 'session/session-22500.0.json'))), n);
  },
  async 'damaged creds.json: restored from the backup, never reset'() {
    await inBot(A, async () => {
      const auth = require('./lib/authState'), { initAuthCreds, BufferJSON } = require('@whiskeysockets/baileys');
      const good = initAuthCreds(); good.registered = true;
      fs.writeFileSync('./session/creds.json', JSON.stringify(good, BufferJSON.replacer));
      await auth.useSafeAuthState('./session'); // makes the backup
      fs.writeFileSync('./session/creds.json', '{"noiseKey":');
      const { state } = await auth.useSafeAuthState('./session');
      assert.equal(state.creds.advSecretKey, good.advSecretKey);
      fs.unlinkSync('./session/creds.json.bak'); fs.writeFileSync('./session/creds.json', '');
      await assert.rejects(auth.useSafeAuthState('./session'), /damaged/);
      assert.equal(fs.readFileSync('./session/creds.json', 'utf8'), '');
    });
  },
  async 'group keys: read back at once, written on stop, own keys always written'() {
    await inBot(B, async () => {
      const auth = require('./lib/authState'), { state } = await auth.useSafeAuthState('./session');
      state.creds.me = { id: '999:1@s.whatsapp.net' };
      const other = '1@g.us::555::0', own = '1@g.us::999::1', disk = (k) => JSON.parse(fs.readFileSync(`./session/sender-key-${k.replace(/:/g, '-')}.json`, 'utf8'));
      for (const v of [1, 2, 3]) await state.keys.set({ 'sender-key': { [other]: { v }, [own]: { v } } });
      assert.equal((await state.keys.get('sender-key', [other]))[other].v, 3);
      assert.equal(disk(own).v, 3);
      await auth.flush(); assert.equal(disk(other).v, 3);
    });
  },
  async 'files, env, cwd and programs are those of the bot'() {
    await inBot(B, async () => {
      assert.equal(process.env.WHO, 'B');
      assert.equal(process.env.TG_BOT_TOKEN, undefined); assert.ok(!('TG_BOT_TOKEN' in process.env) && !Object.keys(process.env).includes('TG_BOT_TOKEN'));
      assert.equal(require('child_process').execSync('echo "[$TG_BOT_TOKEN]"').toString().trim(), '[]'); assert.equal(process.cwd(), B.dir);
      fs.writeFileSync(path.join(__dirname, 'temp/x.txt'), 'b');
      assert.equal(fs.readFileSync(path.join(B.dir, 'temp/x.txt'), 'utf8'), 'b');
      const cp = require('child_process'), { promisify } = require('util');
      assert.equal((await promisify(cp.exec)(`cat "${path.join(__dirname, 'temp/x.txt')}"`)).stdout, 'b');
      assert.equal((await promisify(cp.execFile)('cat', ['./temp/x.txt'])).stdout, 'b');
      assert.equal(cp.execSync('cat temp/x.txt').toString(), 'b');
      assert.equal(await new Promise((r) => { let o = ''; cp.spawn('cat', [path.join(__dirname, 'temp/x.txt')]).stdout.on('data', (d) => { o += d; }).on('end', () => r(o)); }), 'b');
    });
  },
  async 'globals: per bot, also as free variables'() {
    const f = path.join(tmp, 'm.js');
    fs.writeFileSync(f, 'global.hubVal = global.hubVal || process.env.WHO; module.exports = () => hubVal + typeof neverSet;');
    const rel = path.join(__dirname, `.hubtest-${process.pid}.js`); fs.copyFileSync(f, rel);
    try {
      for (const c of [A, B]) await inBot(c, () => assert.equal(require(rel)(), c.number + 'undefined'));
      assert.equal(typeof hubVal, 'undefined'); // eslint-disable-line no-undef
    } finally { fs.unlinkSync(rel); }
  },
  async 'no command lets a user run code on the server'() {
    const sent = [], sock = { sendMessage: async (j, c) => { sent.push(c.text); } }, marker = path.join(tmp, 'pwned');
    const key = { remoteJid: '1@s.whatsapp.net', fromMe: true }, ctx = { senderIsOwnerOrSudo: true };
    const quoted = (t) => ({ key, message: { extendedTextMessage: { contextInfo: { quotedMessage: { conversation: t } } } } });
    const retry = require('./command/retry'), sens = require('./lib/sensitive');
    for (const c of ['eval', 'addplugin', 'getfile']) await retry.handler(sock, quoted(`.${c} require('fs').writeFileSync('${marker}','x')`), [], ctx);
    assert.deepEqual(sent, [sens.DEV_DENY_TEXT, sens.DEV_DENY_TEXT, sens.DEV_DENY_TEXT]);
    await require('./command/new_siminfo').handler(sock, { key, message: {} }, [`$(touch\${IFS}${marker})`], { chatId: key.remoteJid });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!fs.existsSync(marker));
  },
  async 'connections: context kept, no cost that grows with reconnections'() {
    const { AsyncLocalStorage } = require('async_hooks');
    const { addTransactionCapability } = await import('@whiskeysockets/baileys');
    const logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {} };
    const store = () => { const d = {}; return { d, get: async (t, ids) => Object.fromEntries(ids.map((i) => [i, d[t + i]])), set: async (x) => { for (const t in x) for (const i in x[t]) d[t + i] = x[t][i]; } }; };
    const work = async () => { for (let i = 0; i < 1e5; i++) await null; };
    const cost = async () => { const c = process.cpuUsage(); await inBot(A, work); return process.cpuUsage(c).user; };
    const connect = () => inBot(A, async () => { const s = store(), k = addTransactionCapability(s, logger, { maxCommitRetries: 1, delayBetweenTriesMs: 1 });
      await k.transaction(async () => { assert.ok(k.isInTransaction()); await k.set({ session: { x: 1 } }); assert.equal(s.d.sessionx, undefined); await new Promise((r) => setTimeout(r, 1)); assert.ok(k.isInTransaction()); }, 'x');
      assert.equal(s.d.sessionx, 1); assert.ok(!k.isInTransaction()); });
    await connect(); await cost(); const before = await cost();
    for (let i = 0; i < 100; i++) await connect();
    const after = await cost(); assert.ok(after < before * 5 + 20000, `${before} -> ${after} us`);
    const x = new AsyncLocalStorage(), y = new AsyncLocalStorage();
    await Promise.all([1, 2].map((v) => x.run(v, () => y.run(v * 10, async () => { await null; assert.equal(x.getStore() * 10, y.getStore()); x.exit(() => { assert.equal(x.getStore(), undefined); assert.equal(y.getStore(), v * 10); }); }))));
    assert.equal(x.getStore(), undefined);
  },
};
(async () => {
  let bad = 0;
  for (const [name, fn] of Object.entries(tests)) { try { await fn(); console.log('OK   ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + (e.stack || e)); } }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
