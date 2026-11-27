'use strict';
// SmartTrack – Universal Device Locator. Serveur sans dépendance externe (Node >= 22.13).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { makePayments } = require('./paiements.js');

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const DATA_DIR = env.DATA_DIR || path.join(__dirname, 'data');
const APP_NAME = env.APP_NAME || 'SmartTrack';
const CONTACT_EMAIL = env.CONTACT_EMAIL || 'contact@exemple.com';
const PUBLIC_URL = (env.PUBLIC_URL || '').replace(/\/+$/, '');
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || '';
const TRUST_PROXY = env.TRUST_PROXY === '1';
const TICK_MS = Number(env.TICK_MS) || 60000;
const PLAN_DAYS = 30;
const DAY = 86400000;

fs.mkdirSync(DATA_DIR, { recursive: true });
let SECRET = env.SECRET || '';
if (!SECRET) {
  const f = path.join(DATA_DIR, '.secret');
  try { SECRET = fs.readFileSync(f, 'utf8').trim(); } catch { /* nouveau */ }
  if (!SECRET) { SECRET = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, SECRET, { mode: 0o600 }); }
}

// ───────── Formules d'abonnement (appliquées ICI, côté serveur) ─────────
const PLANS = {
  FREE:     { name: 'FREE',     price: 0,    devices: 1,  historyDays: 1,  alerts: false, features: [['1 appareil'], ['Localisation en direct'], ['Historique 1 jour']] },
  STARTER:  { name: 'STARTER',  price: 500,  devices: 2,  historyDays: 3,  alerts: true,  features: [['2 appareils'], ['Historique 3 jours'], ['Alertes de sécurité']] },
  STANDARD: { name: 'STANDARD', price: 1000, devices: 4,  historyDays: 15, alerts: true,  features: [['4 appareils'], ['Historique 15 jours'], ['Alertes de sécurité'], ['Support standard']] },
  PREMIUM:  { name: 'PREMIUM',  price: 1500, devices: 7,  historyDays: 30, alerts: true,  features: [['7 appareils'], ['Historique 30 jours'], ['Alertes avancées', 'soon'], ['Support prioritaire']] },
  BUSINESS: { name: 'BUSINESS', price: 5000, devices: 20, historyDays: 30, alerts: true,  features: [['20 appareils'], ['Gestion multi-utilisateurs', 'soon'], ['Rapports d\'activité', 'soon'], ['Support professionnel']] },
};
const planOf = (u) => PLANS[u.plan] || PLANS.FREE;

