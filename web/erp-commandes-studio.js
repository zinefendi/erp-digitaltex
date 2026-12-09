'use strict';
/* ERP DIGITAL-TEX — lot 0.17.0 : flux Studio 3D → Catalogue 3D → Gestion commerciale (SPEC-FLUX-STUDIO-3D v1.0, validée le 27/10/2026).
   Chargé APRÈS erp-fiches.js (helpers : api, toast, peut, voit, fenetre, grandeFenetre, esc, $, jour, entete, rechercheHtml, route,
   ECRANS, MODS, versCadres, cacherCadres). Ce fichier :
     1. ajoute l'écran « Commandes clients » (navigation principale de l'Infographie : une commande = un client) ;
     2. relie « Ajouter un modèle 3D » du Studio à Paramètres produit 3D (« Relier à … ») avec retour automatique au Studio (0.21.0) ;
     3. retire la saisie des quantités de la Bibliothèque des fiches (elles se saisissent dans le Studio, dans la commande) ;
     4. adapte « À valider » (commandes acceptées par le client) : plus de case « Lancer les OF » (décision 12.6) ;
     5. ajoute « Lancer la production » sur les commandes validées issues du Studio (lancement manuel des OF).
   Aucun montant n'est affiché sans droit : le serveur ne l'envoie pas. */

// 0.20.0 (flux v2) : la commande Studio est « terminée » → elle part dans Gestion › Commandes (« En attente accord client »)
const STATUT_CMD = { en_preparation: ['En préparation', 'fut'], en_modification: ['En modification', 'fut'], terminee: ['Terminée (dans la Gestion)', 'vig'], abandonnee: ['Abandonnée', 'anc'] };
const numCmd = (o) => o.numero_cmd || o.commande_numero || '';
const badgeCmd = (s) => { const e = STATUT_CMD[s] || [s || '—', 'anc']; return `<span class="badge ${e[1]}">${e[0]}</span>`; };
const montantDT = (v) => (v === undefined || v === null ? '—' : (Math.round(+v * 1000) / 1000).toFixed(3).replace('.', ',') + ' DT');

