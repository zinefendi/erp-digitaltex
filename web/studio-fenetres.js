/* 0.22.23 — GESTIONNAIRE DE FENÊTRES (style Windows) pour le Studio 3D.
   Remplace studio-fenetre.js (fenêtre fixe) et studio-tiroir.js (tiroir) : chaque cadre
   (Studio 3D, Paramètres produit 3D) devient une vraie fenêtre — on la déplace, on la
   redimensionne, on la réduit dans la barre des tâches, on l'agrandit, on la ferme.
   Chargé APRÈS erp-coquille.js. Ne modifie pas la coquille : se pose par-dessus. */
(function () {
  'use strict';

  var MEM = 'studio.fenetres.v2';
  var MINI = [];                    // fenêtres réduites : [{ page, titre }]
  var Z = 40;                       // ordre d'empilement courant
  var ETAT = {};                    // { page: {x,y,w,h,min,max,z} }
  var DIALOGUE_OUVERT = false;

  try { ETAT = JSON.parse(localStorage.getItem(MEM) || '{}') || {}; } catch (_) { ETAT = {}; }
  function memo() { try { localStorage.setItem(MEM, JSON.stringify(ETAT)); } catch (_) { /* plein */ } }

  var NOM = {
    studio: { titre: 'Studio 3D', sous: 'infographie' },
    catalogue: { titre: 'Paramètres produit 3D', sous: 'modèles, zones, couleurs' },
    gestion: { titre: 'Gestion', sous: 'commercial' },
    produits: { titre: 'Produits finis', sous: 'références' }
  };
  var CADRES_PAGES = Object.keys(NOM);

  /* ---------------------------------------------------------------- styles */
  var css = document.createElement('style');
  css.textContent = [
    /* la zone des cadres ne sert plus que de plan de travail */
    '#cadres{position:fixed;inset:0;z-index:38;background:transparent;padding:0}',
    '#cadres.cache{display:none}',
    '#cadres.gf-actif{background:linear-gradient(160deg,rgba(14,23,34,.72),rgba(18,30,44,.86))}',
    '#cadres iframe{border:0;display:block}',

    /* une fenêtre */
    '.gf{position:fixed;display:flex;flex-direction:column;background:#fff;border-radius:10px;',
    'box-shadow:0 18px 60px rgba(6,14,24,.45),0 0 0 1px rgba(255,255,255,.06);overflow:hidden;',
    'min-width:420px;min-height:280px;max-width:100vw;max-height:100vh}',
    '.gf.anim{transition:left .16s ease,top .16s ease,width .16s ease,height .16s ease}',
    '.gf.focus{box-shadow:0 24px 80px rgba(6,14,24,.6),0 0 0 1px rgba(255,255,255,.14)}',

    /* barre de titre */
    '.gf-bar{flex:0 0 auto;height:34px;display:flex;align-items:center;gap:8px;padding:0 6px 0 12px;',
    'background:linear-gradient(#2b4e6d,#1f3b54);color:#eaf2f9;cursor:grab;user-select:none;',
    'font:600 12.5px/1 system-ui,"Segoe UI",sans-serif}',
    '.gf-bar:active{cursor:grabbing}',
    '.gf.nofocus .gf-bar{background:linear-gradient(#41586d,#31465a);color:#d7e2ec}',
    '.gf-bar .gf-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46%}',
    '.gf-bar .gf-s{font-weight:400;opacity:.62;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.gf-bar .gf-sp{flex:1}',
    '.gf-bar button{width:34px;height:26px;border:0;border-radius:5px;background:transparent;color:#eaf2f9;',
    'font:400 14px/1 system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center}',
    '.gf-bar button:hover{background:rgba(255,255,255,.16)}',
    '.gf-bar button.gf-fermer:hover{background:#d0463a}',

    /* contenu + poignées */
    '.gf-corps{position:relative;flex:1;min-height:0;background:#fff}',
    '.gf-corps iframe{position:absolute;inset:0;width:100%;height:100%}',
    '.gf-p{position:absolute;z-index:2}',
    '.gf-p.e{right:-3px;top:8px;bottom:8px;width:8px;cursor:ew-resize}',
    '.gf-p.s{bottom:-3px;left:8px;right:8px;height:8px;cursor:ns-resize}',
    '.gf-p.w{left:-3px;top:8px;bottom:8px;width:8px;cursor:ew-resize}',
    '.gf-p.n{top:-3px;left:8px;right:8px;height:8px;cursor:ns-resize}',
    '.gf-p.se{right:-3px;bottom:-3px;width:16px;height:16px;cursor:nwse-resize}',
    '.gf-p.sw{left:-3px;bottom:-3px;width:16px;height:16px;cursor:nesw-resize}',
    '.gf-p.ne{right:-3px;top:-3px;width:16px;height:16px;cursor:nesw-resize}',
    '.gf-p.nw{left:-3px;top:-3px;width:16px;height:16px;cursor:nwse-resize}',

    /* barre des tâches */
    '#gf-taches{position:fixed;left:50%;transform:translateX(-50%);bottom:10px;z-index:60;display:none;',
    'gap:6px;padding:6px;background:rgba(12,22,32,.9);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.4);',
    'font:600 12px/1 system-ui,sans-serif;max-width:92vw;flex-wrap:wrap;justify-content:center}',
    '#gf-taches.on{display:flex}',
    '#gf-taches button{border:0;border-radius:7px;padding:9px 13px;background:#243c50;color:#dceaf6;',
    'font:600 12px system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;gap:7px}',
    '#gf-taches button:hover{background:#2f5168}',
    '#gf-taches button .gf-dot{width:7px;height:7px;border-radius:50%;background:#7fd1a3}',

    /* dialogue de fermeture (repris de 0.22.17) */
    '#gf-dlg{position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;background:rgba(10,18,28,.45)}',
    '#gf-dlg .gf-b{background:#fffdfa;color:#1d2a38;border-radius:14px;box-shadow:0 24px 80px rgba(0,0,0,.4);',
    'width:min(520px,92vw);padding:22px 24px;font:400 14px/1.45 system-ui,"Segoe UI",sans-serif}',
    '#gf-dlg h3{margin:0 0 8px;font:700 16px/1.3 system-ui,sans-serif}',
    '#gf-dlg p{margin:0 0 18px;color:#5b6672}',
    '#gf-dlg .gf-a{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}',
    '#gf-dlg button{border:0;border-radius:9px;padding:10px 16px;font:600 13.5px system-ui,sans-serif;cursor:pointer}',
    '#gf-dlg .ok{background:#29669d;color:#fff}',
    '#gf-dlg .ok:hover{background:#1f4f7d}',
    '#gf-dlg .non{background:#eef2f6;color:#1d2a38}',
    '#gf-dlg .ann{background:transparent;color:#5b6672}',
    '#gf-dlg .gf-msg{margin:10px 0 0;font-size:12.5px;color:#b06a1f;min-height:16px}'
  ].join('');
  document.head.appendChild(css);

  function barreTaches() {
    var b = document.getElementById('gf-taches');
    if (!b) { b = document.createElement('div'); b.id = 'gf-taches'; document.body.appendChild(b); }
    return b;
  }

  function dessinerTaches() {
    var b = barreTaches();
    if (!MINI.length) { b.classList.remove('on'); b.innerHTML = ''; return; }
    b.classList.add('on');
    b.innerHTML = MINI.map(function (m) {
      return '<button type="button" data-rest="' + m.page + '"><span class="gf-dot"></span>' + m.titre + '</button>';
    }).join('');
  }

  /* ---------------------------------------------------------------- fenêtres */
  function cadre(page) {
    var z = document.getElementById('cadres');
    if (!z) return null;
    return z.querySelector('iframe[data-page="' + page + '"]');
  }

  function zone() { return document.getElementById('cadres'); }

  function bornes(el) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var w = Math.max(420, Math.min(vw - 16, el.w));
    var h = Math.max(280, Math.min(vh - 16, el.h));
    var x = Math.max(-w + 120, Math.min(vw - 120, el.x));
    var y = Math.max(38, Math.min(vh - 60, el.y));
    return { x: x, y: y, w: w, h: h };
  }

  /* zone reellement visible : tout l'ecran sous l'en-tete de l'ERP.
     A l'ouverture la fenetre occupe TOUTE cette zone : plus aucun gris apparent. */
  function planTravail() {
    var vw = window.innerWidth, vh = window.innerHeight;
    var haut = 0;
    var h = document.querySelector('header.top') || document.querySelector('header');
    if (h) {
      var r = h.getBoundingClientRect();
      /* La piste de la grille est passee en `auto` : l'en-tete peut faire 56 px
         comme 130 px (boutons passes a la ligne, zoom navigateur, mobile).
         On lit donc sa hauteur REELLE a chaque appel, jamais une constante. */
      if (r.height > 0 && r.top > -2) haut = Math.round(Math.min(r.bottom, vh));
    }
    haut = Math.max(0, Math.min(haut, vh - 120));
    return { x: 0, y: haut, w: vw, h: vh - haut };
  }

  function defaut(page) {
    var p = planTravail();
    return { x: p.x, y: p.y, w: p.w, h: p.h, plein: true, min: false, max: false };
  }

  function etatDe(page) {
    if (!ETAT[page]) ETAT[page] = Object.assign(defaut(page), { min: false, max: false, z: 0 });
    return ETAT[page];
  }

  function appliquer(page) {
    var w = document.querySelector('.gf[data-win="' + page + '"]');
    if (!w) return;
    var e = etatDe(page);
    if (e.min) { w.style.display = 'none'; return; }
    w.style.display = 'flex';
    if (e.max) {
      w.style.left = '0px'; w.style.top = '0px';
      w.style.width = window.innerWidth + 'px'; w.style.height = window.innerHeight + 'px';
      w.style.borderRadius = '0';
      return;
    }
    if (e.plein) {
      var p = planTravail();
      w.style.borderRadius = '0';
      w.style.left = p.x + 'px'; w.style.top = p.y + 'px';
      w.style.width = p.w + 'px'; w.style.height = p.h + 'px';
      return;
    }
    var b = bornes(e);
    w.style.borderRadius = '10px';
    w.style.left = b.x + 'px'; w.style.top = b.y + 'px';
    w.style.width = b.w + 'px'; w.style.height = b.h + 'px';
  }

  function devant(page) {
    Z += 1;
    etatDe(page).z = Z;
    var w = document.querySelector('.gf[data-win="' + page + '"]');
    if (w) w.style.zIndex = String(40 + Z);
    document.querySelectorAll('.gf').forEach(function (x) {
      x.classList.toggle('focus', x.dataset.win === page);
      x.classList.toggle('nofocus', x.dataset.win !== page);
    });
    memo();
  }

  function construire(page, frame) {
    var z = zone();
    var w = document.createElement('div');
    w.className = 'gf anim';
    w.dataset.win = page;
    var n = NOM[page] || { titre: page, sous: '' };
    w.innerHTML =
      '<div class="gf-bar">' +
        '<span class="gf-t">' + n.titre + '</span>' +
        '<span class="gf-s"></span><span class="gf-sp"></span>' +
        '<button type="button" class="gf-min" title="Réduire">─</button>' +
        '<button type="button" class="gf-max" title="Agrandir">□</button>' +
        '<button type="button" class="gf-fermer" title="Fermer">✕</button>' +
      '</div>' +
      '<div class="gf-corps"></div>' +
      '<i class="gf-p n"></i><i class="gf-p s"></i><i class="gf-p e"></i><i class="gf-p w"></i>' +
      '<i class="gf-p ne"></i><i class="gf-p nw"></i><i class="gf-p se"></i><i class="gf-p sw"></i>';
    z.appendChild(w);
    w.querySelector('.gf-corps').appendChild(frame);   // l'iframe d'origine est déplacée dans la fenêtre
    frame.style.position = 'absolute';
    frame.style.inset = '0';
    frame.style.width = '100%';
    frame.style.height = '100%';

    /* --- déplacement --- */
    var bar = w.querySelector('.gf-bar');
    var glisse = null;
    bar.addEventListener('pointerdown', function (ev) {
      if (ev.target.closest('button')) return;
      var e = etatDe(page);
      if (e.max) return;
      if (e.plein) { var pb = planTravail(); e.x = pb.x; e.y = pb.y; e.w = pb.w; e.h = pb.h; e.plein = false; }
      glisse = { dx: ev.clientX - e.x, dy: ev.clientY - e.y };
      bar.setPointerCapture(ev.pointerId);
      w.classList.remove('anim');
      devant(page);
    });
    bar.addEventListener('pointermove', function (ev) {
      if (!glisse) return;
      var e = etatDe(page);
      e.x = ev.clientX - glisse.dx;
      e.y = Math.max(34, ev.clientY - glisse.dy);
      appliquer(page);
    });
    bar.addEventListener('pointerup', function () { glisse = null; w.classList.add('anim'); memo(); });
    bar.addEventListener('pointercancel', function () { glisse = null; w.classList.add('anim'); });
    bar.addEventListener('dblclick', function (ev) {
      if (ev.target.closest('button')) return;
      agrandir(page);
    });

    /* --- redimensionnement --- */
    w.querySelectorAll('.gf-p').forEach(function (p) {
      p.addEventListener('pointerdown', function (ev) {
        ev.stopPropagation();
        var e = etatDe(page);
        if (e.max) return;
        if (e.plein) { var pb2 = planTravail(); e.x = pb2.x; e.y = pb2.y; e.w = pb2.w; e.h = pb2.h; e.plein = false; }
        var dir = p.classList[p.classList.length - 1];
        var d = { x: ev.clientX, y: ev.clientY, ox: e.x, oy: e.y, ow: e.w, oh: e.h };
        p.setPointerCapture(ev.pointerId);
        w.classList.remove('anim');
        function mv(m) {
          var dx = m.clientX - d.x, dy = m.clientY - d.y;
          if (dir.indexOf('e') >= 0) e.w = Math.max(420, d.ow + dx);
          if (dir.indexOf('s') >= 0) e.h = Math.max(280, d.oh + dy);
          if (dir.indexOf('w') >= 0) { var nw = Math.max(420, d.ow - dx); e.x = d.ox + (d.ow - nw); e.w = nw; }
          if (dir.indexOf('n') >= 0) { var nh = Math.max(280, d.oh - dy); e.y = Math.max(34, d.oy + (d.oh - nh)); e.h = nh; }
          appliquer(page);
        }
        function fin() {
          p.removeEventListener('pointermove', mv);
          p.removeEventListener('pointerup', fin);
          p.removeEventListener('pointercancel', fin);
          w.classList.add('anim'); memo();
        }
        p.addEventListener('pointermove', mv);
        p.addEventListener('pointerup', fin);
        p.addEventListener('pointercancel', fin);
      });
    });

    /* --- boutons --- */
    w.querySelector('.gf-min').addEventListener('click', function () { reduire(page); });
    w.querySelector('.gf-max').addEventListener('click', function () { agrandir(page); });
    w.querySelector('.gf-fermer').addEventListener('click', function () { fermer(page); });
    w.addEventListener('pointerdown', function () { devant(page); }, true);

    appliquer(page);
    devant(page);
  }

  function reduire(page) {
    var e = etatDe(page); e.min = true; appliquer(page); memo();
    var n = NOM[page] || { titre: page };
    if (!MINI.some(function (m) { return m.page === page; })) MINI.push({ page: page, titre: n.titre });
    dessinerTaches();
  }

  function restaurer(page) {
    var e = etatDe(page); e.min = false; appliquer(page);
    MINI = MINI.filter(function (m) { return m.page !== page; });
    dessinerTaches(); devant(page);
  }

  function agrandir(page) {
    var e = etatDe(page);
    e.min = false;
    e.max = !e.max;
    if (!e.max) { e.plein = true; }
    appliquer(page); memo();
    MINI = MINI.filter(function (m) { return m.page !== page; });
    dessinerTaches(); devant(page);
  }

  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('#gf-taches [data-rest]');
    if (b) restaurer(b.dataset.rest);
  });

  /* ---------------------------------------------------------------- fermeture */
  function fermer(page) {
    if (page === 'studio') return fermerStudio();
    if (page === 'catalogue') return fermerCatalogue();
    retirer(page);
  }

  function retirer(page) {
    var w = document.querySelector('.gf[data-win="' + page + '"]');
    var f = cadre(page);
    try { if (typeof window.oublierCadre === 'function') window.oublierCadre(page); } catch (_) { /* */ }
    if (w) w.remove();
    if (f) f.remove();
    MINI = MINI.filter(function (m) { return m.page !== page; });
    dessinerTaches();
    var z = zone();
    if (!document.querySelector('.gf')) {
      z.classList.remove('gf-actif');
      if (typeof window.cacherCadres === 'function') window.cacherCadres();
      /* 0.22.30 : l'ecran ferme ne doit jamais laisser la zone vide.
         Studio / Catalogue -> liste des commandes clients (ecran natif).
         Gestion / Produits finis (module commercial) -> ecran natif du meme module. */
      var h0 = '', h1 = '';
      try { h0 = String(location.hash || '');
        if (h0.indexOf('infographie/studio') >= 0 || h0.indexOf('infographie/catalogue') >= 0) h1 = '#infographie/commandes_clients';
        else if (h0.indexOf('commercial/') >= 0 && page === 'gestion') h1 = '#commercial/devis';
        else if (h0.indexOf('commercial/') >= 0 && page === 'produits') h1 = '#commercial/articles';
        else if (page === 'gestion' || page === 'produits') h1 = '#accueil';
      } catch (_) { /* */ }
      try { if (h1) location.hash = h1; else if (typeof window.redessiner === 'function') window.redessiner(); } catch (_) { /* */ }
    }
  }

  function demanderEnregistrement(frame, suite) {
    var fini = false;
    function repondre(ok, texte) { if (fini) return; fini = true; clearTimeout(minuteur); suite(ok, texte); }
    var minuteur = setTimeout(function () { repondre(true, ''); }, 6000);
    function ecoute(e) {
      if (e.origin !== location.origin || !e.data || !e.data.erp) return;
      if (e.data.type !== 'brouillon-etat') return;
      window.removeEventListener('message', ecoute);
      repondre(!!e.data.ok, e.data.texte || '');
    }
    window.addEventListener('message', ecoute);
    try { frame.contentWindow.postMessage({ erp: true, type: 'enregistrer-maintenant' }, location.origin); }
    catch (_) { repondre(true, ''); }
  }

  function fermerStudio() {
    var f = cadre('studio');
    if (!f || DIALOGUE_OUVERT) return;
    DIALOGUE_OUVERT = true;
    var d = document.createElement('div');
    d.id = 'gf-dlg';
    d.innerHTML = '<div class="gf-b" role="dialog" aria-modal="true">' +
      '<h3>Fermer le Studio 3D ?</h3>' +
      '<p>Votre travail est enregistré en brouillon sur le serveur au fur et à mesure. ' +
      'Vous le retrouverez intact en rouvrant la commande.</p>' +
      '<div class="gf-a">' +
      '<button type="button" class="ann" data-x="annuler">Annuler</button>' +
      '<button type="button" class="non" data-x="non">Ne pas enregistrer</button>' +
      '<button type="button" class="ok" data-x="oui">Enregistrer et fermer</button>' +
      '</div><p class="gf-msg"></p></div>';
    document.body.appendChild(d);
    var msg = d.querySelector('.gf-msg');
    d.addEventListener('click', function (e) {
      var b = e.target.closest('[data-x]');
      if (!b) { if (e.target === d) { d.remove(); DIALOGUE_OUVERT = false; } return; }
      var x = b.dataset.x;
      if (x === 'annuler') { d.remove(); DIALOGUE_OUVERT = false; return; }
      if (x === 'non') { d.remove(); DIALOGUE_OUVERT = false; retirer('studio'); return; }
      b.disabled = true; msg.textContent = 'Enregistrement en cours…';
      demanderEnregistrement(f, function (ok, texte) {
        d.remove(); DIALOGUE_OUVERT = false;
        if (ok) retirer('studio');
        else alert('L’enregistrement a échoué : ' + (texte || 'serveur injoignable') + '\n\nLe Studio reste ouvert, rien n’est perdu.');
      });
    });
  }

  function fermerCatalogue() {
    retirer('catalogue');
    var st = cadre('studio');
    try { if (st && typeof window.montrerCadre === 'function') window.montrerCadre('studio'); } catch (_) { /* */ }
    setTimeout(function () {
      try { if (st) st.contentWindow.postMessage({ erp: true, type: 'modele-3d-maj' }, location.origin); } catch (_) { /* */ }
    }, 400);
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var d = document.getElementById('gf-dlg');
    if (d) { d.remove(); DIALOGUE_OUVERT = false; return; }
  }, true);

  /* ---------------------------------------------------------------- cycle de vie */
  function synchroniser() {
    var z = zone();
    if (!z) return;
    CADRES_PAGES.forEach(function (page) {
      var f = cadre(page);
      /* 0.22.30 : cadre memorise par la coquille mais absent de la page -> on demande
         a la coquille de le recreer (le prochain passage le mettra en fenetre). */
      if (!f && typeof window.montrerCadre === 'function' && String(location.hash || '').indexOf('/' + page) >= 0) {
        try { window.montrerCadre(page); } catch (_) { /* */ }
        return;
      }
      var w = document.querySelector('.gf[data-win="' + page + '"]');
      if (f && !f.classList.contains('cache')) {
        z.classList.add('gf-actif');
        if (!w || !w.contains(f)) construire(page, f);
        var e = etatDe(page);
        /* 0.22.29 : revenir sur l'ecran par le menu doit rouvrir une fenetre reduite,
           sinon la zone parait vide (aucun cadre visible). */
        var cible = String(location.hash || '').indexOf('/' + page) >= 0;
        if (cible && e.min) { e.min = false; MINI = MINI.filter(function (m) { return m.page !== page; }); dessinerTaches(); }
        var mini = MINI.some(function (m) { return m.page === page; });
        if (mini !== !!e.min) { if (mini) e.min = true; appliquer(page); }
        appliquer(page);
      } else if (w && (!f || f.classList.contains('cache'))) {
        // le cadre a été caché par la coquille : on retire seulement la fenêtre, l'iframe reste à la coquille
        var corps = w.querySelector('.gf-corps');
        if (f && corps && corps.contains(f)) z.appendChild(f);
        w.remove();
        MINI = MINI.filter(function (m) { return m.page !== page; });
        dessinerTaches();
      }
    });
    if (!document.querySelector('.gf')) z.classList.remove('gf-actif');
  }

  /* sous-titre du Studio : numéro de commande, s'il est connu du bandeau des fiches */
  setInterval(function () {
    var w = document.querySelector('.gf[data-win="studio"]');
    var f = cadre('studio');
    if (!w || !f) return;
    var s = w.querySelector('.gf-s');
    try {
      var b = f.contentWindow.BandeauFiches && f.contentWindow.BandeauFiches.etat;
      if (b && b.commande) {
        var n = (b.lignes || []).length;
        s.textContent = 'commande #' + b.commande + ' · ' + n + ' fiche' + (n > 1 ? 's' : '');
      } else s.textContent = '';
    } catch (_) { s.textContent = ''; }
  }, 900);

  /* Redimensionnement du navigateur : les fenetres en plein cadre ET agrandies doivent
     se recalculer, sinon elles gardent leurs anciens pixels et le gris reapparait. */
  function replacer() {
    Object.keys(ETAT).forEach(function (p) {
      if (ETAT[p] && (ETAT[p].max || ETAT[p].plein)) appliquer(p);
    });
  }
  window.addEventListener('resize', replacer);
  window.addEventListener('orientationchange', function () { setTimeout(replacer, 220); });

  /* L'en-tete ERP peut changer de hauteur SANS redimensionnement de la fenetre
     (retour a la ligne des boutons, zoom, police chargee tardivement) : on l'observe. */
  var ENTETE = null, OBS = null;
  function surveillerEntete() {
    var h = document.querySelector('header.top') || document.querySelector('header');
    if (!h || h === ENTETE) return;
    ENTETE = h;
    if (OBS) OBS.disconnect();
    if (typeof ResizeObserver === 'function') {
      OBS = new ResizeObserver(function () { replacer(); });
      OBS.observe(h);
    }
  }
  surveillerEntete();
  setInterval(surveillerEntete, 1500);

  setInterval(synchroniser, 450);
  window.addEventListener('hashchange', function () { setTimeout(synchroniser, 220); });

  window.Fenetres = { reduire: reduire, agrandir: agrandir, fermer: fermer, restaurer: restaurer };
  synchroniser();
})();
