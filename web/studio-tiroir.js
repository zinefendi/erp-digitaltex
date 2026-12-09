/* 0.22.17 — TIROIR « Créer ce modèle 3D » par-dessus le Studio + promotion des brouillons.
   Chargé APRÈS studio-fenetre.js. Le cadre Paramètres produit 3D (déjà géré par la coquille)
   est présenté en tiroir à droite, le Studio restant visible derrière. */
(function () {
  'use strict';

  var css = document.createElement('style');
  css.textContent = [
    /* le tiroir : le catalogue glisse par-dessus le Studio, sans le fermer */
    '#cadres.fn-tiroir{background:rgba(10,18,28,.35);padding:0;box-sizing:border-box}',
    '#cadres.fn-tiroir iframe[data-page="studio"]{position:relative;inset:auto;width:100%;height:100%;border-radius:12px 0 0 12px;opacity:.35;filter:saturate(.6)}',
    /* une IFRAME est un element remplace : height:auto ne remplit PAS entre top et bottom,
       elle retombait sur sa hauteur intrinseque (150 px). On fixe donc la geometrie en pixels. */
    '#cadres.fn-tiroir iframe[data-page="catalogue"]{position:fixed;left:auto;border-radius:12px;',
    'box-shadow:-16px 0 60px rgba(0,0,0,.45);background:#fff;z-index:3}',
    '#fn-tiroir-titre{position:absolute;top:6px;right:26px;z-index:4;display:flex;align-items:center;gap:10px;color:#f1e8df;',
    'font:600 12.5px/1 system-ui,"Segoe UI",sans-serif}',
    '#fn-tiroir-x{width:28px;height:26px;border:0;border-radius:6px;background:rgba(255,255,255,.14);color:#fff;',
    'font:400 16px/1 system-ui,sans-serif;cursor:pointer}',
    '#fn-tiroir-x:hover{background:#e04a16}'
  ].join('');
  document.head.appendChild(css);

  function cadre(page) {
    var z = document.getElementById('cadres');
    if (!z || z.classList.contains('cache')) return null;
    var f = z.querySelector('iframe[data-page="' + page + '"]');
    return f ? { zone: z, frame: f } : null;
  }

  var tiroirOuvert = false;

  function poserTitre(zone) {
    if (zone.querySelector('#fn-tiroir-titre')) return;
    var t = document.createElement('div');
    t.id = 'fn-tiroir-titre';
    t.innerHTML = '<span>Paramètres produit 3D — le Studio reste ouvert derrière</span>';
    var x = document.createElement('button');
    x.id = 'fn-tiroir-x'; x.type = 'button'; x.title = 'Fermer et revenir au Studio'; x.textContent = '✕';
    x.addEventListener('click', fermer);
    t.appendChild(x);
    zone.appendChild(t);
  }

  /* Geometrie en pixels : le tiroir occupe toute la hauteur utile, jamais la hauteur par defaut d'une iframe. */
  function ajusterHauteur() {
    var c = cadre('catalogue');
    if (!c || !tiroirOuvert) return;
    var r = c.zone.getBoundingClientRect();
    var f = c.frame;
    var haut = r.height > 300 ? r.top : 0;
    var bas = r.height > 300 ? r.height : window.innerHeight;
    var w = Math.max(360, Math.round(window.innerWidth - 24));
    f.style.position = 'fixed';
    f.style.top = '44px';
    f.style.bottom = 'auto';
    f.style.left = 'auto';
    f.style.right = '12px';
    f.style.width = w + 'px';
    f.style.height = Math.max(360, Math.round(window.innerHeight - 56)) + 'px';
    f.style.zIndex = 3;
  }
  function relacher() {
    var c = cadre('catalogue');
    if (!c) return;
    ['position', 'top', 'bottom', 'left', 'right', 'width', 'height', 'zIndex'].forEach(function (k) { c.frame.style[k] = ''; });
  }

  function ouvrir() {
    var c = cadre('catalogue');
    if (!c) return;
    tiroirOuvert = true;
    c.zone.classList.add('fn-tiroir');
    poserTitre(c.zone);
    ajusterHauteur();
    setTimeout(ajusterHauteur, 120);
    setTimeout(ajusterHauteur, 500);
  }

  function fermer() {
    var z = document.getElementById('cadres');
    if (!z) return;
    relacher();
    z.classList.remove('fn-tiroir');
    var t = z.querySelector('#fn-tiroir-titre'); if (t) t.remove();
    tiroirOuvert = false;
    // retour au Studio : il relit les modèles (message déjà compris par le Studio)
    try { if (typeof window.montrerCadre === 'function') window.montrerCadre('studio'); } catch (_) { /* */ }
    var s = cadre('studio');
    setTimeout(function () {
      try {
        if (s) s.frame.contentWindow.postMessage({ erp: true, type: 'modele-3d-maj' }, location.origin);
      } catch (_) { /* */ }
    }, 500);
    try { location.hash = '#infographie/studio'; } catch (_) { /* */ }
  }
  window.TiroirModele = { ouvrir: ouvrir, fermer: fermer };

  // le cadre Paramètres apparaît alors que le Studio est ouvert → on l'affiche en tiroir
  setInterval(function () {
    var cat = cadre('catalogue');
    var st = cadre('studio');
    // le cadre Paramètres produit 3D vient d'être affiché alors que le Studio existe encore :
    // on le présente en tiroir (studio visible derrière, mis en retrait par le CSS)
    if (cat && st && !cat.frame.classList.contains('cache') && !cat.zone.classList.contains('fn-tiroir')) ouvrir();
    if (!cat && tiroirOuvert) tiroirOuvert = false;
    if (tiroirOuvert) ajusterHauteur();
  }, 400);

  window.addEventListener('resize', function () { if (tiroirOuvert) ajusterHauteur(); });

  // Échap ferme le tiroir avant tout le reste
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !tiroirOuvert) return;
    e.stopPropagation();
    fermer();
  }, true);
})();
