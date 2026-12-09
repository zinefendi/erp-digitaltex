/* 0.22.17 — bouton « Créer ce modèle 3D » dans le bandeau des fiches.
   Il envoie au Studio le message que son propre bouton « Ajouter un modèle 3D » envoie
   (relier-reference) : l'assistant de création existant s'ouvre, dans un tiroir par-dessus le Studio.
   Chargé APRÈS fiches-bandeau.js. */
(function () {
  'use strict';
  if (!window.BandeauFiches) return;

  var bar = document.getElementById('bf-bar');
  if (!bar) return;

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'bf-creer-modele';
  btn.textContent = '+ Créer ce modèle 3D';
  btn.title = 'Le produit n’existe pas encore ? Créez-le sans quitter la commande.';
  btn.style.cssText = 'flex:0 0 auto;margin-left:10px;padding:7px 12px;border-radius:9px;border:1px dashed rgba(255,255,255,.45);' +
    'background:transparent;color:#fff;font:600 12.5px system-ui,sans-serif;cursor:pointer;white-space:nowrap';
  btn.addEventListener('mouseenter', function () { btn.style.background = 'rgba(255,255,255,.12)'; });
  btn.addEventListener('mouseleave', function () { btn.style.background = 'transparent'; });

  btn.addEventListener('click', function () {
    var e = window.BandeauFiches.etat || {};
    var id = e.active;
    var l = (e.lignes || []).filter(function (x) { return Number(x.id) === Number(id); })[0];
    if (!l) {
      alert('Choisissez d’abord la fiche à compléter (une puce du bandeau).');
      return;
    }
    // même message que le bouton du Studio : l'assistant de création s'ouvre côté ERP
    try {
      window.parent.postMessage({ erp: true, type: 'relier-reference', produit_id: Number(l.produit_id), reference: String(l.reference || '') }, location.origin);
    } catch (_) { /* */ }
  });

  // après le compteur « Enregistré », avant l'indicateur
  var indicateur = bar.querySelector('.bf-et');
  if (indicateur) bar.insertBefore(btn, indicateur); else bar.appendChild(btn);
})();
