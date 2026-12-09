'use strict';
/* ERP DIGITAL-TEX — 27/10/2026 : archivage des commandes dans la fenêtre Gestion.
   La commande validée ne se supprime jamais (règle serveur) : elle s'archive, en conservant ses données,
   son historique et ses liens avec les fiches techniques, les OF, les BL et les factures.
   Ce fichier s'ajoute à la fenêtre Gestion sans toucher à son code : il pose un bouton « Archiver » /
   « Désarchiver » à côté de « Annuler la commande », et (0.17.0, décision 12.6) « Lancer la production ». */
(function () {
  if (window.__erpArchiveCommandes) return;
  window.__erpArchiveCommandes = true;

  const api = async (method, url, corps) => {
    const r = await fetch('/api' + url, { method, credentials: 'same-origin', headers: corps ? { 'content-type': 'application/json' } : {}, body: corps ? JSON.stringify(corps) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || 'Erreur du serveur (' + r.status + ')');
    return d;
  };
  const toaste = (texte, erreur) => {
    let t = document.getElementById('toast-archive');
    if (!t) { t = document.createElement('div'); t.id = 'toast-archive'; t.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:9999;padding:10px 16px;border-radius:10px;font:14px system-ui;box-shadow:0 6px 24px rgba(0,0,0,.18);max-width:70vw'; document.body.appendChild(t); }
    t.style.background = erreur ? '#8c2f2f' : '#1d4d3a'; t.style.color = '#fff'; t.textContent = texte;
    clearTimeout(t.__t); t.__t = setTimeout(() => t.remove(), 4500);
  };

  let ordres = null, chargement = null;
  async function lireOrdres() {
    if (ordres) return ordres;
    if (!chargement) chargement = api('GET', '/commercial/gestion').then((g) => { ordres = g.orders || []; return ordres; }).finally(() => { chargement = null; });
    return chargement;
  }

  /** Numéro affiché en tête du détail (« Commande CMD-2026-0004 ») → commande du serveur. */
  function numeroAffiche(detail) {
    const h = detail.querySelector('.dh h2');
    const m = h && h.textContent.match(/Commande\s+(\S+)/i);
    return m ? m[1] : null;
  }

  async function poser() {
    const detail = document.querySelector('.detail');
    if (!detail || detail.querySelector('[data-erp-archive]')) return;
    const annuler = detail.querySelector('[data-act="cancelorder"], [data-act="reopen"]');
    if (!annuler) return;
    const numero = numeroAffiche(detail);
    if (!numero) return;
    let o = null;
    try { o = (await lireOrdres()).find((x) => String(x.number) === numero); } catch (_) { return; }
    if (!o) return;
    if (detail.querySelector('[data-erp-archive]')) return;
    const archivee = !!(o.archive && o.archive.le);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ghost'; b.dataset.erpArchive = '1';
    b.textContent = archivee ? 'Désarchiver' : 'Archiver';
    b.title = archivee
      ? 'Remettre la commande dans la liste courante (archivage le ' + new Date(o.archive.le).toLocaleDateString('fr-FR') + ')'
      : 'Retirer la commande de la liste courante : données, historique, fiches, OF, BL et factures conservés';
    b.onclick = async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      try {
        if (archivee) {
          if (!confirm('Désarchiver la commande ' + numero + ' ? Elle revient dans la liste courante.')) return;
          await api('POST', '/commercial/orders/' + encodeURIComponent(o.id) + '/desarchiver');
        } else {
          const motif = prompt('Archiver la commande ' + numero + ' ?\n\nElle ne sera plus dans la liste courante, mais rien n’est supprimé : données, historique, fiches techniques, OF, BL et factures restent liés.\n\nMotif (facultatif) :', '') ;
          if (motif === null) return;
          await api('POST', '/commercial/orders/' + encodeURIComponent(o.id) + '/archiver', { motif: motif || '' });
        }
        ordres = null;
        toaste(archivee ? 'Commande désarchivée.' : 'Commande archivée : elle reste consultable, rien n’est supprimé.');
        setTimeout(() => location.reload(), 700);
      } catch (x) { toaste(x.message, true); }
    };
    annuler.after(b);
    // 0.17.0 (décision 12.6) : les OF ne sont plus lancés à la validation → bouton explicite « Lancer la production »
    if (!archivee && !['annule', 'annulee'].includes(o.status) && !detail.querySelector('[data-erp-of]')) {
      const p = document.createElement('button');
      p.type = 'button'; p.className = 'btn'; p.dataset.erpOf = '1'; p.textContent = 'Lancer la production';
      p.title = 'Un OF par produit (bloqué sans nomenclature ni gamme) ; matières réservées au lancement';
      p.onclick = async (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        if (!confirm('Lancer la production de la commande ' + numero + ' ?\n\nUn OF par produit (bloqué pour un produit sans nomenclature ni gamme).')) return;
        try {
          const r = await api('POST', '/prod/commandes/' + encodeURIComponent(o.id) + '/lancer-of', {});
          toaste('OF lancés : ' + (r.lances.map((x) => x.numero).join(', ') || 'aucun') + (r.bloques.length ? ' · bloqués : ' + r.bloques.map((x) => (x.reference || '') + ' (' + x.motif + ')').join(', ') : '') + '.', !r.lances.length && r.bloques.length > 0);
        } catch (x) { toaste(x.message, true); }
      };
      b.after(p);
    }
  }

  const observateur = new MutationObserver(() => { poser().catch(() => {}); });
  const demarrer = () => { observateur.observe(document.body, { childList: true, subtree: true }); poser().catch(() => {}); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', demarrer); else demarrer();
})();