const payments = makePayments(env);
const db = new DatabaseSync(path.join(DATA_DIR, 'smarttrack.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'FREE', plan_until INTEGER, expiry_alerted INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'phone',
  token_hash TEXT, pair_code TEXT, pair_expires INTEGER, status TEXT NOT NULL DEFAULT 'à lier', enabled INTEGER NOT NULL DEFAULT 1,
  lost INTEGER NOT NULL DEFAULT 0, lost_message TEXT, lost_phone TEXT, ring_until INTEGER NOT NULL DEFAULT 0,
  last_lat REAL, last_lng REAL, last_acc REAL, last_seen INTEGER, last_stored INTEGER, battery INTEGER, charging INTEGER,
  consent_at INTEGER, offline_alerted INTEGER NOT NULL DEFAULT 0, low_alerted INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_dev_user ON devices(user_id);
CREATE INDEX IF NOT EXISTS idx_dev_code ON devices(pair_code);
CREATE INDEX IF NOT EXISTS idx_dev_tok ON devices(token_hash);
CREATE TABLE IF NOT EXISTS positions(id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_pos ON positions(device_id, created);
CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, device_id INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_al ON alerts(user_id, created);
CREATE TABLE IF NOT EXISTS pending_payments(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, plan TEXT NOT NULL, amount INTEGER NOT NULL, ext_id TEXT, status TEXT NOT NULL DEFAULT 'en attente', created INTEGER NOT NULL);
`);

const now = () => Date.now();
const q = (sql, ...a) => db.prepare(sql).get(...a);
const qa = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

// ───────── Sécurité ─────────
function hashPw(pw) { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); }
function checkPw(pw, stored) {
  const [s, h] = String(stored).split(':'); if (!s || !h) return false;
  const a = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function makeToken(role, id, ttl = 30 * DAY) { const b = role + '.' + id + '.' + (now() + ttl); return b + '.' + sign(b); }
function readToken(t) {
  const p = String(t || '').split('.'); if (p.length !== 4) return null;
  const b = p.slice(0, 3).join('.'), s = Buffer.from(sign(b)), g = Buffer.from(p[3]);
  if (s.length !== g.length || !crypto.timingSafeEqual(s, g)) return null;
  if (Number(p[2]) < now()) return null;
  return { role: p[0], id: Number(p[1]) };
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const hits = new Map();
function limited(key, max, windowMs) {
  const t = now(), h = hits.get(key);
  if (!h || h.reset < t) { hits.set(key, { n: 1, reset: t + windowMs }); return false; }
  h.n++; return h.n > max;
}
setInterval(() => { const t = now(); for (const [k, v] of hits) if (v.reset < t) hits.delete(k); }, 60000).unref();

const SEC = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
};
function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { ...SEC, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
const fail = (res, code, msg) => send(res, code, { error: msg });
function readBody(req, max = 20000) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const ipOf = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// ───────── Logique métier ─────────
function applyPlanLimits(uid) {
  const u = q('SELECT * FROM users WHERE id = ?', uid); if (!u) return;
  const lim = planOf(u).devices;
  qa('SELECT id FROM devices WHERE user_id = ? ORDER BY id', uid).forEach((d, i) => run('UPDATE devices SET enabled = ? WHERE id = ?', i < lim ? 1 : 0, d.id));
}
function addAlert(uid, did, kind, text, force) {
  const u = q('SELECT * FROM users WHERE id = ?', uid); if (!u) return;
  if (!force && !planOf(u).alerts) return;
  run('INSERT INTO alerts(user_id, device_id, kind, text, created) VALUES(?,?,?,?,?)', uid, did, kind, text, now());
}
function km(a, b, c, d) {
  const R = 6371000, r = Math.PI / 180, dLat = (c - a) * r, dLng = (d - b) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const online = (d) => !!d.last_seen && now() - d.last_seen < 120000;
function pubDevice(d) {
  return { id: d.id, name: d.name, kind: d.kind, status: d.status, enabled: !!d.enabled, lost: !!d.lost, lostMessage: d.lost_message, lostPhone: d.lost_phone,
    lat: d.last_lat, lng: d.last_lng, acc: d.last_acc, lastSeen: d.last_seen, battery: d.battery, charging: !!d.charging, online: online(d),
    pairCode: d.status === 'à lier' && d.pair_expires > now() ? d.pair_code : null, pairExpires: d.status === 'à lier' ? d.pair_expires : null, ringing: d.ring_until > now() };
}
function pubUser(u) {
  const p = planOf(u);
  return { id: u.id, email: u.email, name: u.name, plan: p.name, planUntil: u.plan_until, price: p.price, devicesMax: p.devices, historyDays: p.historyDays, alerts: p.alerts,
    devicesUsed: q('SELECT COUNT(*) c FROM devices WHERE user_id = ?', u.id).c, unread: q('SELECT COUNT(*) c FROM alerts WHERE user_id = ? AND read = 0', u.id).c };
}
const codeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  for (;;) {
    let c = ''; for (const b of crypto.randomBytes(8)) c += codeAlphabet[b % codeAlphabet.length];
    c = c.slice(0, 4) + '-' + c.slice(4);
    if (!q('SELECT 1 x FROM devices WHERE pair_code = ?', c)) return c;
  }
}
function settle(pid) {
  const p = q('SELECT * FROM pending_payments WHERE id = ?', pid);
  if (!p || p.status === 'payé') return false;
  run("UPDATE pending_payments SET status = 'payé' WHERE id = ?", pid);
  const u = q('SELECT * FROM users WHERE id = ?', p.user_id); if (!u) return false;
  const base = u.plan === p.plan && u.plan_until > now() ? u.plan_until : now();
  run('UPDATE users SET plan = ?, plan_until = ?, expiry_alerted = 0 WHERE id = ?', p.plan, base + PLAN_DAYS * DAY, u.id);
  applyPlanLimits(u.id);
  addAlert(u.id, null, 'abonnement', 'Abonnement ' + p.plan + ' activé pour ' + PLAN_DAYS + ' jours.', true);
  return true;
}
async function reconcile() {
  for (const p of qa("SELECT * FROM pending_payments WHERE status = 'en attente' AND ext_id IS NOT NULL")) {
    const st = await payments.checkStatus(p.ext_id);
    if (st === 'paid') settle(p.id);
    else if (st === 'dead' || now() - p.created > 2 * DAY) run("UPDATE pending_payments SET status = 'expiré' WHERE id = ?", p.id);
  }
}
function maintenance() {
  const t = now();
  for (const u of qa("SELECT * FROM users WHERE plan != 'FREE' AND plan_until IS NOT NULL AND plan_until < ?", t)) {
    run("UPDATE users SET plan = 'FREE', plan_until = NULL WHERE id = ?", u.id);
    applyPlanLimits(u.id);
    addAlert(u.id, null, 'abonnement', 'Ton abonnement ' + u.plan + ' a expiré : retour à la formule FREE.', true);
  }
  for (const u of qa("SELECT * FROM users WHERE plan != 'FREE' AND expiry_alerted = 0 AND plan_until < ?", t + 3 * DAY)) {
    run('UPDATE users SET expiry_alerted = 1 WHERE id = ?', u.id);
    addAlert(u.id, null, 'abonnement', 'Ton abonnement ' + u.plan + ' expire bientôt. Renouvelle-le pour garder tes appareils actifs.', true);
  }
  for (const [name, p] of Object.entries(PLANS)) {
    run('DELETE FROM positions WHERE created < ? AND device_id IN (SELECT d.id FROM devices d JOIN users u ON u.id = d.user_id WHERE u.plan = ?)', t - p.historyDays * DAY, name);
  }
  for (const d of qa("SELECT * FROM devices WHERE status = 'actif' AND enabled = 1")) {
    if (d.last_seen && t - d.last_seen > 30 * 60000 && !d.offline_alerted) {
      run('UPDATE devices SET offline_alerted = 1 WHERE id = ?', d.id);
      addAlert(d.user_id, d.id, 'hors-ligne', '« ' + d.name + ' » ne donne plus signe de vie depuis plus de 30 minutes.');
    }
  }
  run("DELETE FROM devices WHERE status = 'à lier' AND pair_expires < ?", t - DAY);
}

// ───────── Routes ─────────
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), handler, opts });

function userAuth(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || ''); const t = m && readToken(m[1]);
  if (!t || t.role !== 'u') return null;
  return q('SELECT * FROM users WHERE id = ?', t.id) || null;
}
function adminAuth(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || ''); const t = m && readToken(m[1]);
  return !!(t && t.role === 'a' && ADMIN_PASSWORD);
}
function deviceAuth(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  return m ? q('SELECT * FROM devices WHERE token_hash = ?', sha(m[1])) : null;
}

route('GET', '/api/config', (c) => c.send(200, { name: APP_NAME, demo: payments.simulated, methods: payments.collectMethods, contact: CONTACT_EMAIL }), { open: true });
route('GET', '/api/plans', (c) => c.send(200, Object.values(PLANS).map((p) => ({ name: p.name, price: p.price, devices: p.devices, historyDays: p.historyDays, features: p.features }))), { open: true });

route('POST', '/api/register', (c) => {
  if (limited('reg:' + c.ip, 10, 3600000)) return c.fail(429, 'Trop de tentatives, réessaie plus tard.');
  const email = clean(c.body.email, 120).toLowerCase(), name = clean(c.body.name, 60), pw = String(c.body.password || '');
  if (!EMAIL_RE.test(email)) return c.fail(400, 'E-mail invalide.');
  if (name.length < 2) return c.fail(400, 'Indique ton nom (2 lettres minimum).');
  if (pw.length < 8 || pw.length > 200) return c.fail(400, 'Mot de passe : 8 caractères minimum.');
  if (c.body.accept !== true) return c.fail(400, 'Tu dois accepter les conditions et la politique de confidentialité.');
  if (q('SELECT 1 x FROM users WHERE email = ?', email)) return c.fail(409, 'Un compte existe déjà avec cet e-mail.');
  const r = run('INSERT INTO users(email, name, pass_hash, created) VALUES(?,?,?,?)', email, name, hashPw(pw), now());
  c.send(201, { token: makeToken('u', Number(r.lastInsertRowid)) });
}, { open: true });

route('POST', '/api/login', (c) => {
  if (limited('log:' + c.ip, 15, 600000)) return c.fail(429, 'Trop de tentatives, réessaie dans quelques minutes.');
  const email = clean(c.body.email, 120).toLowerCase(); const u = q('SELECT * FROM users WHERE email = ?', email);
  const ok = u ? checkPw(String(c.body.password || ''), u.pass_hash) : (checkPw('x', '00:00'), false);
  if (!ok) return c.fail(401, 'E-mail ou mot de passe incorrect.');
  c.send(200, { token: makeToken('u', u.id) });
}, { open: true });

route('GET', '/api/me', (c) => c.send(200, pubUser(c.user)));
route('DELETE', '/api/me', (c) => {
  if (!checkPw(String(c.body.password || ''), c.user.pass_hash)) return c.fail(403, 'Mot de passe incorrect.');
  run('DELETE FROM positions WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)', c.user.id);
  run('DELETE FROM devices WHERE user_id = ?', c.user.id);
  run('DELETE FROM alerts WHERE user_id = ?', c.user.id);
  run('DELETE FROM pending_payments WHERE user_id = ?', c.user.id);
  run('DELETE FROM users WHERE id = ?', c.user.id);
  c.send(200, { ok: true });
});

route('GET', '/api/devices', (c) => c.send(200, qa('SELECT * FROM devices WHERE user_id = ? ORDER BY id', c.user.id).map(pubDevice)));
route('POST', '/api/devices', (c) => {
  const p = planOf(c.user);
  if (q('SELECT COUNT(*) c FROM devices WHERE user_id = ?', c.user.id).c >= p.devices) return c.fail(403, 'Ta formule ' + p.name + ' permet ' + p.devices + ' appareil' + (p.devices > 1 ? 's' : '') + '. Passe à une formule supérieure pour en ajouter.');
  const name = clean(c.body.name, 40); if (name.length < 1) return c.fail(400, 'Donne un nom à l\'appareil.');
  const kind = ['phone', 'tablet', 'laptop', 'other'].includes(c.body.kind) ? c.body.kind : 'phone';
  const r = run('INSERT INTO devices(user_id, name, kind, pair_code, pair_expires, created) VALUES(?,?,?,?,?,?)', c.user.id, name, kind, newCode(), now() + 15 * 60000, now());
  c.send(201, pubDevice(q('SELECT * FROM devices WHERE id = ?', Number(r.lastInsertRowid))));
});
const ownDevice = (c, id) => q('SELECT * FROM devices WHERE id = ? AND user_id = ?', Number(id), c.user.id);
route('GET', '/api/devices/:id', (c, id) => { const d = ownDevice(c, id); d ? c.send(200, pubDevice(d)) : c.fail(404, 'Appareil introuvable.'); });
route('PATCH', '/api/devices/:id', (c, id) => {
  const d = ownDevice(c, id); if (!d) return c.fail(404, 'Appareil introuvable.');
  const name = clean(c.body.name, 40); if (!name) return c.fail(400, 'Nom invalide.');
  run('UPDATE devices SET name = ? WHERE id = ?', name, d.id); c.send(200, { ok: true });
});
route('DELETE', '/api/devices/:id', (c, id) => {
  const d = ownDevice(c, id); if (!d) return c.fail(404, 'Appareil introuvable.');
  run('DELETE FROM positions WHERE device_id = ?', d.id); run('DELETE FROM alerts WHERE device_id = ?', d.id); run('DELETE FROM devices WHERE id = ?', d.id);
  applyPlanLimits(c.user.id); c.send(200, { ok: true });
});
route('POST', '/api/devices/:id/newcode', (c, id) => {
  const d = ownDevice(c, id); if (!d) return c.fail(404, 'Appareil introuvable.');
  run("UPDATE devices SET pair_code = ?, pair_expires = ?, status = 'à lier', token_hash = NULL WHERE id = ?", newCode(), now() + 15 * 60000, d.id);
  c.send(200, pubDevice(q('SELECT * FROM devices WHERE id = ?', d.id)));
});
route('POST', '/api/devices/:id/lost', (c, id) => {
  const d = ownDevice(c, id); if (!d) return c.fail(404, 'Appareil introuvable.');
  const on = c.body.lost === true;
  run('UPDATE devices SET lost = ?, lost_message = ?, lost_phone = ? WHERE id = ?', on ? 1 : 0, on ? clean(c.body.message, 140) : null, on ? clean(c.body.phone, 30) : null, d.id);
  c.send(200, { ok: true });
});
route('POST', '/api/devices/:id/ring', (c, id) => {
  const d = ownDevice(c, id); if (!d) return c.fail(404, 'Appareil introuvable.');
  if (d.status !== 'actif' || !d.enabled) return c.fail(409, 'Cet appareil n\'est pas actif.');
  run('UPDATE devices SET ring_until = ? WHERE id = ?', now() + 30000, d.id); c.send(200, { ok: true });
});
route('GET', '/api/devices/:id/history', (c, id) => {
  const d = ownDevice(c, id); if (!d) return c.fail(404, 'Appareil introuvable.');
  const p = planOf(c.user);
  const rows = qa('SELECT lat, lng, acc, created FROM positions WHERE device_id = ? AND created >= ? ORDER BY created DESC LIMIT 500', d.id, now() - p.historyDays * DAY).reverse();
  c.send(200, { days: p.historyDays, points: rows });
});

route('GET', '/api/alerts', (c) => c.send(200, qa('SELECT id, device_id AS deviceId, kind, text, created, read FROM alerts WHERE user_id = ? ORDER BY id DESC LIMIT 100', c.user.id)));
route('POST', '/api/alerts/read', (c) => { run('UPDATE alerts SET read = 1 WHERE user_id = ?', c.user.id); c.send(200, { ok: true }); });

route('POST', '/api/subscribe', async (c) => {
  const plan = PLANS[String(c.body.plan || '')]; if (!plan) return c.fail(400, 'Formule inconnue.');
  const u = c.user;
  if (plan.name === 'FREE') {
    run("UPDATE users SET plan = 'FREE', plan_until = NULL WHERE id = ?", u.id); applyPlanLimits(u.id);
    return c.send(200, { done: true });
  }
  if (limited('sub:' + u.id, 10, 3600000)) return c.fail(429, 'Trop de demandes, réessaie plus tard.');
  const r = run('INSERT INTO pending_payments(user_id, plan, amount, created) VALUES(?,?,?,?)', u.id, plan.name, plan.price, now());
  const pid = Number(r.lastInsertRowid), back = PUBLIC_URL || ('http://' + (c.req.headers.host || 'localhost'));
  const s = await payments.startCheckout({ amount: plan.price, reference: 'sub-' + pid, successUrl: back + '/#/abonnement', errorUrl: back + '/#/abonnement' });
  if (!s.ok) { run("UPDATE pending_payments SET status = 'échoué' WHERE id = ?", pid); return c.fail(502, 'Paiement indisponible : ' + s.error); }
  run('UPDATE pending_payments SET ext_id = ? WHERE id = ?', s.id, pid);
  if (s.paid) { settle(pid); return c.send(200, { done: true, demo: payments.simulated }); }
  c.send(200, { url: s.url });
});

route('POST', '/api/webhooks/wave', async (c) => {
  if (!payments.verifyWebhook(c.raw, c.req.headers['wave-signature'])) return c.fail(401, 'Signature invalide.');
  const ref = String((c.body.data && c.body.data.client_reference) || '');
  const m = /^sub-(\d+)$/.exec(ref);
  if (m) { const p = q('SELECT * FROM pending_payments WHERE id = ?', Number(m[1])); if (p && p.ext_id && (await payments.checkStatus(p.ext_id)) === 'paid') settle(p.id); }
  c.send(200, { ok: true });
}, { open: true, raw: true });

// API de l'appareil suivi
route('POST', '/api/device/pair', (c) => {
  if (limited('pair:' + c.ip, 10, 60000)) return c.fail(429, 'Trop d\'essais, patiente une minute.');
  if (c.body.consent !== true) return c.fail(400, 'Le consentement du propriétaire de l\'appareil est obligatoire.');
  const code = clean(c.body.code, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const d = code.length === 8 ? q('SELECT * FROM devices WHERE pair_code = ?', code.slice(0, 4) + '-' + code.slice(4)) : null;
  if (!d || d.status !== 'à lier' || d.pair_expires < now()) return c.fail(404, 'Code invalide ou expiré. Demande un nouveau code depuis ton compte.');
  const token = crypto.randomBytes(32).toString('hex');
  run("UPDATE devices SET token_hash = ?, status = 'actif', pair_code = NULL, pair_expires = NULL, consent_at = ?, last_seen = NULL WHERE id = ?", sha(token), now(), d.id);
  const owner = q('SELECT name FROM users WHERE id = ?', d.user_id);
  addAlert(d.user_id, d.id, 'lien', '« ' + d.name + ' » est maintenant lié et partage sa position.', true);
  c.send(200, { token, name: d.name, owner: owner.name });
}, { open: true });

route('GET', '/api/device/me', (c) => {
  const d = c.device; const owner = q('SELECT name FROM users WHERE id = ?', d.user_id);
  c.send(200, { name: d.name, owner: owner.name, enabled: !!d.enabled, lost: !!d.lost });
}, { device: true });

route('POST', '/api/device/ping', (c) => {
  const d = c.device, b = c.body, t = now();
  const reply = () => {
    const f = q('SELECT * FROM devices WHERE id = ?', d.id);
    return { enabled: !!f.enabled, lost: !!f.lost, message: f.lost_message, phone: f.lost_phone, ring: f.ring_until > t, intervalSec: f.lost ? 15 : 30, owner: q('SELECT name FROM users WHERE id = ?', f.user_id).name };
  };
  if (!d.enabled) return c.send(200, reply());
  const lat = Number(b.lat), lng = Number(b.lng), acc = b.acc == null ? null : Number(b.acc);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return c.fail(400, 'Position invalide.');
  if (d.last_seen && t - d.last_seen < 4000) return c.send(200, reply());
  const bat = Number.isFinite(Number(b.battery)) && b.battery !== null ? Math.max(0, Math.min(100, Math.round(Number(b.battery)))) : null;
  run('UPDATE devices SET last_lat = ?, last_lng = ?, last_acc = ?, last_seen = ?, battery = ?, charging = ?, offline_alerted = 0 WHERE id = ?', lat, lng, Number.isFinite(acc) ? acc : null, t, bat, b.charging ? 1 : 0, d.id);
  const moved = d.last_lat == null || km(d.last_lat, d.last_lng, lat, lng) > 10;
  if (moved || !d.last_stored || t - d.last_stored > 5 * 60000) {
    run('INSERT INTO positions(device_id, lat, lng, acc, created) VALUES(?,?,?,?,?)', d.id, lat, lng, Number.isFinite(acc) ? acc : null, t);
    run('UPDATE devices SET last_stored = ? WHERE id = ?', t, d.id);
  }
  if (bat !== null) {
    if (bat <= 15 && !b.charging && !d.low_alerted) { run('UPDATE devices SET low_alerted = 1 WHERE id = ?', d.id); addAlert(d.user_id, d.id, 'batterie', '« ' + d.name + ' » a une batterie faible (' + bat + ' %).'); }
    if ((bat > 20 || b.charging) && d.low_alerted) run('UPDATE devices SET low_alerted = 0 WHERE id = ?', d.id);
  }
  c.send(200, reply());
}, { device: true });

route('POST', '/api/device/leave', (c) => {
  const d = c.device;
  run("UPDATE devices SET status = 'arrêté', token_hash = NULL, ring_until = 0 WHERE id = ?", d.id);
  addAlert(d.user_id, d.id, 'arrêt', 'Le partage de « ' + d.name + ' » a été arrêté depuis l\'appareil.', true);
  c.send(200, { ok: true });
}, { device: true });

// Administration (statistiques seulement : jamais de positions)
route('POST', '/api/admin/login', (c) => {
  if (!ADMIN_PASSWORD) return c.fail(404, 'Administration désactivée.');
  if (limited('adm:' + c.ip, 8, 600000)) return c.fail(429, 'Trop de tentatives.');
  const a = Buffer.from(sha(String(c.body.password || ''))), b = Buffer.from(sha(ADMIN_PASSWORD));
  if (!crypto.timingSafeEqual(a, b)) return c.fail(401, 'Mot de passe incorrect.');
  c.send(200, { token: makeToken('a', 0, 8 * 3600000) });
}, { open: true });
route('GET', '/api/admin/stats', (c) => {
  if (!adminAuth(c.req)) return c.fail(401, 'Non autorisé.');
  c.send(200, {
    users: q('SELECT COUNT(*) c FROM users').c, devices: q('SELECT COUNT(*) c FROM devices').c, active: q("SELECT COUNT(*) c FROM devices WHERE status = 'actif'").c,
    byPlan: qa('SELECT plan, COUNT(*) n FROM users GROUP BY plan'), revenue: q("SELECT COALESCE(SUM(amount),0) s FROM pending_payments WHERE status = 'payé'").s, demo: payments.simulated,
  });
}, { open: true });

// ───────── Serveur ─────────
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/styles.css': 'styles.css', '/logo.svg': 'logo.svg', '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png', '/manifest.webmanifest': 'manifest.webmanifest' };
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json' };
const cache = new Map();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); const p = url.pathname;
    if (!p.startsWith('/api/')) {
      const f = STATIC[p];
      if (!f || req.method !== 'GET') return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
      if (!cache.has(f)) { try { cache.set(f, fs.readFileSync(path.join(__dirname, f))); } catch { return send(res, 404, 'Introuvable', 'text/plain'); } }
      return send(res, 200, cache.get(f), TYPES[f.split('.').pop()] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
    }
    const r = routes.find((x) => x.method === req.method && x.re.test(p));
    if (!r) return fail(res, 404, 'Route inconnue.');
    const ip = ipOf(req);
    if (limited('all:' + ip, 600, 60000)) return fail(res, 429, 'Trop de requêtes.');
    let raw = '', body = {};
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try { raw = await readBody(req); body = raw ? JSON.parse(raw) : {}; } catch { return fail(res, 400, 'Requête invalide.'); }
      if (!body || typeof body !== 'object') body = {};
    }
    const c = { req, ip, body, raw, send: (code, o) => send(res, code, o), fail: (code, m) => fail(res, code, m) };
    if (r.opts.device) { c.device = deviceAuth(req); if (!c.device) return fail(res, 401, 'Appareil non reconnu (partage arrêté ou supprimé).'); }
    else if (!r.opts.open) { c.user = userAuth(req); if (!c.user) return fail(res, 401, 'Connexion requise.'); }
    await r.handler(c, ...r.re.exec(p).slice(1));
  } catch (e) {
    console.error('Erreur :', e && e.message);
    if (!res.headersSent) fail(res, 500, 'Erreur du serveur.');
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(APP_NAME + ' écoute sur le port ' + PORT + (payments.simulated ? ' (paiements : DÉMONSTRATION)' : ' (paiements : Wave réel)')));
  setInterval(() => { try { maintenance(); } catch (e) { console.error('maintenance', e.message); } reconcile().catch(() => {}); }, TICK_MS).unref();
}
module.exports = { server, PLANS, maintenance };
