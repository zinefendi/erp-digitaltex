/* 0.22.17 — Bandeau des fiches du Studio 3D (au-dessus du modèle 3D) + enregistrement automatique.
   Chargé APRÈS patron-studio.js. Ne modifie ni le bundle ni la commande : lit l'API et parle au Studio
   par les messages qu'il comprend déjà (ouvrir-fiche).
   - une puce par fiche de la commande ouverte : référence · couleur · pièces
   - clic = cette fiche est chargée dans le Studio 3D
   - toutes les 20 s, l'état de travail local du Studio est recopié sur le serveur (brouillon)
   Rien n'apparaît au catalogue, dans les PDF ou dans la Gestion : un brouillon n'a aucun numéro. */
(function () {
  'use strict';

  var HAUTEUR = 56;
  var INTERVALLE = 20000;
  var API = '/api/studio';

  var etat = { commande: null, statut: '', lignes: [], active: null, brouillons: {}, versions: {}, envoi: false, dernier: null };

  // ---------------------------------------------------------------- barre
  var style = document.createElement('style');
  style.textContent = [
    'body.bf-ouverte #ps{top:' + HAUTEUR + 'px!important}',
    '#bf-bar{position:fixed;left:0;right:0;top:0;height:' + HAUTEUR + 'px;z-index:2147483000;',
    'display:flex;align-items:center;gap:8px;padding:0 12px;background:#1f4f7d;color:#f1e8df;',
    'font:600 13px/1.2 system-ui,"Segoe UI",sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.18);overflow-x:auto;overflow-y:hidden}',
    '#bf-bar .bf-t{flex:0 0 auto;font-weight:700;letter-spacing:.2px;opacity:.9;margin-right:4px;white-space:nowrap}',
    '#bf-bar .bf-puce{flex:0 0 auto;display:flex;align-items:center;gap:7px;padding:7px 11px;border-radius:9px;',
    'background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.16);color:#fff;cursor:pointer;white-space:nowrap}',
    '#bf-bar .bf-puce:hover{background:rgba(255,255,255,.20)}',
    '#bf-bar .bf-puce.on{background:#e04a16;border-color:#e04a16;box-shadow:0 0 0 2px rgba(224,74,22,.35)}',
    '#bf-bar .bf-n{font-weight:800;opacity:.85}',
    '#bf-bar .bf-c{font-weight:400;opacity:.85}',
    '#bf-bar .bf-q{font-weight:400;opacity:.7;font-size:12px}',
    '#bf-bar .bf-d{width:7px;height:7px;border-radius:50%;background:#7fbf7f}',
    '#bf-bar .bf-d.b{background:#f0a030}',
    '#bf-bar .bf-et{flex:0 0 auto;margin-left:auto;font:500 12px/1.2 system-ui,sans-serif;opacity:.75;white-space:nowrap;padding-left:10px}',
    '#bf-bar .bf-et.ko{color:#ffd9a0;opacity:1}',
    '#bf-bar .bf-vide{font-weight:400;opacity:.6}'
  ].join('');
  document.head.appendChild(style);

  var bar = document.createElement('div');
  bar.id = 'bf-bar';
  bar.innerHTML = '<span class="bf-t">Fiches</span><span class="bf-vide">aucune commande ouverte</span><span class="bf-et"></span>';
  document.body.appendChild(bar);

  function texte(t) { var s = document.createElement('span'); s.textContent = t == null ? '' : String(t); return s; }

  function afficher() {
    bar.textContent = '';
    var titre = document.createElement('span');
    titre.className = 'bf-t';
    titre.textContent = etat.commande ? ('Fiches') : 'Fiches';
    bar.appendChild(titre);

    if (!etat.commande) {
      var v = document.createElement('span'); v.className = 'bf-vide';
      v.textContent = 'aucune commande ouverte';
      bar.appendChild(v);
    } else if (!etat.lignes.length) {
      var v2 = document.createElement('span'); v2.className = 'bf-vide';
      v2.textContent = 'commande sans fiche';
      bar.appendChild(v2);
    } else {
      etat.lignes.forEach(function (l, i) {
        var p = document.createElement('button');
        p.type = 'button';
        p.className = 'bf-puce' + (Number(l.id) === Number(etat.active) ? ' on' : '');
        p.title = (l.designation || l.reference || '') + ' — cliquer pour corriger cette fiche';
        var d = document.createElement('span');
        d.className = 'bf-d' + (etat.brouillons[cleDe(l)] ? ' b' : '');
        d.title = etat.brouillons[cleDe(l)] ? 'Brouillon enregistré' : 'Fiche enregistrée';
        p.appendChild(d);
        var n = document.createElement('span'); n.className = 'bf-n'; n.textContent = String(i + 1); p.appendChild(n);
        var r = document.createElement('span'); r.textContent = (l.reference || '') + (l.couleur ? ' · ' + l.couleur : ''); p.appendChild(r);
        var q = document.createElement('span'); q.className = 'bf-q'; q.textContent = (l.pieces || 0) + ' pcs'; p.appendChild(q);
        p.addEventListener('click', function () { ouvrir(l); });
        bar.appendChild(p);
      });
    }

    var e = document.createElement('span');
    e.className = 'bf-et' + (etat.dernier && etat.dernier.ko ? ' ko' : '');
    e.textContent = etat.dernier ? etat.dernier.texte : '';
    bar.appendChild(e);
  }

  function cleDe(l) { return 'ligne:' + l.id; }

  // ---------------------------------------------------------------- Studio : chargement d'une fiche
  // 0.22.17-bis : ne PLUS envoyer « ouvrir-fiche » (il attend un id de fiches.versions de la GESTION,
  // alors que la ligne porte un id de studio.versions → « Version introuvable »).
  // On passe par le chemin interne du Studio : « Voir la commande » puis [data-cedit="<ligne>"].
  // Commande terminée : on ouvre la fenêtre (bouton « Rouvrir ») et on attend la réouverture pour
  // charger la fiche tout seul — plus besoin de recliquer la puce.
  var MODIFIABLES = ['en_preparation', 'en_modification'];
  var surveillance = null;

  function dansStudio(sel) {
    var ps = document.getElementById('ps');
    return ps && ps.shadowRoot ? ps.shadowRoot.querySelector(sel) : null;
  }
  function tousDansStudio(sel) {
    var ps = document.getElementById('ps');
    return ps && ps.shadowRoot ? Array.prototype.slice.call(ps.shadowRoot.querySelectorAll(sel)) : [];
  }

  function ouvrir(l) {
    etat.active = Number(l.id);
    afficher();
    var vue = dansStudio('[data-a="cmdvoir"]');
    if (!vue) { etat.dernier = { texte: 'Studio indisponible : rechargez la page (Ctrl+F5)', ko: true }; afficher(); return; }
    var libre = MODIFIABLES.indexOf(etat.statut || '') >= 0;
    vue.click();
    if (libre) { essayerLigne(Number(l.id), 0); return; }
    etat.dernier = { texte: 'Commande ' + (etat.statut === 'terminee' ? 'terminée' : (etat.statut || 'non modifiable')) +
      ' : cliquez « Rouvrir (modifier) », la fiche se chargera ensuite', ko: false };
    afficher();
    surveiller(Number(l.id));
  }

  // la fenêtre « Voir la commande » se dessine juste après le clic : on réessaie un peu
  function essayerLigne(id, n) {
    var b = tousDansStudio('[data-cedit]').filter(function (x) { return Number(x.dataset.cedit) === id; })[0];
    if (b) { b.click(); fermerFenetre(); return; }
    if (n >= 10) { etat.dernier = { texte: 'Ligne absente de « Voir la commande »', ko: true }; afficher(); return; }
    setTimeout(function () { essayerLigne(id, n + 1); }, 130);
  }

  // après le chargement, on referme « Voir la commande » pour retrouver le Studio
  function fermerFenetre() {
    setTimeout(function () {
      var x = tousDansStudio('[data-close]')[0];
      if (x) x.click();
    }, 900);
  }

  // attend que la commande soit rouverte (le Studio envoie un motif puis POST /rouvrir)
  function surveiller(idLigne) {
    if (surveillance) clearInterval(surveillance);
    var essais = 0;
    surveillance = setInterval(function () {
      essais++;
      if (essais > 90) { clearInterval(surveillance); surveillance = null; return; }
      api('GET', '/commandes/' + etat.commande).then(function (c) {
        if (MODIFIABLES.indexOf(c.statut || '') < 0) return;
        clearInterval(surveillance); surveillance = null;
        etat.statut = c.statut;
        etat.lignes = c.lignes || etat.lignes;
        etat.dernier = { texte: 'Commande rouverte : chargement de la fiche…', ko: false };
        afficher();
        essayerLigne(idLigne, 0);
      }).catch(function () { /* on réessaie */ });
    }, 1200);
  }

  // ---------------------------------------------------------------- API
  function api(method, url, corps) {
    var o = { method: method, credentials: 'same-origin', headers: {} };
    if (corps !== undefined) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(corps); }
    return fetch(API + url, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.message || ('Erreur ' + r.status)); e.code = d.erreur; e.donnees = d; throw e; }
        return d;
      });
    });
  }

  function chargerCommande(id) {
    if (!id) return;
    etat.commande = Number(id);
    api('GET', '/commandes/' + id).then(function (c) {
      etat.statut = c.statut || '';
      etat.lignes = c.lignes || [];
      etat.versions = {};
      etat.lignes.forEach(function (l) { if (l.version_id) etat.versions[Number(l.version_id)] = Number(l.id); });
      if (!etat.active && etat.lignes.length === 1) etat.active = Number(etat.lignes[0].id);
      afficher();
      chargerBrouillons();
    }).catch(function (e) {
      etat.dernier = { texte: 'Commande illisible : ' + (e.message || ''), ko: true };
      afficher();
    });
  }

  function chargerBrouillons() {
    if (!etat.commande) return;
    api('GET', '/brouillons?commande=' + etat.commande).then(function (r) {
      etat.brouillons = {};
      (r.brouillons || []).forEach(function (b) { etat.brouillons[b.cle] = b; });
      afficher();
    }).catch(function () { /* silencieux : n'empêche jamais de travailler */ });
  }

  // ---------------------------------------------------------------- enregistrement automatique
  function instantane() {
    // le Studio conserve son état de travail en local (clé « …autosave ») : c'est exactement ce qu'on recopie
    var sortie = null;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || !/autosave$/i.test(k)) continue;
        var v = localStorage.getItem(k);
        if (v && v.length > 2) sortie = { source: k, donnees: JSON.parse(v) };
      }
    } catch (_) { return null; }
    return sortie;
  }

  function heure() { var d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }

  function enregistrer(forcer) {
    if (!etat.commande || !etat.active || etat.envoi) return;
    var l = etat.lignes.filter(function (x) { return Number(x.id) === Number(etat.active); })[0];
    if (!l) return;
    var snap = instantane();
    if (!snap) {
      if (forcer) { etat.dernier = { texte: 'Rien à enregistrer pour l’instant', ko: false }; afficher(); }
      return;
    }
    var cle = cleDe(l);
    var b = etat.brouillons[cle] || null;
    var contenu = { version: 1, ligne: { reference: l.reference, couleur: l.couleur, pieces: l.pieces, version_id: l.version_id }, studio: snap };
    var brut = JSON.stringify(contenu);
    if (!forcer && etat.dernier && etat.dernier.empreinte === brut) return;

    etat.envoi = true;
    etat.dernier = { texte: 'Enregistrement…', ko: false, empreinte: etat.dernier && etat.dernier.empreinte };
    afficher();

    api('PUT', '/brouillons', {
      commande_id: etat.commande,
      cle: cle,
      position: (etat.lignes.indexOf(l) + 1),
      libelle: (l.reference || '') + (l.couleur ? ' · ' + l.couleur : ''),
      contenu: contenu,
      version: b ? b.version : null
    }).then(function (r) {
      etat.brouillons[cle] = { id: r.id, version: r.version, cle: cle, maj_le: r.maj_le };
      etat.dernier = { texte: 'Enregistré ' + heure(), ko: false, empreinte: brut };
      etat.envoi = false;
      afficher();
    }).catch(function (e) {
      if (e.code === 'version_conflit' && e.donnees && e.donnees.courant) {
        etat.brouillons[cle] = e.donnees.courant;   // on repart de la version du serveur
        etat.dernier = { texte: 'Fiche modifiée ailleurs : reprise', ko: true, empreinte: null };
      } else {
        etat.dernier = { texte: 'Non enregistré — ' + (e.message || 'erreur'), ko: true, empreinte: null };
      }
      etat.envoi = false;
      afficher();
      setTimeout(function () { enregistrer(true); }, 8000);   // réessai, jamais de perte silencieuse
    });
  }

  // ---------------------------------------------------------------- messages de la coquille ERP
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || !e.data.erp) return;
    // la fenêtre du Studio demande un enregistrement immédiat avant de se fermer
    if (e.data.type === 'enregistrer-maintenant') {
      try { enregistrer(true); } catch (_) { /* */ }
      var dernier = etat.dernier || {};
      var ok = !(dernier.ko === true && /Non enregistré/.test(dernier.texte || ''));
      try {
        window.parent.postMessage({ erp: true, type: 'brouillon-etat', ok: ok, texte: dernier.texte || '' }, location.origin);
      } catch (_) { /* */ }
      return;
    }
    if (e.data.type === 'ouvrir-commande' && e.data.id) { etat.active = null; chargerCommande(e.data.id); }
    if (e.data.type === 'nouvelle-commande') { etat.commande = null; etat.lignes = []; etat.active = null; etat.dernier = null; afficher(); }
    if (e.data.type === 'ouvrir-fiche' && e.data.version_id) {
      var id = etat.versions[Number(e.data.version_id)];
      if (id) { etat.active = id; afficher(); }
    }
  });

  // commande passée dans l'adresse (?commande=…)
  try {
    var q = new URLSearchParams(location.search);
    var c = q.get('commande') || q.get('commande_id');
    if (c && /^[0-9]+$/.test(c)) chargerCommande(Number(c));
  } catch (_) { /* */ }

  document.body.classList.add('bf-ouverte');
  afficher();
  setInterval(function () { enregistrer(false); }, INTERVALLE);
  setInterval(chargerBrouillons, 60000);
  window.addEventListener('beforeunload', function () { enregistrer(true); });
  window.addEventListener('visibilitychange', function () { if (document.hidden) enregistrer(true); });
  window.BandeauFiches = { etat: etat, charger: chargerCommande, enregistrer: enregistrer };
})();
