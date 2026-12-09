/* 0.22.17-bis — Bouton « Suivant » toujours atteignable dans le Studio 3D.
   Constat utilisateur : dans le panneau de gauche, la barre de défilement est déjà en bas,
   mais le bouton « Suivant » reste caché sous le bord : il manque de la place en bas.
   Correctif sans toucher au bundle : on mesure le vrai bouton et on ajoute l'espace manquant
   au bas du panneau (dans le shadow root de #ps, là où vit l'interface du Studio). */
(function () {
  'use strict';

  var CSS = [
    '.panel{min-height:0 !important;overscroll-behavior:contain}',
    '.app{height:100%}',
    '.panel .next{scroll-margin-bottom:18px}',
    '.panel > .sec{padding-bottom:6px}'
  ].join('');

  var MARGE = 22;        // espace voulu sous le bouton (px)

  function racine() {
    var ps = document.getElementById('ps');
    return ps && ps.shadowRoot ? ps.shadowRoot : null;
  }

  function poserStyle(root) {
    if (root.querySelector('style[data-defilement]')) return;
    var st = document.createElement('style');
    st.setAttribute('data-defilement', '');
    st.textContent = CSS;
    root.appendChild(st);
  }

  function ajuster(panel) {
    var btns = panel.querySelectorAll('button.next, .next');
    if (!btns.length) return;
    var dernier = btns[btns.length - 1];

    var pr = panel.getBoundingClientRect();
    if (!pr.height) return;

    // 1. le panneau dépasse-t-il le bas de la fenêtre ? (contenu coupé, barre de défilement « en bas » à tort)
    var h = window.innerHeight;
    if (pr.bottom > h + 2) {
      var max = Math.max(180, Math.round(h - pr.top - 6));
      if (panel.dataset.dfnMax !== String(max)) {
        panel.dataset.dfnMax = String(max);
        panel.style.maxHeight = max + 'px';
      }
    }

    // 2. assez de place sous le dernier bouton pour qu'on puisse l'amener à l'écran ?
    var br = dernier.getBoundingClientRect();
    var basDansContenu = (br.bottom - pr.top) + panel.scrollTop;
    var manque = basDansContenu + MARGE - panel.scrollHeight;
    if (manque > 0.5) {
      var pb = parseFloat(getComputedStyle(panel).paddingBottom) || 0;
      panel.style.paddingBottom = Math.round(pb + manque) + 'px';
    }
  }

  function corriger() {
    var root = racine();
    if (!root) return;
    poserStyle(root);
    var panneaux = root.querySelectorAll('.panel');
    for (var i = 0; i < panneaux.length; i++) ajuster(panneaux[i]);
  }

  // après chaque rendu, au défilement et au redimensionnement
  setInterval(corriger, 700);
  addEventListener('resize', corriger);
  document.addEventListener('scroll', corriger, true);

  // l'interface du Studio est dessinée dans un shadow root : on y observe les changements
  var observe = setInterval(function () {
    var root = racine();
    if (!root || root.__dfnObs) return;
    root.__dfnObs = 1;
    try {
      new MutationObserver(function () { setTimeout(corriger, 60); }).observe(root, { childList: true, subtree: true });
    } catch (_) { /* */ }
    clearInterval(observe);
    corriger();
  }, 500);
})();
