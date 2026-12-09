// Pilotage des onglets depuis le menu de l'ERP (le parent envoie {erp:true,type:'onglet',onglet:'orders'}).
(function () {
  'use strict';
  const PRIX = new URLSearchParams(location.search).get('prix') !== '0';
  // Société & factures : gérée dans Paramètres ERP › Société (une seule source de vérité)
  const soc = document.querySelector('.tabs [data-tab="company"]');
  if (soc) soc.style.display = 'none';
  if (!PRIX) { const t = document.querySelector('.tabs [data-tab="prices"]'); if (t) t.style.display = 'none'; }
  const aller = (o) => { const b = document.querySelector('.tabs [data-tab="' + o + '"]'); if (b && b.style.display !== 'none') b.click(); };
  // sélection d'un modèle demandée par l'ERP : on attend que la liste soit affichée (chargement du catalogue)
  const choisir = (id, n = 0) => {
    aller('products');
    const b = document.querySelector('.it[data-sel="' + CSS.escape(id) + '"]');
    if (b) { if (!b.classList.contains('on')) b.click(); setTimeout(() => document.querySelector('.it.on')?.scrollIntoView({ block: 'center' }), 80); return; }
    if (n < 60) setTimeout(() => choisir(id, n + 1), 150);
  };
  const ch0 = new URLSearchParams(location.search).get('produit'); if (ch0) setTimeout(() => choisir(ch0), 50);
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || !e.data.erp) return;
    if (e.data.type === 'onglet') aller(e.data.onglet);
    if (e.data.type === 'choisir-produit' && e.data.id) choisir(e.data.id);
  });
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
    try { window.parent.postMessage({ erp: true, type: 'onglet-actif', page: location.pathname.split('/').pop(), onglet: b.dataset.tab }, location.origin); } catch (_) { /* */ }
  }));

  // 0.21.0 « Paramètres produit 3D » : les modèles 3D s'ajoutent, se renomment, se dupliquent et se suppriment ici
  // (contrôle serveur des utilisations) ; « Fichier » (import / retour d'usine) reste retiré pour ne pas casser les liaisons.
  if (/parametres\.html$/.test(location.pathname)) {
    const tf = document.querySelector('.tabs [data-tab="file"]'); if (tf) tf.style.display = 'none';
    const tp = document.querySelector('.tabs [data-tab="products"]'); if (tp) tp.textContent = 'Modèles 3D';
    document.title = 'ERP DIGITAL-TEX — Paramètres produit 3D';
  }
  const o = new URLSearchParams(location.search).get('onglet');
  if (o) setTimeout(() => aller(o), 50);
  try { window.parent.postMessage({ erp: true, type: 'page-prete', page: location.pathname.split('/').pop() }, location.origin); } catch (_) { /* */ }
})();
