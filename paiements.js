'use strict';
// Prestataires de paiement. Deux modes :
//  - DÉMONSTRATION (par défaut, aucune clé) : tout est simulé, aucun vrai argent.
//  - WAVE RÉEL (clé WAVE_API_KEY renseignée) : encaissement, remboursement et paiements sortants via l'API officielle Wave.
// Orange Money : non branché (voir LISEZ-MOI) tant qu'Orange n'a pas fourni sa documentation et ses accès.
const crypto = require('node:crypto');

function makePayments(env = process.env, fetchImpl = (...a) => fetch(...a)) {
  const key = (env.WAVE_API_KEY || '').trim();
  const base = (env.WAVE_API_BASE || 'https://api.wave.com').replace(/\/+$/, '');
  const secret = (env.WAVE_WEBHOOK_SECRET || '').trim();
  const live = !!key;

  async function wave(method, path, body, idem) {
    const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
    if (idem) headers['Idempotency-Key'] = idem;
    let r;
    try {
      r = await fetchImpl(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    } catch (e) { return { ok: false, unknown: true, error: 'Wave ne répond pas (' + (e.name || 'réseau') + ')' }; }
    let data = {}; try { data = await r.json(); } catch { /* vide */ }
    if (r.ok) return { ok: true, data };
    const msg = data.message || data.code || ('erreur ' + r.status);
    return { ok: false, unknown: r.status >= 500, status: r.status, error: String(msg).slice(0, 200) };
  }

  const sim = () => 'SIM-' + crypto.randomBytes(4).toString('hex');
  const e164 = (n) => '+' + String(n).replace(/\D/g, '');

  return {
    live,
    simulated: !live,
    webhookReady: !!secret,
    // Moyens proposés aux clients et aux vendeurs
    collectMethods: live ? { wave: 'Wave' } : { wave: 'Wave', orange: 'Orange Money', carte: 'Carte bancaire' },
    payoutMethods: live ? { wave: 'Wave' } : { wave: 'Wave', orange: 'Orange Money' },

    // Le client paie la plateforme. En réel : renvoie un lien Wave à ouvrir ; en démo : payé tout de suite.
    async startCheckout({ amount, reference, successUrl, errorUrl }) {
      if (!live) return { ok: true, id: sim(), url: null, paid: true };
      const r = await wave('POST', '/v1/checkout/sessions', { amount: String(amount), currency: 'XOF', client_reference: reference, success_url: successUrl, error_url: errorUrl });
      if (!r.ok) return { ok: false, error: r.error };
      if (!r.data.id || !r.data.wave_launch_url) return { ok: false, error: 'Réponse Wave inattendue' };
      return { ok: true, id: r.data.id, url: r.data.wave_launch_url, paid: r.data.payment_status === 'succeeded' };
    },
    // 'paid' | 'pending' | 'dead' | 'unknown'
    async checkStatus(id) {
      if (!live) return 'paid';
      const r = await wave('GET', '/v1/checkout/sessions/' + encodeURIComponent(id));
      if (!r.ok) return r.status === 404 ? 'dead' : 'unknown';
      if (r.data.payment_status === 'succeeded') return 'paid';
      if (r.data.checkout_status === 'expired' || r.data.payment_status === 'cancelled') return 'dead';
      return 'pending';
    },
    async refund(id) {
      if (!live) return { ok: true };
      const r = await wave('POST', '/v1/checkout/sessions/' + encodeURIComponent(id) + '/refund', null);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    },
    // Paiement sortant (vendeur ou créateur). `key` = clé d'idempotence : renvoyer la même clé ne paie jamais deux fois.
    // Résultat : { ok:true, ref, done } | { ok:false, final:true } (refusé : on peut rendre l'argent) | { ok:false, final:false } (incertain : réessayer avec la même clé)
    async payout({ amount, method, number, key: idem, name }) {
      if (!live) return { ok: true, ref: sim(), done: true };
      if (method !== 'wave') return { ok: false, final: true, error: 'Seul Wave est branché pour les paiements sortants.' };
      const body = { currency: 'XOF', receive_amount: String(amount), mobile: e164(number), client_reference: idem };
      if (name) body.name = String(name).slice(0, 60);
      const r = await wave('POST', '/v1/payout', body, idem);
      if (!r.ok) return { ok: false, final: !r.unknown, error: r.error };
      if (r.data.status === 'failed') return { ok: false, final: true, error: 'Wave a refusé le paiement' };
      return { ok: true, ref: r.data.id || idem, done: r.data.status === 'succeeded' };
    },

    // Signature du webhook Wave : en-tête « Wave-Signature: t=<horodatage>,v1=<HMAC-SHA256(secret, horodatage + corps)> »
    verifyWebhook(rawBody, header) {
      if (!secret || !header) return false;
      const parts = Object.fromEntries(String(header).split(',').map((p) => p.trim().split('=')).filter((p) => p.length === 2));
      if (!parts.t || !parts.v1) return false;
      if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 600) return false;
      const want = crypto.createHmac('sha256', secret).update(parts.t + rawBody).digest('hex');
      const a = Buffer.from(want), b = Buffer.from(String(parts.v1));
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    },
  };
}
module.exports = { makePayments };
