'use strict';
// Tests de bout en bout : lance le vrai serveur et vérifie les règles (formules, consentement, historique, expiration…).
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
const PORT = 3900 + Math.floor(Math.random() * 90), B = 'http://127.0.0.1:' + PORT;
let pass = 0, bad = 0;
const ok = (c, m) => { if (c) pass++; else { bad++; console.log('  ÉCHEC : ' + m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(m, u, body, tok) {
  const r = await fetch(B + u, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await r.json(); } catch { /* vide */ } return { s: r.status, d };
}
async function signup(email, name = 'Awa Diop') { const r = await call('POST', '/api/register', { email, name, password: 'motdepasse1', accept: true }); return r.d.token; }
async function link(utok, name) {
  const dv = await call('POST', '/api/devices', { name }, utok); if (dv.s !== 201) return { dv };
  const p = await call('POST', '/api/device/pair', { code: dv.d.pairCode, consent: true });
  return { dv, p, id: dv.d.id, dtok: p.d.token };
}
(async () => {
  const srv = spawn(process.execPath, ['--no-warnings', 'server.js'], { env: { ...process.env, PORT, DATA_DIR: dir, ADMIN_PASSWORD: 'adm-secret', TICK_MS: '400', WAVE_API_KEY: '' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/config'); break; } catch { await sleep(100); } }
  try {
    // Pages et en-têtes
    let r = await fetch(B + '/'); ok(r.status === 200 && (await r.text()).includes('SmartTrack'), 'page d\'accueil');
    ok(/default-src 'self'/.test(r.headers.get('content-security-policy') || ''), 'CSP');
    for (const f of ['/app.js', '/styles.css', '/logo.svg', '/icon-192.png', '/manifest.webmanifest']) ok((await fetch(B + f)).status === 200, 'fichier ' + f);
    ok((await fetch(B + '/server.js')).status === 404, 'server.js non servi');
    ok((await fetch(B + '/data/smarttrack.db')).status === 404, 'base non servie');

    // Formules
    const plans = (await call('GET', '/api/plans')).d;
    const want = { FREE: [0, 1], STARTER: [500, 2], STANDARD: [1000, 4], PREMIUM: [1500, 7], BUSINESS: [5000, 20] };
    ok(plans.length === 5 && plans.every((p) => want[p.name] && want[p.name][0] === p.price && want[p.name][1] === p.devices), 'formules conformes');
    ok(plans.find((p) => p.name === 'BUSINESS').features.some((f) => f[1] === 'soon'), 'fonctions non livrées marquées « bientôt »');

    // Comptes
    ok((await call('POST', '/api/register', { email: 'x', name: 'Awa', password: 'motdepasse1', accept: true })).s === 400, 'e-mail invalide refusé');
    ok((await call('POST', '/api/register', { email: 'a@b.sn', name: 'Awa', password: 'court', accept: true })).s === 400, 'mot de passe court refusé');
    ok((await call('POST', '/api/register', { email: 'a@b.sn', name: 'Awa', password: 'motdepasse1' })).s === 400, 'acceptation des conditions obligatoire');
    const A = await signup('awa@test.sn'); ok(!!A, 'inscription');
    ok((await call('POST', '/api/register', { email: 'AWA@test.sn', name: 'Awa', password: 'motdepasse1', accept: true })).s === 409, 'e-mail déjà pris');
    ok((await call('POST', '/api/login', { email: 'awa@test.sn', password: 'faux-mdp' })).s === 401, 'mauvais mot de passe');
    const lg = await call('POST', '/api/login', { email: 'awa@test.sn', password: 'motdepasse1' }); ok(lg.s === 200 && lg.d.token, 'connexion');
    ok((await call('GET', '/api/me')).s === 401, 'API protégée sans jeton');
    ok((await call('GET', '/api/me', null, A.slice(0, -2) + 'xx')).s === 401, 'jeton falsifié refusé');
    const me = (await call('GET', '/api/me', null, A)).d; ok(me.plan === 'FREE' && me.devicesMax === 1, 'compte FREE par défaut');

    // Limite FREE : 1 appareil
    const l1 = await link(A, 'Téléphone Awa'); ok(l1.dv.s === 201 && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(l1.dv.d.pairCode), 'appareil créé avec code');
    ok(l1.p.s === 200 && l1.dtok, 'liaison avec consentement');
    const over = await call('POST', '/api/devices', { name: 'Deuxième' }, A); ok(over.s === 403 && /FREE/.test(over.d.error), 'FREE limité à 1 appareil (côté serveur)');

    // Consentement et codes
    const B1 = await signup('moussa@test.sn', 'Moussa');
    const dvB = (await call('POST', '/api/devices', { name: 'Tablette' }, B1)).d;
    ok((await call('POST', '/api/device/pair', { code: dvB.pairCode })).s === 400, 'liaison sans consentement refusée');
    ok((await call('POST', '/api/device/pair', { code: 'ZZZZ-ZZZZ', consent: true })).s === 404, 'code inconnu refusé');
    const okp = await call('POST', '/api/device/pair', { code: dvB.pairCode.toLowerCase().replace('-', ''), consent: true }); ok(okp.s === 200, 'code accepté (minuscules/sans tiret)');
    ok((await call('POST', '/api/device/pair', { code: dvB.pairCode, consent: true })).s === 404, 'code à usage unique');
    const dtokB = okp.d.token;
    const devsA = (await call('GET', '/api/devices', null, A)).d; ok(devsA.length === 1 && !('token_hash' in devsA[0]) && !JSON.stringify(devsA).includes(l1.dtok), 'le jeton appareil n\'est jamais renvoyé');
    ok((await call('GET', '/api/devices/' + dvB.id, null, A)).s === 404, 'impossible de voir l\'appareil d\'un autre compte');
    ok((await call('POST', '/api/devices/' + dvB.id + '/ring', {}, A)).s === 404, 'impossible de faire sonner l\'appareil d\'un autre');
    ok((await call('GET', '/api/devices/' + dvB.id + '/history', null, A)).s === 404, 'historique d\'un autre refusé');

    // Positions
    ok((await call('POST', '/api/device/ping', { lat: 14.7, lng: -17.4 })).s === 401, 'ping sans jeton refusé');
    ok((await call('POST', '/api/device/ping', { lat: 999, lng: 0 }, l1.dtok)).s === 400, 'position invalide refusée');
    const pg = await call('POST', '/api/device/ping', { lat: 14.7167, lng: -17.4677, acc: 12, battery: 80, charging: false }, l1.dtok);
    ok(pg.s === 200 && pg.d.enabled && !pg.d.lost && !pg.d.ring && pg.d.owner === 'Awa Diop', 'ping accepté');
    let dv = (await call('GET', '/api/devices/' + l1.id, null, A)).d; ok(dv.lat === 14.7167 && dv.online && dv.battery === 80, 'position visible par le propriétaire');
    let h = (await call('GET', '/api/devices/' + l1.id + '/history', null, A)).d; ok(h.days === 1 && h.points.length === 1, 'historique : 1 point');

    // Mode perdu + sonnerie
    ok((await call('POST', '/api/devices/' + l1.id + '/lost', { lost: true, message: 'Appelle-moi', phone: '+221770000000' }, A)).s === 200, 'mode perdu');
    ok((await call('POST', '/api/devices/' + l1.id + '/ring', {}, A)).s === 200, 'sonnerie demandée');
    const pg2 = await call('POST', '/api/device/ping', { lat: 14.7167, lng: -17.4677 }, l1.dtok);
    ok(pg2.d.lost && pg2.d.message === 'Appelle-moi' && pg2.d.ring, 'commandes reçues par l\'appareil (perdu + sonnerie)');
    await call('POST', '/api/devices/' + l1.id + '/lost', { lost: false }, A);

    // Abonnement (démonstration) : FREE → STANDARD
    ok((await call('POST', '/api/subscribe', { plan: 'NOPE' }, A)).s === 400, 'formule inconnue refusée');
    const sub = await call('POST', '/api/subscribe', { plan: 'STANDARD' }, A); ok(sub.s === 200 && sub.d.done, 'achat STANDARD (démo)');
    const me2 = (await call('GET', '/api/me', null, A)).d;
    ok(me2.plan === 'STANDARD' && me2.devicesMax === 4 && me2.historyDays === 15 && me2.alerts, 'formule STANDARD active');
    const days = (me2.planUntil - Date.now()) / 86400000; ok(days > 29.9 && days <= 30.01, 'durée 30 jours');
    await call('POST', '/api/subscribe', { plan: 'STANDARD' }, A);
    const days2 = ((await call('GET', '/api/me', null, A)).d.planUntil - Date.now()) / 86400000; ok(days2 > 59.9, 'renouvellement : +30 jours cumulés');
    for (const n of ['Tel 2', 'Tel 3', 'Tel 4']) ok((await link(A, n)).dv.s === 201, 'appareil ' + n);
    ok((await call('POST', '/api/devices', { name: 'Tel 5' }, A)).s === 403, 'STANDARD limité à 4 appareils');

    // Rétrogradation : appareils en trop désactivés, pas supprimés
    await call('POST', '/api/subscribe', { plan: 'FREE' }, A);
    const after = (await call('GET', '/api/devices', null, A)).d;
    ok(after.length === 4 && after.filter((d) => d.enabled).length === 1 && after[0].enabled, 'rétrogradation : 1 actif, 3 désactivés, rien de supprimé');
    const off = after.find((d) => !d.enabled); const tokOff = (await link(B1, 'x')).dtok; void tokOff;
    ok((await call('POST', '/api/devices/' + off.id + '/ring', {}, A)).s === 409, 'appareil désactivé : pas de sonnerie');

    // Expiration + rétention + alertes (base manipulée directement)
    const Z = await signup('zeina@test.sn', 'Zeina');
    await call('POST', '/api/subscribe', { plan: 'STARTER' }, Z);
    const z1 = await link(Z, 'Tel Zeina');
    await call('POST', '/api/device/ping', { lat: 14.7, lng: -17.4, battery: 9, charging: false }, z1.dtok);
    const raw = new DatabaseSync(path.join(dir, 'smarttrack.db'));
    const zid = raw.prepare('SELECT id FROM users WHERE email = ?').get('zeina@test.sn').id;
    raw.prepare('INSERT INTO positions(device_id, lat, lng, created) VALUES(?,?,?,?)').run(z1.id, 14.6, -17.3, Date.now() - 5 * 86400000);
    raw.prepare('INSERT INTO positions(device_id, lat, lng, created) VALUES(?,?,?,?)').run(z1.id, 14.65, -17.35, Date.now() - 2 * 86400000);
    raw.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now() - 40 * 60000, z1.id);
    await sleep(1200);
    const hz = (await call('GET', '/api/devices/' + z1.id + '/history', null, Z)).d;
    ok(hz.days === 3 && hz.points.every((p) => Date.now() - p.created < 3 * 86400000) && hz.points.length === 2, 'rétention STARTER : 3 jours (points plus anciens supprimés)');
    const al = (await call('GET', '/api/alerts', null, Z)).d.map((a) => a.kind);
    ok(al.includes('batterie'), 'alerte batterie faible (formule payante)'); ok(al.includes('hors-ligne'), 'alerte hors-ligne (formule payante)');
    const freeAlerts = (await call('GET', '/api/alerts', null, B1)).d.filter((a) => a.kind === 'batterie' || a.kind === 'hors-ligne'); ok(freeAlerts.length === 0, 'pas d\'alertes de sécurité en FREE');
    raw.prepare('UPDATE users SET plan_until = ? WHERE id = ?').run(Date.now() - 1000, zid);
    await sleep(1000);
    const mz = (await call('GET', '/api/me', null, Z)).d; ok(mz.plan === 'FREE' && !mz.planUntil, 'abonnement expiré : retour FREE automatique');
    ok((await call('GET', '/api/alerts', null, Z)).d.some((a) => /expiré/.test(a.text)), 'alerte d\'expiration');

    // Arrêt du partage par l'appareil
    ok((await call('POST', '/api/device/leave', {}, dtokB)).s === 200, 'l\'appareil arrête le partage');
    ok((await call('POST', '/api/device/ping', { lat: 14, lng: -17 }, dtokB)).s === 401, 'après arrêt, le jeton ne fonctionne plus');
    ok((await call('GET', '/api/alerts', null, B1)).d.some((a) => a.kind === 'arrêt'), 'le propriétaire est prévenu de l\'arrêt');
    const nc = await call('POST', '/api/devices/' + dvB.id + '/newcode', {}, B1); ok(nc.s === 200 && nc.d.pairCode, 'nouveau code après arrêt');

    // Suppression d'appareil du côté propriétaire
    ok((await call('DELETE', '/api/devices/' + l1.id, null, A)).s === 200, 'suppression d\'appareil');
    ok((await call('POST', '/api/device/ping', { lat: 14, lng: -17 }, l1.dtok)).s === 401, 'appareil supprimé : jeton invalide');

    // Webhook : refusé sans signature valide
    ok((await call('POST', '/api/webhooks/wave', { data: { client_reference: 'sub-1' } })).s === 401, 'webhook sans signature refusé');

    // Admin
    ok((await call('POST', '/api/admin/login', { password: 'mauvais' })).s === 401, 'admin : mauvais mot de passe');
    const ad = await call('POST', '/api/admin/login', { password: 'adm-secret' }); ok(ad.s === 200, 'admin : connexion');
    const st = await call('GET', '/api/admin/stats', null, ad.d.token); ok(st.s === 200 && st.d.users >= 3 && !JSON.stringify(st.d).includes('lat'), 'admin : statistiques sans positions');
    ok((await call('GET', '/api/admin/stats', null, A)).s === 401, 'admin : jeton utilisateur refusé');

    // Suppression de compte
    ok((await call('DELETE', '/api/me', { password: 'faux' }, B1)).s === 403, 'suppression compte : mot de passe exigé');
    ok((await call('DELETE', '/api/me', { password: 'motdepasse1' }, B1)).s === 200, 'compte supprimé');
    ok(raw.prepare('SELECT COUNT(*) c FROM devices WHERE user_id = (SELECT id FROM users WHERE email = ?)').get('moussa@test.sn').c === 0, 'données effacées avec le compte');
    ok((await call('POST', '/api/device/ping', { lat: 14, lng: -17 }, dtokB)).s === 401, 'appareils du compte supprimé inactifs');
    raw.close();
  } catch (e) { bad++; console.log('ERREUR TEST :', e); }
  srv.kill();
  console.log('\n' + (bad ? '✗ ' + bad + ' échec(s), ' : '✓ ') + pass + ' vérifications réussies');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