/* ================================================================ 1. Commandes clients (Infographie) */
// Ouvre le Studio 3D sur une commande (le Studio garde la commande ouverte pendant la session).
function ouvrirCommandeStudio(id, voir) {
  try { sessionStorage.setItem('erp.commande', String(id)); } catch (_) { /* */ }
  if (location.hash === '#infographie/studio') { try { versCadres({ type: 'ouvrir-commande', id, voir: !!voir }); } catch (_) { /* */ } return; }
  location.hash = '#infographie/studio';
  setTimeout(() => { try { versCadres({ type: 'ouvrir-commande', id, voir: !!voir }); } catch (_) { /* */ } }, 1200);
}
ECRANS.commandesClients = async (m) => {
  const lire = (u) => api('GET', u).then((r) => (Array.isArray(r) ? r : r.commandes || r.clients || [])).catch((x) => { if (x.statut === 404 || x.statut === 400) return []; throw x; });
  const [L, LA, clients] = await Promise.all([lire('/api/studio/commandes'), lire('/api/studio/commandes?archivees=true'), lire('/api/studio/clients')]);
  const cree = peut('infographie.fiches', 'creer') || peut('commercial.commandes', 'creer');
  const saisons = [...new Set([...L, ...LA].map((o) => o.saison_code).filter(Boolean))].sort();
  m.innerHTML = entete('Commandes clients', 'Une commande = <b>un client</b>, choisi à l’ouverture. Dans le Studio 3D : référence produit → saison → modèle 3D → logo, marquage → <b>quantités par couleur × taille</b>. « Terminer » l’envoie dans Gestion › Commandes (« En attente accord client ») avec le visuel client (VC) et les fiches FC / FF ; le commercial la valide après l’accord du client.',
    `<div class="row-f">${rechercheHtml('Client, n° CMD, BC, référence…')}
      <div class="champ" style="margin:0"><select id="cc-statut" aria-label="Statut"><option value="">Tous statuts</option>${Object.entries(STATUT_CMD).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></div>
      <div class="champ" style="margin:0"><select id="cc-client" aria-label="Client"><option value="">Tous les clients</option>${clients.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)}</option>`).join('')}</select></div>
      <div class="champ" style="margin:0"><select id="cc-saison" aria-label="Saison"><option value="">Toutes les saisons</option>${saisons.map((s) => `<option>${esc(s)}</option>`).join('')}</select></div>
      <label class="chk-l" style="margin:0"><input type="checkbox" id="cc-arch"> Archivées</label>
      ${cree ? '<button class="btn cta" data-cc="nouvelle">+ Nouvelle commande</button>' : ''}</div>`) +
    '<div class="panneau" id="liste" style="overflow:auto"></div>';
  const dess = () => {
    const q = $('#recherche').value.trim().toLowerCase(), st = $('#cc-statut').value, cl = $('#cc-client').value, sa = $('#cc-saison').value;
    const base = $('#cc-arch').checked ? LA : L;
    const l = base.filter((o) => (!st || o.statut === st) && (!cl || String(o.client_id) === cl) && (!sa || o.saison_code === sa)
      && (!q || JSON.stringify([o.client_nom, o.bc_client, numCmd(o), (o.lignes || []).map((x) => [x.reference, x.designation])]).toLowerCase().includes(q)));
    $('#liste').innerHTML = l.length ? `<table><thead><tr><th>N° CMD</th><th>Client</th><th>Saison</th><th>BC client</th><th class="n">Produits</th><th class="n">Pièces</th><th>Statut</th><th>Modifiée</th><th></th></tr></thead><tbody>
      ${l.map((o) => `<tr class="cliquable" data-id="${o.id}"><td class="mono">${numCmd(o) ? '<b>' + esc(numCmd(o)) + '</b>' : '<span class="mute">#' + o.id + '</span>'}</td><td><b>${esc(o.client_nom)}</b></td><td>${esc(o.saison_code || '—')}</td><td>${esc(o.bc_client || '—')}</td>
        <td class="n">${o.produits || 0}</td><td class="n">${o.pieces || 0}</td><td>${badgeCmd(o.statut)}</td><td class="small">${jour(o.maj_le)}</td>
        <td><div class="actions"><button class="btn ghost sm" data-cc="detail" data-id="${o.id}">Voir</button>${o.statut !== 'abandonnee' ? `<button class="btn sm" data-cc="studio" data-id="${o.id}">Ouvrir dans le Studio</button>` : ''}${o.statut === 'en_preparation' ? `<button class="btn ghost sm" data-cc="supprimer" data-id="${o.id}" title="Supprimer définitivement cette commande en préparation">Supprimer</button>` : ''}</div></td></tr>`).join('')}</tbody></table>`
      : `<div class="vide">${base.length ? 'Aucune commande pour ce filtre.' : 'Aucune commande. Créez la première avec « + Nouvelle commande » : choisissez le client, puis composez les produits dans le Studio 3D.'}</div>`;
  };
  $('#recherche').oninput = dess; for (const id of ['#cc-statut', '#cc-client', '#cc-saison', '#cc-arch']) $(id).onchange = dess; dess();
  m.onclick = async (e) => {
    const b = e.target.closest('[data-cc]');
    try {
      if (b?.dataset.cc === 'nouvelle') { location.hash = '#infographie/studio'; setTimeout(() => versCadres({ type: 'nouvelle-commande' }), 900); return; }
      if (b?.dataset.cc === 'studio') { e.stopPropagation(); return ouvrirCommandeStudio(+b.dataset.id); }
      if (b?.dataset.cc === 'detail') { e.stopPropagation(); return detailCommandeClient(+b.dataset.id); }
      if (b?.dataset.cc === 'supprimer') {
        e.stopPropagation();
        const id = +b.dataset.id, o = L.find((x) => x.id === id) || { id, client_nom: '' };
        if (!confirm(`Voulez-vous supprimer cette commande en préparation ?

${numCmd(o) ? numCmd(o) : 'Commande #' + o.id} · ${o.client_nom}

