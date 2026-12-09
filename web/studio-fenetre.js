/* 0.22.17 — Le Studio 3D s'ouvre dans une FENÊTRE (voile sombre, croix de fermeture)
   et la croix demande : Enregistrer / Ne pas enregistrer / Annuler.
   Chargé APRÈS erp-coquille.js. Ne modifie pas la coquille : se pose par-dessus. */
(function () {
  'use strict';
  var PAGE = 'studio';
  var titreCourant = 'Studio 3D';

  var css = document.createElement('style');
  css.textContent = [
    /* voile + fenêtre */
    '#cadres.fn-studio{background:rgba(16,26,38,.58);padding:40px 26px 26px;box-sizing:border-box}',
    '#cadres.fn-studio iframe[data-page="studio"]{position:relative;inset:auto;width:100%;height:100%;border-radius:12px;',
    'box-shadow:0 20px 70px rgba(0,0,0,.45);background:#fff;overflow:hidden}',
    '#cadres.fn-studio .charge[data-page="studio"]{position:relative;inset:auto}',
    /* barre de titre de la fenêtre */
    '#fn-titre{position:absolute;top:6px;left:26px;right:26px;height:28px;display:flex;align-items:center;gap:10px;',
    'color:#f1e8df;font:600 12.5px/1 system-ui,"Segoe UI",sans-serif;pointer-events:none}',
    '#fn-titre .fn-nom{opacity:.95;letter-spacing:.2px}',
    '#fn-titre .fn-sous{opacity:.6;font-weight:400}',
    '#fn-croix{pointer-events:auto;margin-left:auto;width:28px;height:26px;border:0;border-radius:6px;background:rgba(255,255,255,.14);',
    'color:#fff;font:400 16px/1 system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center}',
    '#fn-croix:hover{background:#e04a16}',
    /* dialogue de fermeture */
    '#fn-dlg{position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;background:rgba(10,18,28,.45)}',
    '#fn-dlg .fn-b{background:#fffdfa;color:#1d2a38;border-radius:14px;box-shadow:0 24px 80px rgba(0,0,0,.4);',
    'width:min(520px,92vw);padding:22px 24px;font:400 14px/1.45 system-ui,"Segoe UI",sans-serif}',
    '#fn-dlg h3{margin:0 0 8px;font:700 16px/1.3 system-ui,sans-serif}',
    '#fn-dlg p{margin:0 0 18px;color:#5b6672}',
    '#fn-dlg .fn-a{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}',
    '#fn-dlg button{border:0;border-radius:9px;padding:10px 16px;font:600 13.5px system-ui,sans-serif;cursor:pointer}',
    '#fn-dlg .ok{background:#29669d;color:#fff}',
    '#fn-dlg .ok:hover{background:#1f4f7d}',
    '#fn-dlg .non{background:#eef2f6;color:#1d2a38}',
    '#fn-dlg .ann{background:transparent;color:#5b6672}',
    '#fn-dlg .fn-msg{margin:10px 0 0;font-size:12.5px;color:#b06a1f;min-height:16px}'
  ].join('');
  document.head.appendChild(css);

  function cadre() {
    var z = document.getElementById('cadres');
    if (!z) return null;
    var f = z.querySelector('iframe[data-page="' + PAGE + '"]');
    if (!f || z.classList.contains('cache')) return null;
    return { zone: z, frame: f };
  }

  function barre(zone) {
    if (zone.querySelector('#fn-titre')) return zone.querySelector('#fn-titre');
    var t = document.createElement('div');
    t.id = 'fn-titre';
    t.innerHTML = '<span class="fn-nom">Studio 3D</span><span class="fn-sous"></span>';
    var x = document.createElement('button');
    x.id = 'fn-croix'; x.type = 'button'; x.title = 'Fermer le Studio'; x.textContent = '✕';
    x.addEventListener('click', fermer);
    t.appendChild(x);
    zone.appendChild(t);
    return t;
  }

  function maj() {
    var c = cadre();
    var zones = document.querySelectorAll('#cadres');
    zones.forEach(function (z) { if (!c || z !== c.zone) z.classList.remove('fn-studio'); });
    if (!c) return;
    c.zone.classList.add('fn-studio');
    barre(c.zone);
    // titre : on reprend le nom de la commande affiché par le bandeau des fiches, s'il est connu
    var sous = document.querySelector('#fn-titre .fn-sous');
    try {
      var b = c.frame.contentWindow.BandeauFiches && c.frame.contentWindow.BandeauFiches.etat;
      if (b && b.commande) {
        var n = (b.lignes || []).length;
        sous.textContent = 'commande #' + b.commande + ' · ' + n + ' fiche' + (n > 1 ? 's' : '');
      } else sous.textContent = '';
    } catch (_) { sous.textContent = ''; }
  }

  setInterval(maj, 700);
  window.addEventListener('hashchange', function () { setTimeout(maj, 200); });

  // ---------------------------------------------------------------- fermeture
  var attente = null;

  function fermer() {
    var c = cadre();
    if (!c) return;
    demander(c);
  }

  function demander(c) {
    if (document.getElementById('fn-dlg')) return;
    var d = document.createElement('div');
    d.id = 'fn-dlg';
    d.innerHTML = '<div class="fn-b" role="dialog" aria-modal="true" aria-labelledby="fn-q">' +
      '<h3 id="fn-q">Fermer le Studio 3D ?</h3>' +
      '<p>Votre travail est enregistré en brouillon sur le serveur au fur et à mesure. ' +
      'Vous le retrouverez intact en rouvrant la commande.</p>' +
      '<div class="fn-a">' +
      '<button type="button" class="ann" data-x="annuler">Annuler</button>' +
      '<button type="button" class="non" data-x="non">Ne pas enregistrer</button>' +
      '<button type="button" class="ok" data-x="oui">Enregistrer et fermer</button>' +
      '</div><p class="fn-msg"></p></div>';
    document.body.appendChild(d);
    var msg = d.querySelector('.fn-msg');

    d.addEventListener('click', function (e) {
      var b = e.target.closest('[data-x]');
      if (!b) { if (e.target === d) d.remove(); return; }
      var x = b.dataset.x;
      if (x === 'annuler') { d.remove(); return; }
      if (x === 'non') { d.remove(); sortir(c); return; }
      if (x === 'oui') {
        b.disabled = true; msg.textContent = 'Enregistrement en cours…';
        demanderEnregistrement(c, function (ok, texte) {
          d.remove();
          if (ok) sortir(c);
          else { alert('L’enregistrement a échoué : ' + (texte || 'serveur injoignable') + '\n\nLe Studio reste ouvert, rien n’est perdu. Vous pouvez réessayer.'); }
        });
      }
    });
  }

  /** Demande au Studio d'enregistrer tout de suite (réponse par message, 6 s maximum). */
  function demanderEnregistrement(c, suite) {
    var fini = false;
    function repondre(ok, texte) { if (fini) return; fini = true; clearTimeout(minuteur); suite(ok, texte); }
    var minuteur = setTimeout(function () { repondre(true, ''); }, 6000);   // pas de réponse : on ne bloque pas

    function ecoute(e) {
      if (e.origin !== location.origin || !e.data || !e.data.erp) return;
      if (e.data.type !== 'brouillon-etat') return;
      window.removeEventListener('message', ecoute);
      repondre(!!e.data.ok, e.data.texte || '');
    }
    window.addEventListener('message', ecoute);
    try {
      c.frame.contentWindow.postMessage({ erp: true, type: 'enregistrer-maintenant' }, location.origin);
    } catch (_) { repondre(true, ''); }
  }

  function sortir(c) {
    try {
      if (typeof window.cacherCadres === 'function') window.cacherCadres();
      else c.zone.classList.add('cache');
    } catch (_) { c.zone.classList.add('cache'); }
    c.zone.classList.remove('fn-studio');
    var t = c.zone.querySelector('#fn-titre'); if (t) t.remove();
    // on revient à la liste des commandes clients (le Studio s'ouvre depuis là)
    try { location.hash = '#infographie/commandes_clients'; } catch (_) { /* */ }
  }

  // Échap = même chose que la croix
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var d = document.getElementById('fn-dlg');
    if (d) { d.remove(); return; }
    if (cadre()) fermer();
  });

  maj();
})();
