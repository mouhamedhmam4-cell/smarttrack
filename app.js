'use strict';
// SmartTrack – interface (JavaScript pur, aucun texte inséré en HTML brut : tout passe par textContent).
(() => {
  const $app = document.getElementById('app');
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignoré */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* ignoré */ } },
  };
  let me = null, config = { name: 'SmartTrack', demo: true };
  let timers = [];
  const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }

  async function api(method, url, body, tokenKey = 'st_token') {
    const headers = { 'Content-Type': 'application/json' };
    const t = store.get(tokenKey); if (t) headers.Authorization = 'Bearer ' + t;
    let r;
    try { r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
    catch { throw new Error('Pas de connexion au serveur.'); }
    let data = {}; try { data = await r.json(); } catch { /* vide */ }
    if (!r.ok) { const e = new Error(data.error || 'Erreur ' + r.status); e.status = r.status; throw e; }
    return data;
  }
  const dapi = (m, u, b) => api(m, u, b, 'st_device');

  const fmt = (t) => t ? new Date(t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  const ago = (t) => {
    if (!t) return 'jamais';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'il y a ' + s + ' s';
    if (s < 3600) return 'il y a ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'il y a ' + Math.round(s / 3600) + ' h';
    return 'il y a ' + Math.round(s / 86400) + ' j';
  };
  const ICON = { phone: '📱', tablet: '📟', laptop: '💻', other: '📍' };
  const KIND = { phone: 'Téléphone', tablet: 'Tablette', laptop: 'Ordinateur', other: 'Autre' };

  // ───────── Carte (tuiles OpenStreetMap, sans bibliothèque) ─────────
  function TileMap(opts = {}) {
    const el = h('div', { class: 'map' + (opts.tall ? ' tall' : '') });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    poly.setAttribute('fill', 'none'); poly.setAttribute('stroke', '#1769aa'); poly.setAttribute('stroke-width', '4'); poly.setAttribute('stroke-opacity', '.7');
    poly.setAttribute('stroke-linecap', 'round'); poly.setAttribute('stroke-linejoin', 'round');
    svg.append(poly); el.append(svg);
    const tiles = new Map(); let markers = [], path = [], pins = [];
    let view = { lat: 14.7167, lng: -17.4677, z: 12 };
    const T = 256;
    const toPx = (lat, lng, z) => {
      const n = T * 2 ** z, s = Math.sin(lat * Math.PI / 180);
      return { x: (lng + 180) / 360 * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
    };
    const toLL = (x, y, z) => {
      const n = T * 2 ** z, a = Math.PI - 2 * Math.PI * y / n;
      return { lat: 180 / Math.PI * Math.atan(Math.sinh(a)), lng: x / n * 360 - 180 };
    };
    function render() {
      const w = el.clientWidth || 300, hh = el.clientHeight || 300, z = view.z, n = 2 ** z;
      const c = toPx(view.lat, view.lng, z), x0 = c.x - w / 2, y0 = c.y - hh / 2;
      const need = new Set();
      for (let tx = Math.floor(x0 / T); tx <= Math.floor((x0 + w) / T); tx++) {
        for (let ty = Math.floor(y0 / T); ty <= Math.floor((y0 + hh) / T); ty++) {
          if (ty < 0 || ty >= n) continue;
          const wx = ((tx % n) + n) % n, key = z + '/' + wx + '/' + ty + '@' + tx;
          need.add(key);
          let img = tiles.get(key);
          if (!img) {
            img = h('img', { class: 'tile', alt: '', draggable: 'false', referrerpolicy: 'origin', src: 'https://tile.openstreetmap.org/' + z + '/' + wx + '/' + ty + '.png' });
            tiles.set(key, img); el.insertBefore(img, svg);
          }
          img.style.left = Math.round(tx * T - x0) + 'px'; img.style.top = Math.round(ty * T - y0) + 'px';
        }
      }
      for (const [k, img] of tiles) if (!need.has(k)) { img.remove(); tiles.delete(k); }
      pins.forEach((p) => p.remove()); pins = [];
      for (const m of markers) {
        const p = toPx(m.lat, m.lng, z);
        const pin = h('div', { class: 'pin ' + (m.cls || 'on'), title: m.label || '', onclick: m.onClick });
        pin.style.left = Math.round(p.x - x0) + 'px'; pin.style.top = Math.round(p.y - y0) + 'px';
        el.append(pin); pins.push(pin);
        if (m.label) { const tag = h('div', { class: 'tag' }, m.label); tag.style.left = pin.style.left; tag.style.top = pin.style.top; el.append(tag); pins.push(tag); }
      }
      poly.setAttribute('points', path.map((q) => { const p = toPx(q.lat, q.lng, z); return Math.round(p.x - x0) + ',' + Math.round(p.y - y0); }).join(' '));
    }
    const setView = (lat, lng, z) => { view = { lat, lng, z: Math.max(2, Math.min(18, z == null ? view.z : z)) }; render(); };
    function fit(points) {
      if (!points.length) return;
      if (points.length === 1) return setView(points[0].lat, points[0].lng, 15);
      const w = el.clientWidth || 300, hh = el.clientHeight || 300;
      const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng);
      const cl = (Math.min(...lats) + Math.max(...lats)) / 2, cg = (Math.min(...lngs) + Math.max(...lngs)) / 2;
      for (let z = 17; z >= 2; z--) {
        const a = toPx(Math.max(...lats), Math.min(...lngs), z), b = toPx(Math.min(...lats), Math.max(...lngs), z);
        if (Math.abs(b.x - a.x) < w - 80 && Math.abs(b.y - a.y) < hh - 80) return setView(cl, cg, z);
      }
      setView(cl, cg, 2);
    }
    let drag = null;
    el.addEventListener('pointerdown', (e) => { if (e.target.closest('.zoom') || e.target.classList.contains('pin')) return; drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const c = toPx(view.lat, view.lng, view.z), ll = toLL(c.x - (e.clientX - drag.x), c.y - (e.clientY - drag.y), view.z);
      drag = { x: e.clientX, y: e.clientY }; view.lat = Math.max(-80, Math.min(80, ll.lat)); view.lng = ll.lng; render();
    });
    el.addEventListener('pointerup', () => { drag = null; });
    el.addEventListener('wheel', (e) => { e.preventDefault(); setView(view.lat, view.lng, view.z + (e.deltaY < 0 ? 1 : -1)); }, { passive: false });
    el.addEventListener('dblclick', () => setView(view.lat, view.lng, view.z + 1));
    el.append(h('div', { class: 'zoom' }, h('button', { type: 'button', 'aria-label': 'Zoom +', onclick: () => setView(view.lat, view.lng, view.z + 1) }, '+'), h('button', { type: 'button', 'aria-label': 'Zoom -', onclick: () => setView(view.lat, view.lng, view.z - 1) }, '−')));
    el.append(h('div', { class: 'attr' }, '© OpenStreetMap'));
    new ResizeObserver(render).observe(el);
    return { el, setView, fit, render, setMarkers: (m) => { markers = m; render(); }, setPath: (p) => { path = p; render(); } };
  }

  // ───────── Gabarit ─────────
  function shell(content, active) {
    const nav = h('nav', {});
    const link = (href, text, key, extra) => nav.append(h('a', { href, class: active === key ? 'on' : '' }, text, extra));
    if (me) {
      link('#/tableau', 'Mes appareils', 'tableau');
      link('#/alertes', 'Alertes ', 'alertes', me.unread ? h('span', { class: 'badge' }, me.unread) : null);
      link('#/abonnement', 'Abonnement', 'abonnement');
      link('#/lier', 'Partager cet appareil', 'lier');
      link('#/compte', 'Compte', 'compte');
    } else {
      link('#/abonnement', 'Formules', 'abonnement');
      link('#/connexion', 'Connexion', 'connexion');
      link('#/inscription', 'Créer un compte', 'inscription');
    }
    const top = h('header', { class: 'top' }, h('a', { class: 'brand', href: me ? '#/tableau' : '#/' }, h('img', { src: '/logo.svg', alt: '' }), 'SmartTrack'), nav);
    const foot = h('footer', { class: 'site' },
      h('div', {}, 'SMARTTRACK – Universal Device Locator'),
      h('div', {}, 'Le partage de localisation nécessite l\'autorisation du propriétaire de chaque appareil.'),
      h('div', {}, h('a', { href: '#/conditions' }, 'Conditions'), h('a', { href: '#/confidentialite' }, 'Confidentialité'), h('a', { href: '#/contact' }, 'Contact')));
    $app.replaceChildren(top, h('main', {}, config.demo ? h('div', { class: 'notice' }, 'Mode démonstration : les paiements sont simulés, aucun vrai argent n\'est débité.') : null, content, foot));
  }
  const needLogin = () => { if (!me) { location.hash = '#/connexion'; return true; } return false; };
  async function refreshMe() {
    if (!store.get('st_token')) { me = null; return; }
    try { me = await api('GET', '/api/me'); } catch (e) { if (e.status === 401) { store.del('st_token'); me = null; } }
  }

  // ───────── Pages ─────────
  function landing() {
    shell(h('div', {},
      h('div', { class: 'hero' }, h('img', { src: '/logo.svg', alt: '', width: 90, height: 90 }), h('h1', {}, 'Retrouve tes appareils'),
        h('p', {}, 'Enregistre tes téléphones, tablettes et ordinateurs, puis vois où ils sont sur la carte. Chaque personne a son propre compte.'),
        h('div', { class: 'row', style: null }, h('a', { class: 'btn', href: '#/inscription' }, 'Créer mon compte'), h('a', { class: 'btn alt', href: '#/abonnement' }, 'Voir les formules'))),
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', {}, '1. Ajoute un appareil'), h('p', {}, 'Tu reçois un code valable 15 minutes.')),
        h('div', { class: 'card' }, h('h2', {}, '2. Saisis le code dessus'), h('p', {}, 'Sur l\'appareil, la personne accepte clairement le partage.')),
        h('div', { class: 'card' }, h('h2', {}, '3. Suis-le sur la carte'), h('p', {}, 'Position en direct, historique, mode perdu et sonnerie à distance.'))),
      h('div', { class: 'notice consent' }, 'Respect de la vie privée : un appareil n\'est jamais suivi à son insu. Un bandeau visible reste affiché sur l\'appareil suivi, qui peut arrêter le partage à tout moment.')), '');
  }

  function authPage(mode) {
    const reg = mode === 'inscription';
    const err = h('div', { class: 'err' });
    const f = {
      name: h('input', { autocomplete: 'name', maxlength: 60 }), email: h('input', { type: 'email', autocomplete: 'email', maxlength: 120 }),
      pw: h('input', { type: 'password', autocomplete: reg ? 'new-password' : 'current-password', maxlength: 200 }), ok: h('input', { type: 'checkbox' }),
    };
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try {
        const r = await api('POST', reg ? '/api/register' : '/api/login', { name: f.name.value, email: f.email.value, password: f.pw.value, accept: f.ok.checked });
        store.set('st_token', r.token); await refreshMe(); location.hash = '#/tableau';
      } catch (x) { err.textContent = x.message; }
    } },
      h('h1', {}, reg ? 'Créer mon compte' : 'Connexion'),
      reg ? [h('label', {}, 'Ton nom'), f.name] : null,
      h('label', {}, 'E-mail'), f.email, h('label', {}, 'Mot de passe' + (reg ? ' (8 caractères minimum)' : '')), f.pw,
      reg ? h('label', { class: 'check' }, f.ok, h('span', {}, 'J\'accepte les ', h('a', { href: '#/conditions' }, 'conditions'), ' et la ', h('a', { href: '#/confidentialite' }, 'politique de confidentialité'), '.')) : null,
      err, h('button', { class: 'btn', type: 'submit' }, reg ? 'Créer mon compte' : 'Me connecter'),
      h('p', { class: 'muted' }, reg ? h('span', {}, 'Déjà inscrit ? ', h('a', { href: '#/connexion' }, 'Connexion')) : h('span', {}, 'Pas de compte ? ', h('a', { href: '#/inscription' }, 'Inscription'))));
    shell(h('div', { style: null }, form), mode);
  }

  async function dashboard() {
    if (needLogin()) return;
    const map = TileMap(); const list = h('div', {});
    const info = h('p', { class: 'muted' });
    shell(h('div', {}, h('div', { class: 'row' }, h('h1', {}, 'Mes appareils'), h('a', { class: 'btn small', href: '#/ajouter' }, '+ Ajouter')), info, map.el, list), 'tableau');
    let first = true;
    async function load() {
      let devs; try { devs = await api('GET', '/api/devices'); } catch { return; }
      info.textContent = me.plan + ' · ' + devs.length + '/' + me.devicesMax + ' appareil' + (me.devicesMax > 1 ? 's' : '');
      const located = devs.filter((d) => d.lat != null && d.enabled);
      map.setMarkers(located.map((d) => ({ lat: d.lat, lng: d.lng, label: d.name, cls: d.lost ? 'lost' : d.online ? 'on' : 'off', onClick: () => { location.hash = '#/appareil/' + d.id; } })));
      if (first && located.length) { map.fit(located); first = false; }
      list.replaceChildren(...(devs.length ? devs.map((d) => h('div', { class: 'card dev' },
        h('div', {}, h('div', { class: 'name' }, ICON[d.kind], ' ', d.name), h('div', { class: 'muted' }, h('span', { class: 'dot ' + (d.lost ? 'lost' : d.online ? 'on' : '') }),
          !d.enabled ? 'Désactivé (au-delà de ta formule)' : d.status === 'à lier' ? 'En attente de liaison' : d.status === 'arrêté' ? 'Partage arrêté' : (d.online ? 'En ligne' : 'Hors ligne') + ' · vu ' + ago(d.lastSeen) + (d.battery != null ? ' · 🔋 ' + d.battery + ' %' : ''))),
        h('a', { class: 'btn alt small', href: '#/appareil/' + d.id }, 'Détails'))) : [h('div', { class: 'card' }, 'Aucun appareil pour le moment. Clique sur « + Ajouter ».')]));
    }
    await load(); timers.push(setInterval(load, 10000));
  }

  function addDevice() {
    if (needLogin()) return;
    const err = h('div', { class: 'err' }), name = h('input', { maxlength: 40, placeholder: 'Ex. : Téléphone de Awa' });
    const kind = h('select', {}, ...Object.entries(KIND).map(([k, v]) => h('option', { value: k }, v)));
    shell(h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try { const d = await api('POST', '/api/devices', { name: name.value, kind: kind.value }); location.hash = '#/appareil/' + d.id; await refreshMe(); }
      catch (x) { err.textContent = x.message; if (x.status === 403) err.append(' ', h('a', { href: '#/abonnement' }, 'Voir les formules')); }
    } }, h('h1', {}, 'Ajouter un appareil'), h('label', {}, 'Nom'), name, h('label', {}, 'Type'), kind, err, h('button', { class: 'btn', type: 'submit' }, 'Créer et obtenir le code')), 'tableau');
  }

  async function deviceDetail(id) {
    if (needLogin()) return;
    const map = TileMap({ tall: true }); const box = h('div', {}), err = h('div', { class: 'err' });
    shell(h('div', {}, h('p', {}, h('a', { href: '#/tableau' }, '← Mes appareils')), box, err), 'tableau');
    let fitted = false, hist = [];
    try { hist = (await api('GET', '/api/devices/' + id + '/history')); } catch { /* ignoré */ }
    async function load() {
      let d; try { d = await api('GET', '/api/devices/' + id); } catch (x) { box.replaceChildren(h('div', { class: 'card' }, x.message)); return; }
      const act = async (fn) => { err.textContent = ''; try { await fn(); await load(); } catch (x) { err.textContent = x.message; } };
      const msg = h('input', { maxlength: 140, placeholder: 'Message affiché sur l\'appareil (ex. : appelle-moi)', value: d.lostMessage || '' });
      const phone = h('input', { maxlength: 30, placeholder: 'Numéro à appeler', value: d.lostPhone || '' });
      const parts = [h('h1', {}, ICON[d.kind], ' ', d.name)];
      if (d.status === 'à lier' || d.status === 'arrêté') {
        parts.push(h('div', { class: 'card' }, h('h2', {}, d.status === 'à lier' ? 'Lie cet appareil' : 'Le partage a été arrêté'),
          d.pairCode ? [h('p', {}, 'Sur l\'appareil à suivre, ouvre cette même application, va dans « Partager cet appareil » et saisis ce code (valable jusqu\'à ' + fmt(d.pairExpires) + ') :'), h('div', { class: 'code' }, d.pairCode)] : h('p', {}, 'Génère un nouveau code pour le (re)lier.'),
          h('p', { class: 'muted' }, 'La personne qui tient l\'appareil devra accepter le partage elle-même.'),
          h('div', { class: 'row' }, h('button', { class: 'btn alt small', onclick: () => act(() => api('POST', '/api/devices/' + id + '/newcode')) }, 'Nouveau code'))));
      } else if (!d.enabled) {
        parts.push(h('div', { class: 'card' }, 'Cet appareil est désactivé car ta formule ne couvre plus autant d\'appareils. ', h('a', { href: '#/abonnement' }, 'Voir les formules')));
      } else {
        parts.push(h('div', { class: 'card' }, h('span', { class: 'dot ' + (d.lost ? 'lost' : d.online ? 'on' : '') }), d.online ? 'En ligne' : 'Hors ligne', ' · dernière position ' + ago(d.lastSeen) + (d.acc != null ? ' (±' + Math.round(d.acc) + ' m)' : '') + (d.battery != null ? ' · 🔋 ' + d.battery + ' %' + (d.charging ? ' ⚡' : '') : ''),
          d.lastSeen && !d.online ? h('p', { class: 'muted' }, 'Hors ligne : la page de partage est probablement fermée ou sans réseau. Dernière position connue affichée.') : null));
        parts.push(map.el);
        parts.push(h('div', { class: 'card' }, h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: () => act(() => api('POST', '/api/devices/' + id + '/ring')) }, '🔔 Faire sonner (30 s)'),
          d.lat != null ? h('a', { class: 'btn alt', target: '_blank', rel: 'noopener', href: 'https://www.openstreetmap.org/?mlat=' + d.lat + '&mlon=' + d.lng + '#map=17/' + d.lat + '/' + d.lng }, 'Ouvrir dans OpenStreetMap') : null),
          h('p', { class: 'muted' }, 'Historique conservé ' + hist.days + ' jour' + (hist.days > 1 ? 's' : '') + ' avec ta formule · ' + (hist.points || []).length + ' points.')));
        parts.push(h('div', { class: 'card' }, h('h2', {}, d.lost ? '🚨 Mode perdu activé' : 'Mode perdu'),
          h('p', { class: 'muted' }, 'Affiche ton message sur l\'écran de l\'appareil et accélère la mise à jour de la position.'), msg, phone,
          h('div', { class: 'row' }, d.lost ? h('button', { class: 'btn alt', onclick: () => act(() => api('POST', '/api/devices/' + id + '/lost', { lost: false })) }, 'Désactiver')
            : h('button', { class: 'btn danger', onclick: () => act(() => api('POST', '/api/devices/' + id + '/lost', { lost: true, message: msg.value, phone: phone.value })) }, 'Activer le mode perdu'))));
      }
      const nm = h('input', { value: d.name, maxlength: 40 });
      parts.push(h('div', { class: 'card' }, h('h2', {}, 'Réglages'), h('div', { class: 'row' }, nm,
        h('button', { class: 'btn alt small', onclick: () => act(() => api('PATCH', '/api/devices/' + id, { name: nm.value })) }, 'Renommer'),
        h('button', { class: 'btn danger small', onclick: async () => { if (confirm('Supprimer cet appareil et son historique ?')) { await api('DELETE', '/api/devices/' + id); await refreshMe(); location.hash = '#/tableau'; } } }, 'Supprimer'))));
      box.replaceChildren(...parts);
      if (d.enabled && d.status === 'actif') {
        map.setPath((hist.points || []).map((p) => ({ lat: p.lat, lng: p.lng })));
        if (d.lat != null) {
          map.setMarkers([{ lat: d.lat, lng: d.lng, label: d.name, cls: d.lost ? 'lost' : d.online ? 'on' : 'off' }]);
          if (!fitted) { fitted = true; map.fit([{ lat: d.lat, lng: d.lng }, ...(hist.points || [])]); }
        }
      }
    }
    await load();
    timers.push(setInterval(async () => { try { hist = await api('GET', '/api/devices/' + id + '/history'); } catch { /* ignoré */ } load(); }, 10000));
  }

  // ───────── Cet appareil : liaison + partage ─────────
  let share = null; // { watchId, pingTimer, wake, audio }
  function stopShareLocal() {
    if (!share) return;
    if (share.watchId != null) navigator.geolocation.clearWatch(share.watchId);
    clearInterval(share.pingTimer); clearInterval(share.ringTimer);
    try { share.wake && share.wake.release(); } catch { /* ignoré */ }
    try { share.audio && share.audio.close(); } catch { /* ignoré */ }
    share = null;
  }
  function pairPage() {
    if (store.get('st_device')) { location.hash = '#/cet-appareil'; return; }
    const err = h('div', { class: 'err' }), code = h('input', { placeholder: 'ABCD-EFGH', maxlength: 12, autocapitalize: 'characters', autocomplete: 'off' }), ok = h('input', { type: 'checkbox' });
    shell(h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try {
        const r = await api('POST', '/api/device/pair', { code: code.value, consent: ok.checked }, 'none');
        store.set('st_device', r.token); location.hash = '#/cet-appareil';
      } catch (x) { err.textContent = x.message; }
    } }, h('h1', {}, 'Partager cet appareil'),
      h('p', {}, 'Saisis le code affiché dans le compte de la personne qui veut te localiser.'), h('label', {}, 'Code de liaison'), code,
      h('label', { class: 'check' }, ok, h('span', {}, 'Je suis le propriétaire de cet appareil (ou j\'ai son autorisation) et j\'accepte de partager sa position. Un bandeau restera affiché et je pourrai arrêter à tout moment.')),
      err, h('button', { class: 'btn', type: 'submit' }, 'Accepter et partager')), 'lier');
  }

  function tracked() {
    if (!store.get('st_device')) { location.hash = '#/lier'; return; }
    const banner = h('div', { class: 'banner' }, 'Partage de position en cours…'), body = h('div', {}), err = h('div', { class: 'err' });
    $app.replaceChildren(banner, h('main', {}, body, err));
    const state = { name: '', owner: '', pos: null, started: false };
    const startBtn = h('button', { class: 'btn', onclick: start }, '▶ Démarrer le partage');
    const stopBtn = h('button', { class: 'btn danger', onclick: async () => {
      if (!confirm('Arrêter le partage de cet appareil ?')) return;
      try { await dapi('POST', '/api/device/leave'); } catch { /* ignoré */ }
      stopShareLocal(); store.del('st_device'); location.hash = '#/lier';
    } }, '■ Arrêter le partage');
    const status = h('p', { class: 'muted' }, 'En attente de la première position…');
    const lostBox = h('div', {});
    function draw() {
      banner.textContent = '📍 « ' + state.name + ' » partage sa position avec ' + state.owner;
      body.replaceChildren(h('div', { class: 'card' }, h('h1', {}, state.name),
        h('p', {}, 'Cet appareil partage sa position avec ', h('b', {}, state.owner), '. Garde cette page ouverte : le navigateur ne peut pas envoyer la position quand la page est fermée.'),
        status, h('div', { class: 'row' }, state.started ? null : startBtn, stopBtn)), lostBox);
    }
    function beep() {
      if (!share || !share.audio) return;
      const a = share.audio, o = a.createOscillator(), g = a.createGain();
      o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.4; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + 0.35);
    }
    async function ping() {
      if (!state.pos) return;
      let bat = {}; try { if (navigator.getBattery) { const b = await navigator.getBattery(); bat = { battery: Math.round(b.level * 100), charging: b.charging }; } } catch { /* ignoré */ }
      try {
        const r = await dapi('POST', '/api/device/ping', { lat: state.pos.latitude, lng: state.pos.longitude, acc: state.pos.accuracy, ...bat });
        status.textContent = r.enabled ? 'Dernière position envoyée : ' + fmt(Date.now()) + ' (±' + Math.round(state.pos.accuracy || 0) + ' m)' : 'Le partage est suspendu : la formule du propriétaire ne couvre plus cet appareil.';
        err.textContent = '';
        banner.classList.toggle('lost', !!r.lost);
        lostBox.replaceChildren(...(r.lost ? [h('div', { class: 'card' }, h('h2', {}, '🚨 Appareil déclaré perdu'), h('p', {}, r.message || 'Merci de contacter le propriétaire.'), r.phone ? h('p', {}, 'Contact : ', h('a', { href: 'tel:' + r.phone }, r.phone)) : null)] : []));
        if (r.ring && share && !share.ringTimer) { share.ringTimer = setInterval(beep, 600); }
        if (!r.ring && share && share.ringTimer) { clearInterval(share.ringTimer); share.ringTimer = null; }
        if (share && r.intervalSec) { clearInterval(share.pingTimer); share.pingTimer = setInterval(ping, r.intervalSec * 1000); }
      } catch (x) {
        if (x.status === 401) { stopShareLocal(); store.del('st_device'); alert('Le propriétaire a supprimé cet appareil : le partage est arrêté.'); location.hash = '#/lier'; }
        else err.textContent = x.message;
      }
    }
    async function start() {
      err.textContent = '';
      if (!navigator.geolocation) { err.textContent = 'Ce navigateur ne sait pas donner la position.'; return; }
      state.started = true; draw();
      share = { watchId: null, pingTimer: null, ringTimer: null, wake: null, audio: null };
      try { share.audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* ignoré */ }
      try { if (navigator.wakeLock) share.wake = await navigator.wakeLock.request('screen'); } catch { /* ignoré */ }
      share.watchId = navigator.geolocation.watchPosition((p) => { const first = !state.pos; state.pos = p.coords; if (first) ping(); },
        (e) => { err.textContent = e.code === 1 ? 'Autorisation de localisation refusée : active-la dans les réglages du navigateur.' : 'Position indisponible pour le moment.'; state.started = false; draw(); },
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
      share.pingTimer = setInterval(ping, 30000);
    }
    dapi('GET', '/api/device/me').then((m) => { state.name = m.name; state.owner = m.owner; draw(); }).catch((x) => {
      if (x.status === 401) { store.del('st_device'); location.hash = '#/lier'; } else { err.textContent = x.message; }
    });
    document.addEventListener('visibilitychange', async () => { if (share && document.visibilityState === 'visible' && !share.wake && navigator.wakeLock) { try { share.wake = await navigator.wakeLock.request('screen'); } catch { /* ignoré */ } } });
  }

  // ───────── Abonnement ─────────
  async function subscription() {
    let plans = []; try { plans = await api('GET', '/api/plans'); } catch { /* ignoré */ }
    if (me) await refreshMe();
    const err = h('div', { class: 'err' });
    const cur = me ? me.plan : null;
    async function choose(p) {
      if (!me) { location.hash = '#/inscription'; return; }
      err.textContent = '';
      try {
        const r = await api('POST', '/api/subscribe', { plan: p.name });
        if (r.url) { location.href = r.url; return; }
        await refreshMe(); subscription();
      } catch (x) { err.textContent = x.message; }
    }
    shell(h('div', { class: 'subscription-page' },
      h('header', {}, h('h1', {}, 'SMARTTRACK'), h('p', {}, 'Choisis la formule qui correspond à ton nombre d\'appareils')),
      me ? h('section', { class: 'current-plan' }, h('h2', {}, 'Formule actuelle : ' + me.plan),
        h('p', {}, me.devicesUsed + ' / ' + me.devicesMax + ' appareil' + (me.devicesMax > 1 ? 's' : '') + ' · historique ' + me.historyDays + ' jour' + (me.historyDays > 1 ? 's' : '') + (me.planUntil ? ' · valable jusqu\'au ' + new Date(me.planUntil).toLocaleDateString('fr-FR') : ''))) : null,
      err,
      h('section', { class: 'plans' }, ...plans.map((p) => h('div', { class: 'plan' + (p.name === cur ? ' current' : '') },
        h('h2', {}, p.name), h('h3', {}, p.price === 0 ? '0 FCFA' : p.price.toLocaleString('fr-FR').replace(/ /g, ' ') + ' FCFA / mois'),
        h('ul', {}, ...p.features.map((f) => h('li', {}, f[0], f[1] === 'soon' ? h('span', { class: 'soon' }, ' (bientôt)') : null))),
        h('button', { disabled: p.name === cur && (p.price === 0 || false), onclick: () => choose(p) }, p.name === cur ? (p.price === 0 ? 'Plan actuel' : 'Renouveler 30 jours') : (me && cur && plans.findIndex((x) => x.name === p.name) < plans.findIndex((x) => x.name === cur) ? 'Passer à ce plan' : 'Choisir ce plan'))))),
      h('p', { class: 'muted' }, 'Abonnement de 30 jours, sans renouvellement automatique. Si tu repasses à une formule plus petite, les appareils en trop sont désactivés (pas supprimés).'),
      ), 'abonnement');
  }

  async function alertsPage() {
    if (needLogin()) return;
    let items = []; try { items = await api('GET', '/api/alerts'); } catch { /* ignoré */ }
    const card = h('div', { class: 'card' }, items.length ? items.map((a) => h('div', { class: 'alert' + (a.read ? '' : ' new') }, h('div', {}, a.kind === 'batterie' ? '🔋' : a.kind === 'hors-ligne' ? '📴' : a.kind === 'abonnement' ? '💳' : '🔔'), h('div', {}, h('div', {}, a.text), h('div', { class: 'muted' }, fmt(a.created))))) : 'Aucune alerte.');
    shell(h('div', {}, h('h1', {}, 'Alertes'), !me.alerts ? h('div', { class: 'notice' }, 'Les alertes de sécurité (appareil hors ligne, batterie faible) sont incluses à partir de la formule STARTER. ', h('a', { href: '#/abonnement' }, 'Voir les formules')) : null, card), 'alertes');
    if (items.some((a) => !a.read)) { await api('POST', '/api/alerts/read'); await refreshMe(); }
  }

  function account() {
    if (needLogin()) return;
    const err = h('div', { class: 'err' }), pw = h('input', { type: 'password', autocomplete: 'current-password' });
    shell(h('div', {}, h('h1', {}, 'Mon compte'), h('div', { class: 'card' }, h('p', {}, me.name, ' · ', me.email), h('p', {}, 'Formule : ', h('b', {}, me.plan)),
      h('button', { class: 'btn alt', onclick: () => { store.del('st_token'); me = null; location.hash = '#/'; } }, 'Me déconnecter')),
      h('div', { class: 'card' }, h('h2', {}, 'Supprimer mon compte'), h('p', { class: 'muted' }, 'Supprime définitivement ton compte, tes appareils, ton historique de positions et tes alertes.'), h('label', {}, 'Mot de passe'), pw, err,
        h('button', { class: 'btn danger', onclick: async () => {
          if (!confirm('Supprimer définitivement ton compte et toutes les données ?')) return;
          try { await api('DELETE', '/api/me', { password: pw.value }); store.del('st_token'); me = null; location.hash = '#/'; } catch (x) { err.textContent = x.message; }
        } }, 'Supprimer définitivement'))), 'compte');
  }

  const LEGAL = {
    confidentialite: ['Politique de confidentialité', [
      ['Ce que nous collectons', 'Ton e-mail, ton nom, et pour chaque appareil lié : sa position, la précision, le niveau de batterie et l\'heure de la dernière mise à jour.'],
      ['Consentement', 'Un appareil n\'est lié qu\'après un code saisi sur l\'appareil lui-même et l\'acceptation explicite de son propriétaire. Un bandeau reste visible tant que le partage est actif et le propriétaire peut l\'arrêter à tout moment.'],
      ['Conservation', 'L\'historique est conservé selon ta formule (de 1 à 30 jours) puis supprimé automatiquement. Tu peux supprimer un appareil ou ton compte à tout moment : les données sont alors effacées.'],
      ['Partage', 'Seul le titulaire du compte voit les positions de ses appareils. Nous ne vendons aucune donnée. L\'administrateur ne voit que des statistiques globales.'],
      ['Carte', 'Les fonds de carte viennent d\'OpenStreetMap : ton navigateur contacte leurs serveurs pour télécharger les tuiles.'],
    ]],
    conditions: ['Conditions d\'utilisation', [
      ['Usage autorisé', 'SmartTrack sert à retrouver tes propres appareils ou ceux dont le propriétaire a donné son accord. Il est interdit de suivre une personne à son insu.'],
      ['Limites techniques', 'Dans un navigateur, la position n\'est envoyée que tant que la page de partage reste ouverte et que le réseau fonctionne. La précision dépend de l\'appareil. Aucune garantie de retrouver un appareil.'],
      ['Abonnements', 'Chaque paiement active une formule pour 30 jours, sans renouvellement automatique. À l\'expiration, le compte revient à la formule FREE et les appareils en trop sont désactivés, sans être supprimés.'],
      ['Résiliation', 'Tu peux supprimer ton compte à tout moment. Nous pouvons suspendre un compte utilisé pour surveiller quelqu\'un sans son consentement.'],
    ]],
  };
  function legal(k) { const [t, secs] = LEGAL[k]; shell(h('div', { class: 'card legal' }, h('h1', {}, t), ...secs.map(([a, b]) => [h('h2', {}, a), h('p', {}, b)])), ''); }
  function contact() { shell(h('div', { class: 'card' }, h('h1', {}, 'Contact'), h('p', {}, 'Écris-nous : ', h('a', { href: 'mailto:' + config.contact }, config.contact))), ''); }

  function admin() {
    const out = h('div', {}), err = h('div', { class: 'err' }), pw = h('input', { type: 'password' });
    async function stats(tok) {
      const r = await fetch('/api/admin/stats', { headers: { Authorization: 'Bearer ' + tok } }); const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      out.replaceChildren(h('div', { class: 'card' }, h('p', {}, 'Comptes : ', h('b', {}, d.users)), h('p', {}, 'Appareils : ', h('b', {}, d.devices), ' (actifs : ', d.active, ')'),
        h('p', {}, 'Revenus enregistrés : ', h('b', {}, d.revenue.toLocaleString('fr-FR') + ' FCFA'), d.demo ? ' (démonstration)' : ''), h('p', {}, d.byPlan.map((x) => x.plan + ' : ' + x.n).join(' · '))));
    }
    shell(h('div', { class: 'card' }, h('h1', {}, 'Administration'), h('label', {}, 'Mot de passe administrateur'), pw, err,
      h('button', { class: 'btn', onclick: async () => {
        err.textContent = '';
        try { const r = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) }); const d = await r.json(); if (!r.ok) throw new Error(d.error); await stats(d.token); } catch (x) { err.textContent = x.message; }
      } }, 'Voir les statistiques'), out), '');
  }

  // ───────── Routeur ─────────
  async function route() {
    clearTimers();
    const hash = location.hash.replace(/^#\/?/, ''), [p, arg] = hash.split('/');
    if (p !== 'cet-appareil') stopShareLocal();
    window.scrollTo(0, 0);
    if (p === 'cet-appareil') return tracked();
    switch (p) {
      case '': return me ? (location.hash = '#/tableau') : landing();
      case 'inscription': case 'connexion': return me ? (location.hash = '#/tableau') : authPage(p);
      case 'tableau': return dashboard();
      case 'ajouter': return addDevice();
      case 'appareil': return deviceDetail(Number(arg));
      case 'lier': return pairPage();
      case 'abonnement': return subscription();
      case 'alertes': return alertsPage();
      case 'compte': return account();
      case 'confidentialite': case 'conditions': return legal(p);
      case 'contact': return contact();
      case 'admin': return admin();
      default: return landing();
    }
  }
  window.addEventListener('hashchange', route);
  (async () => {
    try { config = await api('GET', '/api/config'); } catch { /* ignoré */ }
    await refreshMe(); route();
  })();
})();