La suppression est définitive : elle reste tracée dans l’audit.`)) return;
        await api('DELETE', '/api/studio/commandes/' + id);
        const i = L.findIndex((x) => x.id === id); if (i >= 0) L.splice(i, 1);
        toast('Commande supprimée.'); dess(); return;
      }
      const tr = e.target.closest('tr[data-id]'); if (tr) return detailCommandeClient(+tr.dataset.id);
    } catch (x) { toast(x.message, true); }
  };
};

async function detailCommandeClient(id) {
  const o = await api('GET', '/api/studio/commandes/' + id);
  const comp = peut('infographie.fiches', 'modifier') || peut('commercial.commandes', 'modifier');
  const pu = (l) => l.pu ?? l.prix_affiche;
  const vc = (o.documents_vc || o.visuels || []).filter((v) => v.url || v.indice);
  grandeFenetre(`<h3>Commande ${numCmd(o) ? esc(numCmd(o)) : '#' + o.id} · ${esc(o.client_nom)} ${badgeCmd(o.statut)}</h3><div class="msg err" hidden role="alert"></div>
    <p class="small">${o.saison_code ? 'Saison ' + esc(o.saison_code) + ' · ' : ''}${o.bc_client ? 'BC client ' + esc(o.bc_client) + ' · ' : ''}${o.livraison ? 'livraison ' + jour(o.livraison) + ' · ' : ''}${o.produits || 0} produit(s) · ${o.pieces || 0} pièces</p>
    ${o.statut === 'en_modification' && o.rouvert_motif ? `<div class="msg info">Rouverte : « ${esc(o.rouvert_motif)} ». « Terminer » dans le Studio créera de nouvelles versions, même numéro.</div>` : ''}
    ${o.statut === 'terminee' ? '<div class="msg info">Commande dans Gestion › Commandes (« En attente accord client » jusqu’à la validation du commercial).</div>' : ''}
    <div class="panneau" style="overflow:auto"><table><thead><tr><th>Produit</th><th>Saison</th><th>Couleurs × tailles</th><th class="n">Pièces</th>${(o.lignes || []).some((l) => pu(l) !== undefined) ? '<th class="n">Prix HT</th>' : ''}</tr></thead><tbody>
      ${(o.lignes || []).map((l) => `<tr><td><b>${esc(l.designation || '')}</b><div class="small mono">${esc(l.reference)}${l.version ? ' v' + l.version : ''}</div></td><td>${esc(l.saison_code || '—')}</td>
        <td class="small">${(l.detail || []).map((x) => `${esc(x.couleur || '—')} ${esc(x.taille || 'TU')} : ${x.qte}`).join(' · ')}</td><td class="n">${l.pieces || 0}</td>${pu(l) !== undefined ? `<td class="n">${montantDT(pu(l))}</td>` : ''}</tr>`).join('') || '<tr><td colspan="5" class="mute">Aucun produit.</td></tr>'}</tbody></table></div>
    ${vc.length ? `<h4 style="margin:12px 0 6px">Visuels client (VC)</h4><div class="row-f">${vc.map((v) => { const u = v.url || `/api/studio/commandes/${o.id}/visuel/${v.indice}`; return `<a class="btn ghost sm" href="${esc(u)}" target="_blank" rel="noopener" data-pdf-url="${esc(u)}">VC ${esc(v.indice ? 'V' + v.indice : v.version ? 'v' + v.version : '')}</a>`; }).join('')}</div>` : ''}
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Fermer</button>
      ${o.commande_id && peut('commercial.commandes', 'lire') ? '<button type="button" class="btn ghost" data-d="gestion">Voir dans la Gestion</button>' : ''}
      ${comp && o.statut === 'en_preparation' ? '<button type="button" class="btn ghost" data-d="supprimer">Supprimer</button>' : ''}
      ${comp && o.statut !== 'abandonnee' ? '<button type="button" class="btn" data-d="studio">Ouvrir dans le Studio 3D</button>' : ''}
      ${comp && o.statut === 'abandonnee' && !o.archive_le ? '<button type="button" class="btn ghost" data-d="archiver">Archiver</button>' : ''}
      ${comp && o.archive_le ? '<button type="button" class="btn ghost" data-d="desarchiver">Désarchiver</button>' : ''}</div>`, async () => true);
  $('#fen-form').onclick = async (e) => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    try {
      if (b.dataset.d === 'studio') { $('#fen').close(); return ouvrirCommandeStudio(o.id); }
      if (b.dataset.d === 'gestion') { $('#fen').close(); location.hash = '#commercial/commandes'; return; }
      if (b.dataset.d === 'supprimer') {
        if (!confirm(`Voulez-vous supprimer cette commande en préparation ?

${numCmd(o) ? numCmd(o) : 'Commande #' + o.id} · ${o.client_nom}

La suppression est définitive : elle reste tracée dans l’audit.`)) return;
        await api('DELETE', '/api/studio/commandes/' + o.id);
        toast('Commande supprimée.'); $('#fen').close(); route(); return;
      }
      if (b.dataset.d === 'archiver') { const motif = prompt('Motif de l’archivage (facultatif) :') ?? null; if (motif === null) return; await api('POST', `/api/studio/commandes/${o.id}/archiver`, { motif, version: o.version }); toast('Commande archivée : rien n’est supprimé.'); $('#fen').close(); route(); }
      if (b.dataset.d === 'desarchiver') { await api('POST', `/api/studio/commandes/${o.id}/desarchiver`, { version: o.version }); toast('Commande désarchivée.'); $('#fen').close(); route(); }
    } catch (x) {
      toast(x.message, true);
      // 0.21.0 : version périmée ou manquante → relire la commande (message du serveur affiché tel quel)
      if (x.code === 'conflit_version' || x.code === 'version_obligatoire') { $('#fen').close(); route(); }
    }
  };
}

/* ================================================================ 5. Lancement manuel des OF (décision 12.6) */
// 0.21.4 : quand un produit bloque le lancement (nomenclature / gamme), on dit QUI (référence + désignation)
// et on propose d'aller le compléter dans Commercial › Produits finis.
function ouvrirProduitFini(id, reference) {
  try { sessionStorage.setItem('erp.produit', JSON.stringify({ id: +id, reference: String(reference || '') })); } catch (_) { /* */ }
  const envoi = () => { try { versCadres({ type: 'ouvrir-produit', id: +id, reference: String(reference || '') }); } catch (_) { /* */ } };
  if (location.hash === '#commercial/produits_finis') { envoi(); return; }
  location.hash = '#commercial/produits_finis';
  setTimeout(envoi, 900); setTimeout(envoi, 2200);
}
async function lancerProduction(commandeId, numero) {
  if (!confirm(`Lancer la production de la commande ${numero || ''} ?\n\nUn OF par produit (bloqué pour un produit sans nomenclature ni gamme). Les matières sont réservées au lancement.`)) return;
  const r = await api('POST', `/api/prod/commandes/${encodeURIComponent(commandeId)}/lancer-of`, {});
  const bloques = r.bloques || [];
  // 0.21.7 : « OF déjà lancé » est une information, pas un échec. Un second clic sur « Lancer la production »
  // ne doit plus afficher un bandeau rouge : les OF existent déjà, il n'y a rien à refaire.
  const deja = bloques.filter((b) => /^OF déjà lancé/i.test(b.motif || ''));
  const reste = bloques.filter((b) => !deja.includes(b));
  const manque = reste.filter((b) => /nomenclature|gamme/i.test(b.motif || ''));
  const autres = reste.filter((b) => !manque.includes(b));
  const lances = (r.lances || []).map((x) => x.numero).filter(Boolean);
  const numDe = (b) => { const m = (b.motif || '').match(/\(([^)]+)\)/); return m ? m[1] : ''; };
  const dejaTxt = deja.map((b) => `${b.reference || ''} (${numDe(b)})`).filter((x) => x.trim() !== '()').join(', ');
  if (!bloques.length) {
    toast(`OF lancés : ${lances.join(', ') || 'aucun'}.`, false);
    return;
  }
  if (!manque.length && !autres.length) {
    toast(`Production déjà lancée : ${dejaTxt}. Rien à refaire — les OF sont dans Production › OF.`, false);
    return;
  }
  if (!manque.length) {
    toast(`OF lancés : ${lances.join(', ') || 'aucun'}${autres.length ? ' · non lancés : ' + autres.map((x) => (x.reference || '') + ' (' + x.motif + ')').join(', ') : ''}${deja.length ? ' · déjà lancés : ' + dejaTxt : ''}.`, autres.length > 0);
    return;
  }
  const ligne = (b) => `<tr><td class="mono b">${esc(b.reference || '')}</td><td>${esc(b.designation || '—')}</td><td class="small">${esc(b.motif || '')}</td>
    <td class="r">${b.produit_id ? `<button type="button" class="btn sm" data-p="${b.produit_id}" data-ref="${esc(b.reference || '')}">Compléter le produit</button>` : ''}</td></tr>`;
  grandeFenetre(`<h3>Production : ${lances.length} OF lancé(s), ${manque.length} produit(s) à compléter</h3>
    <div role="alert" style="background:#B4442F;color:#fff;border-radius:8px;padding:11px 13px;font-size:13px;line-height:1.45;margin:0 0 10px"><b>Production bloquée pour ${manque.length} produit(s).</b> Il leur manque une <b>nomenclature (BOM)</b> ou une <b>gamme</b> active : complétez le produit dans <b>Commercial › Produits finis</b>, puis relancez la production.${lances.length ? ` OF déjà créés : <b>${esc(lances.join(', '))}</b>.` : ''}</div>
    <div class="panneau" style="overflow:auto;max-height:46vh"><table><thead><tr><th>Référence</th><th>Désignation</th><th>Ce qui manque</th><th></th></tr></thead>
      <tbody>${manque.map(ligne).join('')}${autres.map(ligne).join('')}</tbody></table></div>
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Fermer</button></div>`, async () => true);
  $('#fen-form').onclick = (e) => {
    const b = e.target.closest('[data-p]'); if (!b) return;
    $('#fen').close(); ouvrirProduitFini(b.dataset.p, b.dataset.ref);
  };
}
window.ErpLancerProduction = lancerProduction;
window.ErpOuvrirProduitFini = ouvrirProduitFini;

/* ================================================================ 3-4. Bibliothèque et « À valider »
   Corrigés directement dans erp-fiches.js : plus de saisie des quantités dans la bibliothèque ; « À valider » = commandes
   acceptées par le client ; plus de case « Lancer les OF » (12.6) — proposition de lancement après validation. */

/* ================================================================ 2. Studio → Paramètres produit 3D (relier un modèle), retour au Studio */
// 0.21.0 : le Studio ne crée plus de produit. « Ajouter un modèle 3D » (référence sans modèle) envoie
// { erp:true, type:'relier-reference', produit_id, reference } : on ouvre Paramètres produit 3D avec le bandeau « Relier à … ».
let RETOUR_STUDIO = null, CLIENT_POUR_STUDIO = false, RELIER_ATTENTE = null;
// au retour sur le Studio : il relit les produits et leurs modèles 3D
addEventListener('hashchange', () => { if (RETOUR_STUDIO && location.hash === '#infographie/studio') { RETOUR_STUDIO = null; RELIER_ATTENTE = null; setTimeout(() => versCadres({ type: 'modele-3d-maj' }), 400); } });
const envoyerRelier = () => { if (RELIER_ATTENTE && CADRES.catalogue?.contentWindow) CADRES.catalogue.contentWindow.postMessage({ erp: true, type: 'relier-reference', ...RELIER_ATTENTE }, location.origin); };
addEventListener('message', async (e) => {
  if (e.origin !== location.origin || !e.data || !e.data.erp) return;
  const d = e.data;
  if (d.type === 'relier-reference' && d.produit_id && CADRES.studio && e.source === CADRES.studio.contentWindow) {
    if (!peut('infographie.catalogue', 'modifier')) { toast('Relier un modèle 3D demande le droit de modifier les Paramètres produit 3D. Demandez à un infographiste.', true); return; }
    RETOUR_STUDIO = { depuis: Date.now(), produit_id: +d.produit_id };
    RELIER_ATTENTE = { produit_id: +d.produit_id, reference: String(d.reference || '') };
    location.hash = '#infographie/catalogue';
    for (const ms of [300, 1200]) setTimeout(envoyerRelier, ms); // cadre déjà ouvert ; sinon « page-prete » ci-dessous
  }
  if (d.type === 'page-prete' && d.page === 'parametres.html') envoyerRelier();
  // Gestion › Commandes : « Ouvrir dans Studio 3D »
  if (d.type === 'ouvrir-studio-commande' && d.id) ouvrirCommandeStudio(+d.id);
  // Studio : « Nouveau client » → formulaire client de la Gestion ; à l'enregistrement, retour au Studio (liste rafraîchie)
  if (d.type === 'nouveau-client') {
    CLIENT_POUR_STUDIO = true; GEST = null;
    location.hash = '#commercial/clients';
    const jeton = Date.now(); for (const ms of [700, 2500]) setTimeout(() => versCadres({ type: 'nouveau-client', jeton }), ms);
  }
  if (d.type === 'client-cree' && CLIENT_POUR_STUDIO) {
    CLIENT_POUR_STUDIO = false;
    location.hash = '#infographie/studio';
    setTimeout(() => versCadres({ type: 'client-cree', client_id: d.client_id }), 500);
    toast('Client enregistré : retour à la commande du Studio 3D.');
  }
  if (d.type === 'commande-studio-maj' && location.hash === '#infographie/commandes_clients') { try { cacherCadres(); } catch (_) { /* */ } }
});
async function creerProduitDepuisStudio(d) {
  const codes = await api('GET', '/api/produits/codes-article').catch(() => []);
  const clients = await api('GET', '/api/studio/clients').catch(() => []);
  const modele = String(d.modele || '').slice(0, 60);
  grandeFenetre(`<h3>Créer le produit dans le Catalogue 3D</h3><div class="msg err" hidden role="alert"></div>
    <p class="small">Le produit reçoit ici son <b>nom</b>, une seule fois. Il est relié au modèle 3D <span class="mono">${esc(modele)}</span> et sera sélectionné automatiquement dans la commande en cours.</p>
    <div class="grille2">
      <div class="champ" style="grid-column:1/-1"><label for="cp-nom">Nom du produit *</label><input id="cp-nom" name="nom" maxlength="160" required value="${esc(d.nom || '')}"></div>
      <div class="champ"><label for="cp-code">Code article *</label><select id="cp-code" name="code">${codes.filter((c) => c.actif).map((c) => `<option value="${esc(c.code)}">${esc(c.code)} — ${esc(c.libelle)}</option>`).join('')}</select></div>
      <div class="champ"><label for="cp-sexe">Sexe *</label><select id="cp-sexe" name="sexe">${Object.entries({ H: 'Homme', F: 'Femme', U: 'Unisexe', E: 'Enfant (unisexe)', B: 'Bébé' }).map(([k, v]) => `<option value="${k}">${k} — ${v}</option>`).join('')}</select></div>
      <div class="champ"><label for="cp-at">Type de fabrication *</label><select id="cp-at" name="atelier" required><option value="">— choisir —</option><option value="maille">Maille (polos, t-shirts, sweats…)</option><option value="chaine_trame">Chaîne et trame (pantalons, vestes de cuisine…)</option></select></div>
      <div class="champ"><label for="cp-t">Tailles * (séparées par des espaces)</label><input id="cp-t" name="taillant" required placeholder="S M L XL XXL"><span class="aide">Séparez les tailles par un espace. Ex. : S M L XL XXL · 36 38 40 42 · 2A 4A 6A · TU (taille unique).</span></div>
      <div class="champ"><label for="cp-cli">Réservé au client</label><select id="cp-cli" name="client"><option value="">— article du catalogue (tous clients) —</option>${clients.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)}</option>`).join('')}</select></div>
    </div>
    <p class="mute small">La référence (ex. P00126H) est attribuée par le serveur. Nomenclature (BOM), gamme d’assemblage et prix se complètent ensuite dans « Produits du catalogue 3D » (BOM et gamme requises avant le lancement d’un OF ; prix requis avant l’envoi du visuel).</p>
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Créer et revenir à la commande</button></div>`, async (f) => {
    const nom = f.nom.value.trim(); const taillant = f.taillant.value.split(/[\s,;]+/).filter(Boolean);
    if (!nom) throw new Error('Le nom du produit est obligatoire.');
    if (!taillant.length) throw new Error('Indiquez au moins une taille.');
    if (!f.atelier.value) throw new Error('Choisissez le type de fabrication : maille ou chaîne et trame.');
    // un modèle 3D ↔ un produit : si le modèle est déjà relié, on crée un identifiant de catalogue dérivé
    const existants = await api('GET', '/api/produits').catch(() => []);
    const cid = existants.some((p) => p.catalogue_id === modele) ? (modele + '-' + nom.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 60) : modele;
    const r = await api('POST', '/api/produits', { code_article: f.code.value, sexe: f.sexe.value, designation: nom, taillant, atelier_code: f.atelier.value, client_id: f.client.value || undefined, catalogue_id: cid || undefined });
    if (modele) await api('PUT', `/api/produits/${r.id}/modele-3d`, { present: true }).catch(() => {});
    toast(`Produit ${r.reference} « ${nom} » créé : retour à la commande.`);
    location.hash = '#infographie/studio';
    setTimeout(() => versCadres({ type: 'produit-cree', produit_id: r.id, reference: r.reference }), 900);
    return true;
  });
}

/* ================================================================ menus */
(function menusFluxStudio() {
  const f = MODS.infographie.f, out = {};
  // la navigation principale de l'Infographie est la liste des commandes clients ; la bibliothèque passe en second plan
  out.commandes_clients = { t: 'natif', ecran: 'commandesClients', fonction: 'fiches', ico: 'list', libelle: 'Commandes clients', d: 'Une commande = un client : filtres client, saison, n° CMD ; Terminer → Gestion' };
  for (const [k, v] of Object.entries(f)) { if (k === 'commandes_clients') continue; out[k] = v; }
  if (out.fiches) out.fiches = { ...out.fiches, libelle: 'Bibliothèque des fiches', d: 'Fiches techniques par client (versions) : retrouver et réutiliser une personnalisation' };
  if (out.studio) out.studio = { ...out.studio, d: 'Composer la commande d’un client : référence, saison, modèle 3D, logo, marquage, quantités' };
  MODS.infographie.f = out;
})();
