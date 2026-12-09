'use strict';
/* ERP DIGITAL-TEX — lot 0.9.0 « Ventes complètes » : écrans Devis, Proformas, Avoirs, Colisage export,
   impression FR / EN. Chargé après erp-coquille.js (helpers : api, toast, peut, fenetre, grandeFenetre, esc, $,
   voit, md, r3, jour, iso, entete, rechercheHtml, gestion, route, ECRANS).
   Tous les montants sont recalculés par le serveur ; sans le droit « voir les prix », le serveur ne les envoie pas. */

const ST_V = {
  devis: { emis: ['Émis', 'fut'], envoye: ['Envoyé', 'fut'], accepte: ['Accepté', 'vig'], refuse: ['Refusé', 'anc'], expire: ['Expiré', 'anc'], transforme: ['Transformé', 'vig'], annule: ['Annulé', 'anc'] },
  proformas: { emise: ['Émise', 'fut'], envoyee: ['Envoyée', 'fut'], acceptee: ['Acceptée', 'vig'], transformee: ['Transformée', 'vig'], annulee: ['Annulée', 'anc'] },
  avoirs: { emis: ['Émis', 'vig'], annule: ['Annulé', 'anc'] },
};
const ENT_V = { devis: 'devis', proformas: 'proforma', avoirs: 'avoir' };
const DROIT_V = { devis: 'commercial.devis', proformas: 'commercial.proformas', avoirs: 'commercial.avoirs' };
const INCOTERMS_V = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'];
// 0.10.1 : fiche technique d'une référence (PDF / JPEG joint, sinon illustration du produit fini)
async function ouvrirFicheTech(reference, commande) {
  const w = window.open('', '_blank');
  try {
    const q = new URLSearchParams(); if (reference) q.set('reference', reference); if (commande) q.set('commande', commande);
    const r = await api('GET', '/api/fichiers/fiche?' + q);
    if (r.fichier) w.location = '/api/fichiers/' + r.fichier.id;
    else if (r.illustration) { w.document.title = 'Fiche ' + (reference || ''); const i = w.document.createElement('img'); i.src = r.illustration; i.style.maxWidth = '100%'; w.document.body.appendChild(i); }
  } catch (x) { if (w) w.close(); toast(x.message, true); }
}
document.addEventListener('dblclick', (e) => {
  const tr = e.target.closest('#fen-form tr[data-fiche], #contenu tr[data-fiche]'); if (!tr || !(tr.dataset.fiche || tr.dataset.fo) || e.target.matches('input,select,button')) return;
  if (tr.closest('#vd-l')) return; // géré par la fiche devis / proforma
  ouvrirFicheTech(tr.dataset.fiche, tr.dataset.fo || '');
});
const badgeV = (type, d) => { const s = d.expire ? ['Expiré', 'anc'] : ST_V[type][d.statut] || [d.statut, 'anc']; return `<span class="badge ${s[1]}">${s[0]}</span>`; };

// envoi avec gestion de la vente à perte : le serveur refuse (409), l'utilisateur confirme, on renvoie avec confirmer_perte
async function envoiVente(method, url, body) {
  try { return await api(method, url, body); } catch (x) {
    if (x.code !== 'vente_a_perte') throw x;
    if (!confirm(x.message + '\n\nConfirmer quand même ? La confirmation est inscrite au journal d’audit.')) throw new Error('Enregistrement abandonné : prix sous le prix de revient.');
    return api(method, url, { ...body, confirmer_perte: true });
  }
}

/* ---------------------------------------------------------------- Devis et proformas */
async function ecranDevisPro(m, type) {
  const T = type === 'devis' ? { titre: 'Devis', un: 'devis', nouveau: '+ Devis', droit: 'commercial.devis' } : { titre: 'Factures proforma', un: 'proforma', nouveau: '+ Proforma', droit: 'commercial.proformas' };
  const prix = voit('prix');
  const [L, G, P] = await Promise.all([api('GET', '/api/ventes/' + type), gestion(true).catch(() => ({ clients: [] })), peut('commercial.produits_finis') ? api('GET', '/api/produits').catch(() => []) : []]);
  const clients = (G.clients || []).filter((c) => !c.archived);
  const cree = peut(T.droit, 'creer') && prix;
  const ouverts = L.filter((d) => ['emis', 'envoye', 'emise', 'envoyee', 'accepte', 'acceptee'].includes(d.statut) && !d.expire);
  m.innerHTML = entete(T.titre, type === 'devis'
    ? 'Circuit : devis → proforma → commande → BL → facture. Le numéro (DEV) est attribué par le serveur ; la transformation recopie les lignes sans ressaisie.'
    : 'Proforma (PRO) issue d’un devis ou établie directement, transformable en commande. Export : devise du client, taux de change, Incoterms 2020, document en français ou en anglais.',
    `<div class="row-f">${rechercheHtml('Client, n°, référence…')}<div class="champ" style="margin:0"><select id="filtre"><option value="">Tous</option><option value="ouverts">En cours</option>${Object.entries(ST_V[type]).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></div>${cree ? `<button class="btn cta" data-v="nouveau">${T.nouveau}</button>` : ''}</div>`) +
    `<div class="chiffres"><div class="chiffre"><b>${L.length}</b><span>${T.un}(s) au total</span></div><div class="chiffre"><b>${ouverts.length}</b><span>en cours (non transformés)</span></div>
      ${prix ? `<div class="chiffre"><b>${md(ouverts.filter((d) => d.devise === 'DT').reduce((s, d) => s + (d.net || 0), 0))}</b><span>montant en cours (DT)</span></div>` : ''}
      <div class="chiffre ${L.some((d) => d.expire) ? 'alerte' : ''}"><b>${L.filter((d) => d.expire).length}</b><span>validité dépassée</span></div></div>
    <div class="panneau" id="liste" style="overflow:auto"></div>`;
  const dess = () => {
    const q = $('#recherche').value.trim().toLowerCase(), f = $('#filtre').value;
    const l = L.filter((d) => (!f || (f === 'ouverts' ? ouverts.includes(d) : f === 'expire' ? d.expire : d.statut === f && !d.expire)) && (!q || JSON.stringify([d.numero, d.client?.name, d.ref_client, d.commande_num, d.origine_num]).toLowerCase().includes(q)));
    $('#liste').innerHTML = l.length ? `<table class="nombres"><thead><tr><th>N°</th><th>Date</th><th>Client</th><th>Validité</th>${prix ? '<th class="n">Net</th>' : ''}<th>Suite</th><th>État</th></tr></thead><tbody>
      ${l.map((d) => `<tr class="cliquable" data-id="${d.id}"><td class="mono small"><b>${esc(d.numero)}</b>${d.vente_perte ? ' <span class="badge ret" title="Vente à perte confirmée">perte</span>' : ''}</td><td>${jour(d.date)}</td>
        <td>${esc(d.client?.name || '')}<div class="mute small">${d.type_client === 'export' ? `Export · ${esc(d.devise)}${d.incoterm ? ' · ' + esc(d.incoterm) : ''}` : 'Local'}${d.ref_client ? ' · réf. ' + esc(d.ref_client) : ''}</div></td>
        <td class="${d.expire ? 'rouge' : ''}">${jour(d.validite)}</td>${prix ? `<td class="n"><b>${md(d.net, d.devise)}</b></td>` : ''}
        <td class="mono small">${[d.origine_num ? '← ' + esc(d.origine_num) : '', ...(d.suites || []).map((s) => '→ ' + esc(s.numero)), d.commande_num ? '→ ' + esc(d.commande_num) : ''].filter(Boolean).join('<br>') || '—'}</td>
        <td>${badgeV(type, d)}</td></tr>`).join('')}</tbody></table>`
      : `<div class="vide">${L.length ? 'Aucun document pour ce filtre.' : `Aucun ${T.un} pour l’instant.`}</div>`;
  };
  $('#recherche').oninput = dess; $('#filtre').onchange = dess; dess();
  m.onclick = async (e) => {
    if (e.target.closest('[data-v=nouveau]')) return formDevisPro(type, null, clients, P);
    const tr = e.target.closest('tr[data-id]');
    if (tr) { try { formDevisPro(type, await api('GET', `/api/ventes/${type}/${tr.dataset.id}`), clients, P); } catch (x) { toast(x.message, true); } }
  };
}

async function formDevisPro(type, x, clients, produits) {
  const T = type === 'devis' ? { lib: 'Devis', droit: 'commercial.devis', ent: 'devis' } : { lib: 'Proforma', droit: 'commercial.proformas', ent: 'proforma' };
  const prix = voit('prix');
  const modifiable = !x || (['emis', 'envoye', 'emise', 'envoyee'].includes(x.statut) && peut(T.droit, 'modifier') && prix);
  let ro = x ? !modifiable : !(peut(T.droit, 'creer') && prix), verrouMsg = '';
  if (x && modifiable) {
    try { await api('POST', `/api/verrous/${T.ent}/${x.id}`); }
    catch (er) { ro = true; verrouMsg = er.message; }
  }
  const [fisc, codes, cat, arts] = await Promise.all([api('GET', '/api/parametres/fiscalite').catch(() => []), api('GET', '/api/produits/codes-article').catch(() => []), api('GET', '/api/infographie/catalogue').then((r) => r.catalogue).catch(() => null), api('GET', '/api/commercial/articles').catch(() => [])]);
  const STAFFS = cat && Array.isArray(cat.staff) && cat.staff.filter(Boolean).length ? cat.staff.filter(Boolean) : ['JARDIN', 'RECEPTION', 'HOUSEKEEPING', 'ADMINISTRATION', 'ANIMATION', 'LINGERIE', 'CUISINE', 'F&B'];
  const fodecDefaut = (fisc.find((f) => f.code === 'fodec' && f.en_vigueur) || { valeur: 0 }).valeur;
  const libCode = Object.fromEntries(codes.map((c) => [c.code, c.libelle]));
  const tvaDefaut = (fisc.find((f) => f.code === 'tva_normale' && f.en_vigueur) || { valeur: 19 }).valeur;
  let cl = clients.find((c) => c.id === x?.client_id) || null;
  const estExport = () => cl?.type_client === 'export';
  const devise = () => (estExport() && ['EUR', 'USD'].includes(cl?.devise) ? cl.devise : 'DT');
  // 0.10.1 : prix saisis et affichés H.T. ; un ancien document saisi TTC est affiché en H.T. et réenregistré dans son mode
  const ttcDoc = !!x && x.prix_ttc !== false && x.devise === 'DT';
  const kL = (l) => (ttcDoc ? (1 + (+x.tva || 0) / 100) * (l.service ? 1 : 1 + (+x.fodec || 0) / 100) : 1);
  let lignes = x ? x.lignes.map((l) => ({ ...l, _pu0: l.pu, _ht0: r3((+l.pu || 0) / kL(l)), pu: r3((+l.pu || 0) / kL(l)) })) : [{ produit: '', designation: '', staff: '', couleur: '', taille: '', qte: 1, pu: 0, remise: 0, service: false }];
  let colis = x?.colisage ? x.colisage.map((c) => ({ ...c })) : [];
  const dis = ro ? 'disabled' : '';
  const pfOpts = produits.map((p) => `<option value="${esc(p.reference)}">${esc(p.reference)} · ${esc(p.code_article)}${p.client_nom ? ' · ' + esc(p.client_nom) : ''}</option>`).join('');

  const totaux = () => {
    const tva = estExport() ? 0 : (x?.tva ?? tvaDefaut), fo = estExport() || devise() !== 'DT' ? 0 : (x?.fodec ?? fodecDefaut), dec = devise() === 'DT' ? 3 : 2, arr = (v) => Math.round(v * 10 ** dec) / 10 ** dec;
    const tot = (l) => (+l.qte || 0) * (+l.pu || 0) * (1 - (+l.remise || 0) / 100);
    const ht = arr(lignes.reduce((s, l) => s + tot(l), 0)), mf = arr(lignes.filter((l) => !l.service).reduce((s, l) => s + tot(l), 0) * fo / 100), mt = arr((ht + mf) * tva / 100);
    return { ht, mf, fo, mt, net: arr(ht + mf + mt), tva };
  };
  const dessL = () => {
    const d = devise();
    $('#vd-l').innerHTML = `<table class="nombres"><thead><tr><th>Réf.</th><th>Désignation</th><th>Service</th><th>Couleur</th><th>Taille</th><th class="n">Qté</th>${prix ? '<th class="n">PRIX H.T.</th><th class="n">Remise %</th><th class="n">Total H.T.</th>' : ''}<th></th></tr></thead><tbody>
      ${lignes.map((l, i) => `<tr data-fiche="${esc(l.produit || '')}" title="${l.produit ? 'Double-clic : fiche technique' : ''}"><td><input data-l="${i}" data-c="produit" autocomplete="off" value=""${esc(l.produit || '')}" placeholder="${l.service ? 'Prestation' : 'P00126H'}" style="width:92px;text-transform:uppercase" ${dis || (l.service ? 'disabled' : '')}></td>
        <td><input data-l="${i}" data-c="designation" value="${esc(l.designation)}" maxlength="300" style="width:100%;min-width:150px" ${dis}>${l.service ? '<div class="mute small">Prestation (transport, frais…)</div>' : ''}</td>
        <td><select data-l="${i}" data-c="staff" style="max-width:130px" ${dis}><option value="">—</option>${[...new Set([...STAFFS, l.staff].filter(Boolean))].map((s2) => `<option ${s2 === l.staff ? 'selected' : ''}>${esc(s2)}</option>`).join('')}</select></td>
        ${Array.isArray(l.detail) && l.detail.length ? `<td colspan="2"><button type="button" class="btn ghost sm" data-gr="${i}" style="text-align:left;white-space:normal;max-width:260px" ${dis} title="Quantités par couleur et taille (F2)">${esc(window.Grille ? window.Grille.resumeDetail(l.detail) : '')}</button></td>` : `<td><input data-l="${i}" data-c="couleur" value="${esc(l.couleur || '')}" style="width:72px" ${dis}></td><td><input data-l="${i}" data-c="taille" value="${esc(l.taille || '')}" style="width:48px" ${dis}></td>`}
        <td class="n" style="white-space:nowrap">${l.service || !window.Grille ? '' : `<button type="button" class="btn ghost sm" data-gr="${i}" ${dis} title="Quantités par couleur et taille (F2)" style="padding:4px 7px">▦</button> `}${Array.isArray(l.detail) && l.detail.length ? `<b>${l.qte}</b>` : `<input data-l="${i}" data-c="qte" type="number" step="any" min="0" value="${l.qte}" style="width:62px" ${dis}>`}</td>
        ${prix ? `<td class="n"><input data-l="${i}" data-c="pu" type="number" step="0.001" min="0" value="${l.pu ?? 0}" style="width:84px" ${dis}></td><td class="n"><input data-l="${i}" data-c="remise" type="number" step="0.5" min="0" max="100" value="${l.remise || 0}" style="width:52px" ${dis}></td>
        <td class="n" data-tot>${md((+l.qte || 0) * (+l.pu || 0) * (1 - (+l.remise || 0) / 100), d)}</td>` : ''}
        <td>${ro || lignes.length < 2 ? '' : `<button type="button" class="btn ghost sm" data-del="${i}" aria-label="Supprimer la ligne">✕</button>`}</td></tr>`).join('')}</tbody></table>
      <div class="row-f" style="justify-content:space-between;padding:8px 0">${ro ? '<span></span>' : '<span><button type="button" class="btn ghost sm" data-add>+ Produit</button> <button type="button" class="btn ghost sm" data-add-s>+ Prestation</button></span>'}<span class="small" id="vd-tot"></span></div>`;
    majTot();
  };
  const majTot = () => {
    if (!prix) return;
    const t = totaux(), d = devise();
    $('#vd-tot').innerHTML = `Total H.T. <b>${md(t.ht, d)}</b>${t.mf ? ` · FODEC ${t.fo} % <b>${md(t.mf, d)}</b>` : ''} · TVA ${t.tva} % <b>${md(t.mt, d)}</b> · <b>Net ${md(t.net, d)}</b>${estExport() ? ' · TVA 0 % export' : ''}`;
    document.querySelectorAll('#vd-l tbody tr').forEach((tr, i) => { const l = lignes[i], c = tr.querySelector('[data-tot]'); if (l && c) c.textContent = md((+l.qte || 0) * (+l.pu || 0) * (1 - (+l.remise || 0) / 100), d); });
  };
  const dessExp = () => {
    const z = $('#vd-exp'); if (!z) return;
    z.hidden = !estExport();
    if (!estExport()) return;
    $('#vd-dev').textContent = devise();
    $('#vd-colis').innerHTML = `<table class="nombres"><thead><tr><th>Colis</th><th>Contenu</th><th class="n">Qté</th><th class="n">Net kg</th><th class="n">Brut kg</th><th>Dimensions</th><th></th></tr></thead><tbody>
      ${colis.map((c, i) => `<tr><td><input data-k="${i}" data-c="colis" value="${esc(c.colis || i + 1)}" style="width:50px" ${dis}></td><td><input data-k="${i}" data-c="contenu" value="${esc(c.contenu || '')}" style="width:100%" ${dis}></td>
        <td class="n"><input data-k="${i}" data-c="quantite" type="number" min="0" value="${c.quantite || 0}" style="width:70px" ${dis}></td><td class="n"><input data-k="${i}" data-c="poids_net" type="number" step="0.001" min="0" value="${c.poids_net || 0}" style="width:80px" ${dis}></td>
        <td class="n"><input data-k="${i}" data-c="poids_brut" type="number" step="0.001" min="0" value="${c.poids_brut || 0}" style="width:80px" ${dis}></td><td><input data-k="${i}" data-c="dimensions" value="${esc(c.dimensions || '')}" style="width:100px" ${dis}></td>
        <td>${ro ? '' : `<button type="button" class="btn ghost sm" data-kdel="${i}">✕</button>`}</td></tr>`).join('')}</tbody></table>
      ${ro ? '' : '<button type="button" class="btn ghost sm" data-kadd style="margin-top:6px">+ Colis</button>'}`;
  };

  const actions = [];
  if (x) {
    const pV = (a) => peut(T.droit, a);
    const st = x.statut;
    if (['emis', 'emise'].includes(st) && pV('modifier')) actions.push(['statut:' + (type === 'devis' ? 'envoye' : 'envoyee'), 'Marquer envoyé']);
    if (['emis', 'envoye', 'emise', 'envoyee'].includes(st) && pV('valider')) actions.push(['statut:' + (type === 'devis' ? 'accepte' : 'acceptee'), 'Accepté par le client']);
    if (type === 'devis' && ['emis', 'envoye'].includes(st) && pV('valider')) actions.push(['statut:refuse', 'Refusé']);
    if (type === 'devis' && ['refuse', 'expire'].includes(st) && pV('valider')) actions.push(['statut:emis', 'Rouvrir']);
    if (prix && type === 'devis' && ['emis', 'envoye', 'accepte'].includes(st) && peut('commercial.proformas', 'creer')) actions.push(['proforma', '→ Proforma']);
    if (prix && ['emis', 'envoye', 'accepte', 'emise', 'envoyee', 'acceptee'].includes(st) && peut('commercial.commandes', 'creer')) actions.push(['commande', '→ Commande']);
    if (prix && ['emis', 'envoye', 'accepte', 'emise', 'envoyee', 'acceptee'].includes(st) && peut('commercial.commandes', 'creer') && peut('commercial.factures', 'creer')) actions.push(['facture', 'Convertir en facture', 'cta']);
    if (!['transforme', 'transformee', 'annule', 'annulee'].includes(st) && pV('annuler')) actions.push(['statut:' + (type === 'devis' ? 'annule' : 'annulee'), 'Annuler', 'danger']);
    if (prix) actions.push(['imprimer', 'Imprimer / PDF']);
  }

  grandeFenetre(`<h3>${x ? `${T.lib} ${esc(x.numero)} · ${esc(x.client?.name || '')}` : (type === 'devis' ? 'Nouveau devis' : 'Nouvelle proforma')}</h3><div class="msg err" hidden role="alert"></div>
    ${verrouMsg ? `<div class="msg" role="status" style="background:var(--org-l);padding:8px 12px;border-radius:8px;margin-bottom:10px">${esc(verrouMsg)} Lecture seule.</div>` : ''}
    ${x ? `<div class="kv-g"><span>État</span><b>${badgeV(type, x)}</b><span>Établi par</span><b>${esc(x.cree_par || '—')} · ${jour(x.cree_le)}</b>
      ${x.origine_num ? `<span>Issu de</span><b class="mono">${esc(x.origine_num)}</b>` : ''}${(x.suites || []).length ? `<span>Proforma</span><b class="mono">${x.suites.map((s) => esc(s.numero)).join(', ')}</b>` : ''}
      ${x.commande_num ? `<span>Commande</span><b class="mono">${esc(x.commande_num)}</b>` : ''}${x.motif ? `<span>Motif</span><b>${esc(x.motif)}</b>` : ''}${x.vente_perte ? '<span>Contrôle</span><b class="rouge">Vente à perte confirmée</b>' : ''}</div>` : ''}
    <div class="grille2">
      <div class="champ" style="grid-column:1/-1"><label for="vd-cl">Client *</label><input id="vd-cl" name="client" list="vd-cl-l" required autocomplete="off" placeholder="Tapez le nom du client…" value="${esc((clients.find((c) => c.id === x?.client_id) || {}).name || '')}" ${dis || (x?.origine_id ? 'disabled' : '')}>
        <datalist id="vd-cl-l">${clients.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fr')).map((c) => `<option value="${esc(c.name)}">${c.type_client === 'export' ? 'Client export · ' + esc(c.devise || 'EUR') : 'Local (DT)'}${c.mf ? ' · MF ' + esc(c.mf) : ''}</option>`).join('')}</datalist>
        ${clients.length ? '<span class="aide" id="vd-cl-aide">Tapez les premières lettres du nom : les choix s’affichent (liste alphabétique), cliquez sur le bon client.</span>' : '<span class="aide">Créez d’abord le client dans Commercial › Clients.</span>'}</div>
      <div class="champ"><label for="vd-date">Date</label><input type="date" id="vd-date" name="date" value="${x?.date || iso()}" ${dis}></div>
      <div class="champ"><label for="vd-val">Valable jusqu’au</label><input type="date" id="vd-val" name="validite" value="${x?.validite || ''}" ${dis}><span class="aide">Vide = 30 jours.</span></div>
      <div class="champ"><label for="vd-ref">Référence du client (demande, appel d’offres…)</label><input id="vd-ref" name="ref_client" maxlength="80" value="${esc(x?.ref_client || '')}" ${dis}></div>
      <div class="champ"><label for="vd-lg">Langue du document</label><select id="vd-lg" name="langue" ${dis}><option value="fr">Français</option><option value="en" ${x?.langue === 'en' ? 'selected' : ''}>English</option></select></div>
    </div>
    <div id="vd-exp" class="panneau" style="padding:10px 12px;margin-bottom:10px" hidden><b>Export</b> <span class="mute small">— prix HT en <span id="vd-dev"></span>, TVA 0 %, pas de timbre</span>
      <div class="grille2" style="margin-top:8px"><div class="champ"><label for="vd-inc">Incoterm 2020</label><select id="vd-inc" name="incoterm" ${dis}><option value="">—</option>${INCOTERMS_V.map((i) => `<option ${i === x?.incoterm ? 'selected' : ''}>${i}</option>`).join('')}</select></div>
        <div class="champ"><label for="vd-lieu">Lieu (port, ville)</label><input id="vd-lieu" name="lieu_incoterm" maxlength="80" value="${esc(x?.lieu_incoterm || '')}" ${dis}></div>
        ${prix ? `<div class="champ"><label for="vd-tc">Taux de change (1 devise = … DT)</label><input id="vd-tc" name="taux_change" type="number" step="0.0001" min="0" value="${x?.taux_change ?? ''}" ${dis}><span class="aide">Obligatoire avec des produits finis : sert au contrôle de vente à perte.</span></div>` : ''}</div>
      <div class="mute small" style="margin:6px 0 4px">Colisage (facultatif — imprimé en « Packing list »)</div><div id="vd-colis"></div></div>
    <div id="vd-l" class="panneau" style="padding:6px 10px;margin-bottom:10px;overflow:auto"></div>
    <div class="grille2"><div class="champ"><label for="vd-cond">Conditions (paiement, délai…)</label><input id="vd-cond" name="conditions" maxlength="500" value="${esc(x?.conditions || '')}" ${dis}></div>
      <div class="champ"><label for="vd-note">Note</label><input id="vd-note" name="note" maxlength="1000" value="${esc(x?.note || '')}" ${dis}></div></div>
    ${actions.length ? `<div class="row-f" style="gap:6px;flex-wrap:wrap;margin:6px 0 2px">${actions.map(([k, l, c]) => `<button type="button" class="btn ${c || 'ghost'} sm" data-act="${k}">${esc(l)}</button>`).join('')}</div>` : ''}
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>${ro ? 'Fermer' : 'Annuler'}</button>${ro ? '' : '<button class="btn" value="ok">Enregistrer</button>'}</div>`, async (f) => {
    if (ro) return true;
    if (!cl) throw new Error('Choisissez le client.');
    const body = { date: f.date.value, ref_client: f.ref_client.value.trim(), langue: f.langue.value, conditions: f.conditions.value.trim(), note: f.note.value.trim(),
      prix_ttc: ttcDoc,
      lignes: lignes.filter((l) => String(l.designation).trim()).map((l) => ({ produit: l.service ? '' : String(l.produit || '').trim().toUpperCase(), designation: String(l.designation).trim(), staff: l.staff || '', couleur: l.couleur || '', taille: l.taille || '', qte: +l.qte || 0, ...(Array.isArray(l.detail) && l.detail.length ? { detail: l.detail } : {}),
        pu: l._pu0 !== undefined && r3(+l.pu) === l._ht0 ? l._pu0 : r3((+l.pu || 0) * kL(l)), remise: +l.remise || 0, service: !!l.service })) };
    if (!x?.origine_id) body.client_id = cl.id;
    body.validite = f.validite.value || null;
    if (estExport()) { body.incoterm = f.incoterm.value; body.lieu_incoterm = f.lieu_incoterm.value.trim(); body.taux_change = f.taux_change?.value ? +f.taux_change.value : null; body.colisage = colis; }
    if (x) { body.version = x.version; await envoiVente('PUT', `/api/ventes/${type}/${x.id}`, body); toast(`${T.lib} ${x.numero} enregistré${type === 'devis' ? '' : 'e'}.`); }
    else { const r = await envoiVente('POST', '/api/ventes/' + type, body); toast(`${T.lib} ${r.numero} créé${type === 'devis' ? '' : 'e'}.`); }
    route(); return true;
  });
  const fen = $('#fen'), z = $('#fen-form');
  if (x && modifiable && !verrouMsg) fen.addEventListener('close', () => api('DELETE', `/api/verrous/${T.ent}/${x.id}`).catch(() => {}), { once: true });
  dessL(); dessExp();
  const pf = (ref) => produits.find((p) => p.reference === ref);
  // 0.13.0 : sélecteur de référence commun (liste complète au clic, filtrée à la frappe, 6 lignes, ↑ ↓ Entrée) — produits finis + articles / prestations
  const REFS = [...produits.filter((p) => !p.annule).map((p) => ({ ref: p.reference, designation: `${libCode[p.code_article] || p.code_article}${p.client_nom ? ' — ' + p.client_nom : ''}`, type: 'Produit fini', ht: p.prix_ht ?? null, pf: true })),
    ...(Array.isArray(arts) ? arts : []).filter((a) => a.actif !== false).map((a) => ({ ref: a.code, designation: a.designation, type: a.type === 'prestation' ? 'Prestation' : 'Article', ht: a.prix_ht ?? null, service: a.type === 'prestation' }))];
  // 0.14.0 : fenêtre « couleurs × tailles » d'une ligne (bouton ▦ ou F2 dans la ligne) ; le total va dans Qté
  const couleursCat = () => { const sh = (cat && cat.shop) || {}; const vu = new Set(); return [...(sh.colors || []), ...Object.values(sh.trimColors || {}).flat()].filter((c) => Array.isArray(c) && c[0] && !vu.has(c[0]) && vu.add(c[0])); };
  const grilleLigne = async (i) => {
    const l = lignes[i]; if (!l || ro || l.service || !window.Grille) return;
    if (!l.produit && !String(l.designation || '').trim()) { toast('Choisissez d’abord le produit (Réf.) ou saisissez la désignation.', true); return; }
    const p = pf(l.produit), d0 = Array.isArray(l.detail) && l.detail.length ? l.detail : (+l.qte > 0 && (l.couleur || l.taille) ? [{ couleur: l.couleur || '', taille: l.taille || '', qte: +l.qte }] : []);
    const r = await window.Grille.ouvrirGrille({ titre: `${l.produit ? l.produit + ' · ' : ''}${l.designation || 'Ligne ' + (i + 1)}`, tailles: (p && p.taillant) || [], couleurs: couleursCat(), detail: d0, hote: z.closest('dialog') || document.body });
    if (!r) return;
    if (!r.length) { delete l.detail; l.qte = 0; } else if (r.length === 1) { delete l.detail; l.couleur = r[0].couleur; l.taille = r[0].taille; l.qte = r[0].qte; }
    else { l.detail = r; l.qte = window.Grille.totalDetail(r); l.couleur = ''; l.taille = ''; }
    dessL(); const nx = z.querySelector(`[data-l="${i}"][data-c="pu"]`); if (nx) { nx.focus(); nx.select && nx.select(); }
  };
  z.addEventListener('click', (e) => { const b = e.target.closest('[data-gr]'); if (b) { e.preventDefault(); grilleLigne(+b.dataset.gr); } });
  z.addEventListener('keydown', (e) => { if (e.key !== 'F2' || document.getElementById('grillepop')) return; const a = e.target.closest('[data-l]'); if (a) { e.preventDefault(); grilleLigne(+a.dataset.l); } });
  if (window.RefPick && !ro) {
    const RP = window.RefPick.attachRefPicker(z, {
      getItems: () => REFS, prix: () => prix,
      estRef: (el) => el.dataset.c === 'produit' && el.dataset.l !== undefined,
      choisir: (el, r) => {
        const l = lignes[+el.dataset.l]; if (!l) return;
        const tc = +($('#vd-tc')?.value || 0), conv = (ht) => (estExport() ? (tc > 0 ? Math.round(ht / tc * 100) / 100 : 0) : r3(ht));
        if (r.pf) { l.produit = r.ref; l.service = false; l.designation = r.designation; }
        else { l.produit = ''; l.service = !!r.service; l.designation = `${r.ref} · ${r.designation}`; }
        if (prix && r.ht !== null && r.ht !== undefined) l.pu = conv(+r.ht);
        dessL();
        if (r.pf && window.Grille && ((pf(r.ref) || {}).taillant || []).length > 1 && !(l.detail && l.detail.length)) { setTimeout(() => grilleLigne(+el.dataset.l), 60); return; }
        const nx = z.querySelector(`[data-l="${el.dataset.l}"][data-c="qte"]`); if (nx) { nx.focus(); nx.select && nx.select(); }
      },
    });
    fen.addEventListener('close', () => RP.detacher(), { once: true });
  }
  z.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'vd-cl') { const nz = (x2) => String(x2 || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ''); cl = clients.find((c) => nz(c.name) === nz(t.value)) || null; const ai = $('#vd-cl-aide'); if (ai) ai.textContent = !t.value.trim() ? 'Tapez les premières lettres du nom : les choix s’affichent (liste alphabétique), cliquez sur le bon client.' : cl ? `Choisi : ${cl.name} — ${cl.type_client === 'export' ? 'Client export · ' + (cl.devise || 'EUR') : 'Local (DT)'}` : 'Aucun client ne porte exactement ce nom : corrigez ou complétez la saisie.'; if (estExport() && !$('#vd-lg').dataset.touche) $('#vd-lg').value = 'en'; dessL(); dessExp(); }
    if (t.id === 'vd-lg') t.dataset.touche = '1';
    if (t.dataset.c === 'produit' && t.dataset.l !== undefined) {
      const l = lignes[+t.dataset.l], p = pf(String(t.value).trim().toUpperCase());
      if (p) {
        l.produit = p.reference;
        if (!l.designation) l.designation = `${libCode[p.code_article] || p.code_article}${p.client_nom ? ' — ' + p.client_nom : ''}`;
        if (prix && p.prix_ht && !(+l.pu)) {
          const tc = +($('#vd-tc')?.value || 0);
          l.pu = estExport() ? (tc > 0 ? Math.round(p.prix_ht / tc * 100) / 100 : 0) : r3(p.prix_ht);
        }
        dessL();
      }
    }
  });
  z.addEventListener('dblclick', (e) => { const tr = e.target.closest('tr[data-fiche]'); if (tr && tr.dataset.fiche && !e.target.matches('input,select')) ouvrirFicheTech(tr.dataset.fiche); });
  z.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.l !== undefined) { lignes[+t.dataset.l][t.dataset.c] = t.dataset.c === 'produit' ? t.value.toUpperCase() : t.value; majTot(); }
    if (t.dataset.k !== undefined) colis[+t.dataset.k][t.dataset.c] = t.value;
  });
  z.addEventListener('click', async (e) => {
    if (e.target.closest('[data-add]')) { lignes.push({ produit: '', designation: '', staff: '', couleur: '', taille: '', qte: 1, pu: 0, remise: 0, service: false }); dessL(); }
    if (e.target.closest('[data-add-s]')) { lignes.push({ produit: '', designation: '', couleur: '', taille: '', qte: 1, pu: 0, remise: 0, service: true }); dessL(); }
    const d = e.target.closest('[data-del]'); if (d) { lignes.splice(+d.dataset.del, 1); dessL(); }
    if (e.target.closest('[data-kadd]')) { colis.push({ colis: String(colis.length + 1), contenu: '', quantite: 0, poids_net: 0, poids_brut: 0, dimensions: '' }); dessExp(); }
    const kd = e.target.closest('[data-kdel]'); if (kd) { colis.splice(+kd.dataset.kdel, 1); dessExp(); }
    const a = e.target.closest('[data-act]'); if (!a) return;
    const act = a.dataset.act;
    try {
      if (act === 'imprimer') return imprimerVente(type, x);
      if (act.startsWith('statut:')) {
        const statut = act.slice(7); let motif;
        if (['refuse', 'annule', 'annulee'].includes(statut)) { motif = prompt(statut === 'refuse' ? 'Motif du refus :' : 'Motif de l’annulation :'); if (!motif?.trim()) return; }
        await api('POST', `/api/ventes/${type}/${x.id}/statut`, { statut, version: x.version, ...(motif ? { motif: motif.trim() } : {}) });
        toast('État mis à jour.'); fen.close(); return route();
      }
      if (act === 'proforma') {
        if (!confirm(`Créer une proforma à partir du devis ${x.numero} ? Le devis passera à « Transformé ».`)) return;
        const r = await api('POST', `/api/ventes/devis/${x.id}/proforma`, { version: x.version });
        toast(`Proforma ${r.numero} créée.`); fen.close(); location.hash = lien('commercial', 'proformas'); return route();
      }
      if (act === 'facture') {
        if (!confirm(`Convertir ${x.numero} en facture ? La commande est créée en même temps (le stock sort au bon de livraison) et le ${T.lib.toLowerCase()} passe à « Transformé ».`)) return;
        const r = await api('POST', `/api/ventes/${type}/${x.id}/facture`, { version: x.version });
        GEST = null; versCadres({ type: 'rafraichir' });
        toast(`Facture ${r.facture?.numero || ''} créée (commande ${r.commande?.numero || ''}) : elle est dans Commercial › Factures.`); fen.close(); return route();
      }
      if (act === 'commande') {
        const liv = prompt('Date de livraison prévue (AAAA-MM-JJ), facultatif :', '') ?? null; if (liv === null) return;
        if (liv && !/^\d{4}-\d{2}-\d{2}$/.test(liv.trim())) return toast('Date attendue au format AAAA-MM-JJ.', true);
        const r = await api('POST', `/api/ventes/${type}/${x.id}/commande`, { version: x.version, ...(liv.trim() ? { livraison: liv.trim() } : {}) });
        GEST = null; versCadres({ type: 'rafraichir' });
        toast(`Commande ${r.commande.numero} créée : elle est dans Commercial › Commandes.`); fen.close(); return route();
      }
    } catch (x2) { toast(x2.message, true); }
  });
}
ECRANS.devis = (m) => ecranDevisPro(m, 'devis');
ECRANS.proformas = (m) => ecranDevisPro(m, 'proformas');

/* ---------------------------------------------------------------- Avoirs */
ECRANS.avoirs = async (m) => {
  if (exigeVis(m, 'Avoirs', ['prix'])) return;
  const [L, G] = await Promise.all([api('GET', '/api/ventes/avoirs'), gestion(true)]);
  const cree = peut('commercial.avoirs', 'creer'), ann = peut('commercial.avoirs', 'annuler'), modA = peut('commercial.avoirs', 'modifier');
  m.innerHTML = entete('Avoirs', 'Une facture émise ne se supprime jamais : on la corrige par un avoir (AV), partiel (quelques lignes, quelques pièces) ou total. L’avoir est imputé sur le reste dû de la facture ; s’il dépasse, le surplus est « à rembourser ».',
    `<div class="row-f">${rechercheHtml('Client, n° d’avoir ou de facture…')}${cree ? '<button class="btn cta" data-a="nouveau">+ Avoir</button>' : ''}</div>`) +
    `<div class="chiffres"><div class="chiffre"><b>${L.filter((a) => a.statut === 'emis').length}</b><span>avoir(s) émis</span></div>
      <div class="chiffre"><b>${md(L.filter((a) => a.statut === 'emis' && a.devise === 'DT').reduce((s, a) => s + a.net, 0))}</b><span>montant des avoirs (DT)</span></div>
      <div class="chiffre ${L.some((a) => a.statut === 'emis' && a.a_rembourser > 0) ? 'alerte' : ''}"><b>${md(L.filter((a) => a.statut === 'emis' && a.devise === 'DT').reduce((s, a) => s + (a.a_rembourser || 0), 0))}</b><span>à rembourser aux clients (DT)</span></div></div>
    <div class="panneau" id="liste" style="overflow:auto"></div>`;
  const dess = () => {
    const q = $('#recherche').value.trim().toLowerCase();
    const l = L.filter((a) => !q || JSON.stringify([a.numero, a.facture_num, a.client?.name, a.motif]).toLowerCase().includes(q));
    $('#liste').innerHTML = l.length ? `<table class="nombres"><thead><tr><th>N°</th><th>Date</th><th>Client</th><th>Facture</th><th>Motif</th><th class="n">Net</th><th class="n">À rembourser</th><th>État</th><th></th></tr></thead><tbody>
      ${l.map((a) => `<tr><td class="mono small"><b>${esc(a.numero)}</b></td><td>${jour(a.date)}</td><td>${esc(a.client?.name || '')}</td><td class="mono small">${esc(a.facture_num || '')}</td><td class="small">${esc(a.motif || '')}</td>
        <td class="n"><b>${md(a.net, a.devise)}</b></td><td class="n ${a.a_rembourser > 0 && a.statut === 'emis' ? 'rouge' : ''}">${a.a_rembourser > 0 ? md(a.a_rembourser, a.devise) : '—'}</td><td>${badgeV('avoirs', a)}</td>
        <td><div class="actions"><button class="btn ghost sm" data-a="imprimer" data-id="${a.id}">Imprimer</button>${a.statut === 'emis' && modA ? `<button class="btn ghost sm" data-a="modifier" data-id="${a.id}">Modifier</button>` : ''}${a.statut === 'emis' && ann ? `<button class="btn ghost sm" data-a="annuler" data-id="${a.id}">Annuler</button>` : ''}</div></td></tr>`).join('')}</tbody></table>`
      : `<div class="vide">${L.length ? 'Aucun avoir pour cette recherche.' : 'Aucun avoir pour l’instant.'}</div>`;
  };
  $('#recherche').oninput = dess; dess();
  m.onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const a = L.find((y) => y.id === +b.dataset.id);
    if (b.dataset.a === 'imprimer') return imprimerVente('avoirs', a);
    if (b.dataset.a === 'annuler') {
      grandeFenetre(`<h3>Annuler l’avoir ${esc(a.numero)}</h3><div class="msg err" hidden role="alert"></div><p>L’avoir reste dans l’historique (statut « annulé ») et son imputation est retirée de la facture ${esc(a.facture_num)}.</p>
        <div class="champ"><label for="av-mot">Motif *</label><input id="av-mot" name="motif" required maxlength="300"></div>
        <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Retour</button><button class="btn danger" value="ok">Annuler l’avoir</button></div>`, async (f) => {
        await api('POST', `/api/ventes/avoirs/${a.id}/statut`, { statut: 'annule', motif: f.motif.value.trim(), version: a.version }); GEST = null; toast('Avoir annulé.'); route(); return true;
      });
      return;
    }
    if (b.dataset.a === 'nouveau') return nouvelAvoir(G);
    if (b.dataset.a === 'modifier') return modifierAvoir(a);
  };
};

// 0.9.1 : modifier les lignes d'un avoir émis (quantités, prix pour une erreur de prix, suppression de ligne).
// Le serveur recalcule le montant, refait l'imputation sur la facture et trace la modification ; verrou 30 min.
async function modifierAvoir(a) {
  let C;
  try { await api('POST', `/api/verrous/avoir/${a.id}`); C = await api('GET', `/api/ventes/factures/${encodeURIComponent(a.facture_id)}/creditable?sauf=${a.id}`); }
  catch (x) { toast(x.message, true); return; }
  const cur = Object.fromEntries((a.lignes || []).map((l) => [l.index, l]));
  const DET = Object.fromEntries((a.lignes || []).filter((l) => Array.isArray(l.detail) && l.detail.length).map((l) => [l.index, l.detail]));
  grandeFenetre(`<h3>Modifier l’avoir ${esc(a.numero)} · facture ${esc(a.facture_num)}</h3><div class="msg err" hidden role="alert"></div>
    <p class="mute small">Quantité à 0 = ligne retirée de l’avoir. Le prix peut être baissé (erreur de prix), jamais au-dessus du prix facturé. L’imputation sur la facture est recalculée.</p>
    <div class="champ"><label for="am-m">Motif *</label><input id="am-m" name="motif" required maxlength="300" value="${esc(a.motif || '')}"></div>
    <div class="panneau" style="padding:6px 10px;margin-bottom:10px;overflow:auto"><table class="nombres"><thead><tr><th>Désignation</th><th class="n">Facturé</th><th class="n">Créditable</th><th class="n">PRIX H.T. facturé</th><th class="n">PRIX H.T. avoir</th><th class="n">Qté avoir</th><th></th></tr></thead><tbody>
      ${C.lignes.map((l) => `<tr data-fiche="${esc(l.article || '')}"><td>${esc(l.designation)}</td><td class="n">${l.qte}</td><td class="n">${l.creditable}</td><td class="n">${md(htAv(C, l), C.devise)}</td>
        <td class="n"><input data-pu="${l.index}" type="number" step="any" min="0" max="${htAv(C, l)}" value="${cur[l.index] && cur[l.index].pu !== undefined ? htAv(C, { ...l, pu: cur[l.index].pu }) : htAv(C, l)}" style="width:90px" ${l.creditable <= 0 ? 'disabled' : ''}></td>
        <td class="n" style="white-space:nowrap"><input data-q="${l.index}" type="number" step="any" min="0" max="${l.creditable}" value="${cur[l.index] ? cur[l.index].qte : 0}" style="width:80px" ${l.creditable <= 0 ? 'disabled' : ''}> <span data-avr="${l.index}">${btnGrAv(l, DET[l.index])}</span></td>
        <td>${cur[l.index] ? `<button type="button" class="btn ghost sm" data-raz="${l.index}" title="Retirer la ligne de l’avoir">✕</button>` : ''}</td></tr>`).join('')}</tbody></table>
      <div class="small" id="am-tot" style="padding:8px 0;text-align:right"></div></div>
    <div class="champ"><label for="am-n">Note</label><input id="am-n" name="note" maxlength="1000" value="${esc(a.note || '')}"></div>
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Enregistrer</button></div>`, async (f) => {
    const lignes = [...f.querySelectorAll('[data-q]')].map((i) => { const l = C.lignes.find((y) => y.index === +i.dataset.q), v = +f.querySelector(`[data-pu="${i.dataset.q}"]`).value || 0, c0 = cur[l.index];
      const avant = c0 && c0.pu !== undefined ? c0.pu : l.pu, avantHT = htAv(C, { ...l, pu: avant });
      const d = DET[l.index] && window.Grille && window.Grille.totalDetail(DET[l.index]) === (+i.value || 0) ? { detail: DET[l.index] } : {};
      return { index: l.index, qte: +i.value || 0, pu: r3(v) === avantHT ? avant : Math.min(l.pu, r3(v * kAv(C, l))), ...d }; }).filter((l) => l.qte > 0);
    if (!lignes.length) throw new Error('Un avoir garde au moins une ligne : pour tout retirer, annulez l’avoir.');
    const r = await api('PUT', `/api/ventes/avoirs/${a.id}`, { version: a.version, motif: f.motif.value.trim(), note: f.note.value.trim(), lignes });
    GEST = null; versCadres({ type: 'rafraichir' });
    toast(`Avoir ${r.numero} modifié (${md(r.net, r.devise)})${r.a_rembourser > 0 ? ` — ${md(r.a_rembourser, r.devise)} à rembourser` : ''}.`); route(); return true;
  });
  const fen = $('#fen'), z = $('#fen-form');
  fen.addEventListener('close', () => api('DELETE', `/api/verrous/avoir/${a.id}`).catch(() => {}), { once: true });
  const calc = () => {
    let s = 0; z.querySelectorAll('[data-q]').forEach((i) => { const l = C.lignes.find((x) => x.index === +i.dataset.q); s += (+i.value || 0) * (+z.querySelector(`[data-pu="${i.dataset.q}"]`).value || 0) * (1 - (l.remise || 0) / 100); });
    $('#am-tot').innerHTML = `Montant H.T. des lignes : <b>${md(s, C.devise)}</b> ${C.timbre ? ` + timbre ${md(C.timbre, C.devise)}` : ''} (montant exact, FODEC, TVA et timbre calculés par le serveur)`;
  };
  const majR = (i) => { const sp = z.querySelector(`[data-avr="${i}"]`), l = C.lignes.find((y) => y.index === i); if (sp && l) sp.innerHTML = btnGrAv(l, DET[i]); };
  z.addEventListener('input', (e) => { if (e.target.dataset.q !== undefined) { const i = +e.target.dataset.q; if (DET[i] && window.Grille && window.Grille.totalDetail(DET[i]) !== (+e.target.value || 0)) { delete DET[i]; majR(i); } } calc(); });
  z.addEventListener('click', (e) => {
    const g = e.target.closest('[data-avgr]'); if (g) { e.preventDefault(); return grilleAvoir(C, +g.dataset.avgr, DET, z, () => { majR(+g.dataset.avgr); calc(); }); }
    const b = e.target.closest('[data-raz]'); if (b) { z.querySelector(`[data-q="${b.dataset.raz}"]`).value = 0; delete DET[+b.dataset.raz]; majR(+b.dataset.raz); calc(); } });
  calc();
}

// 0.10.1 : avoirs affichés en PRIX H.T. (facture saisie TTC : conversion, le prix ne dépasse jamais le prix facturé)
const kAv = (C, l) => (C.prix_ttc ? (1 + (+C.tva || 0) / 100) * (l.service ? 1 : 1 + (+C.fodec || 0) / 100) : 1);
const htAv = (C, l) => r3((+l.pu || 0) / kAv(C, l));
// 0.14.1 : avoir par couleur × taille — bouton ▦ sur les lignes de facture qui ont un détail (grille, au plus le reste créditable de chaque case)
let CAT_AV = null;
const couleursAv = async () => { if (!CAT_AV) CAT_AV = await api('GET', '/api/infographie/catalogue').then((r) => r.catalogue).catch(() => ({})); const sh = (CAT_AV && CAT_AV.shop) || {}; const vu = new Set(); return [...(sh.colors || []), ...Object.values(sh.trimColors || {}).flat()].filter((c) => Array.isArray(c) && c[0] && !vu.has(c[0]) && vu.add(c[0])); };
const btnGrAv = (l, det) => (l.cases && l.cases.length > 1 && window.Grille ? `<button type="button" class="btn ghost sm" data-avgr="${l.index}" title="Quantités par couleur et taille" ${l.creditable <= 0 ? 'disabled' : ''}>▦</button>${det && det.length ? `<div class="mute small">${esc(window.Grille.resumeDetail(det))}</div>` : ''}` : '');
async function grilleAvoir(C, idx, DET, z, apres) {
  const l = C.lignes.find((y) => y.index === idx); if (!l || !l.cases) return;
  const r = await window.Grille.ouvrirGrille({ titre: l.designation.replace(/\s*\([^()]*×[^()]*\)\s*$/, ''), sousTitre: 'À créditer — au plus le facturé non encore crédité', libMax: 'Tout créditer', couleurs: await couleursAv(), hote: z.closest('dialog') || document.body,
    limites: l.cases.map((x) => ({ couleur: x.couleur, taille: x.taille, max: x.max })), detail: DET[idx] || [] });
  if (!r) return;
  DET[idx] = r.length ? r : undefined; const q = z.querySelector(`[data-q="${idx}"]`); if (q) q.value = window.Grille.totalDetail(r);
  apres();
}
function nouvelAvoir(G) {
  const facs = (G.invoices || []).filter((f) => f.status !== 'annulee' && f.number).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  let C = null, DET = {};
  grandeFenetre(`<h3>Nouvel avoir</h3><div class="msg err" hidden role="alert"></div>
    <div class="grille2"><div class="champ" style="grid-column:1/-1"><label for="av-cl">Client *</label><input id="av-cl" name="avcl" list="av-cl-l" autocomplete="off" placeholder="Tapez le nom du client pour retrouver ses factures…" required>
      <datalist id="av-cl-l">${[...facs.reduce((m, f) => { const c = f.client || {}; const k = c.id || c.name || ''; if (k && !m.has(k)) m.set(k, c); return m; }, new Map()).values()].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fr')).map((c) => `<option value="${esc(c.name)}"></option>`).join('')}</datalist>
      <span class="aide" id="av-cl-aide">Tapez les premières lettres du nom du client : ses factures s’affichent, les plus récentes en premier.</span></div>
      <div class="champ" style="grid-column:1/-1"><label for="av-f">Facture d’origine *</label><select id="av-f" name="facture" required disabled><option value="">— Choisissez d’abord le client —</option>
      ${facs.map((f) => `<option value="${esc(f.id)}">${esc(f.number)} · ${jour(f.date)} · ${esc(f.client?.name || '')}</option>`).join('')}</select></div>
      <div class="champ"><label for="av-d">Date de l’avoir</label><input type="date" id="av-d" name="date" value="${iso()}"></div>
      <div class="champ"><label for="av-m">Motif * (retour, erreur de prix, remise…)</label><input id="av-m" name="motif" required maxlength="300"></div></div>
    <div id="av-l" class="panneau" style="padding:6px 10px;margin-bottom:10px;overflow:auto"><div class="vide">Choisissez la facture.</div></div>
    <div class="champ"><label for="av-n">Note</label><input id="av-n" name="note" maxlength="1000"></div>
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Établir l’avoir</button></div>`, async (f) => {
    if (!C) throw new Error('Choisissez la facture.');
    const lignes = [...f.querySelectorAll('[data-q]')].map((i) => ({ index: +i.dataset.q, qte: +i.value || 0, ...(DET[+i.dataset.q] && window.Grille.totalDetail(DET[+i.dataset.q]) === (+i.value || 0) ? { detail: DET[+i.dataset.q] } : {}) })).filter((l) => l.qte > 0);
    const total = !lignes.some((l) => l.detail) && C.lignes.every((l) => l.creditable <= 0 || lignes.find((x) => x.index === l.index)?.qte === l.creditable);
    if (!lignes.length) throw new Error('Indiquez au moins une quantité à créditer.');
    const body = { facture_id: C.id, date: f.date.value, motif: f.motif.value.trim(), note: f.note.value.trim(), ...(total ? { total: true } : { lignes }) };
    const r = await api('POST', '/api/ventes/avoirs', body);
    GEST = null; versCadres({ type: 'rafraichir' });
    toast(`Avoir ${r.numero} établi (${md(r.net, r.devise)})${r.a_rembourser > 0 ? ` — ${md(r.a_rembourser, r.devise)} à rembourser au client` : ''}.`); route(); return true;
  });
  const z = $('#fen-form');
  // 0.22.8 : recherche du client d'abord — la liste des factures ne montre que les siennes (récentes en premier)
  const nz = (x2) => String(x2 || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const avcl = $('#av-cl'), avf = $('#av-f'), avai = $('#av-cl-aide');
  const remplirFacs = () => {
    const v = nz(avcl.value), Fs = v ? facs.filter((f) => nz(f.client?.name).includes(v)) : [];
    avf.innerHTML = '<option value="">— Choisir —</option>' + Fs.map((f) => `<option value="${esc(f.id)}">${esc(f.number)} · ${jour(f.date)} · ${esc(f.client?.name || '')}</option>`).join('');
    avf.disabled = !Fs.length;
    avai.textContent = v ? (Fs.length ? `${Fs.length} facture(s) de ce client — les plus récentes en premier : choisissez la bonne.` : 'Aucune facture pour ce nom : vérifiez la saisie.') : 'Tapez les premières lettres du nom du client : ses factures s’affichent, les plus récentes en premier.';
    if (Fs.length === 1) { avf.value = Fs[0].id; avf.dispatchEvent(new Event('change', { bubbles: true })); }
    else { C = null; const p = $('#av-l'); if (p) p.innerHTML = '<div class="vide">Choisissez la facture.</div>'; }
  };
  avcl.addEventListener('input', remplirFacs);
  remplirFacs();
  const calc = () => {
    if (!C) return;
    let ht = 0, mf = 0; z.querySelectorAll('[data-q]').forEach((i) => { const l = C.lignes[+i.dataset.q], v = (+i.value || 0) * htAv(C, l) * (1 - (l.remise || 0) / 100); ht += v; if (!l.service) mf += v * (C.fodec || 0) / 100; });
    // estimation à l'écran (le serveur fait le calcul exact) : FODEC sur les produits, TVA, + timbre de la facture
    const net = (ht + mf) * (1 + C.tva / 100) + (ht > 0 ? (C.timbre || 0) : 0);
    $('#av-tot').innerHTML = `Avoir : HT <b>${md(ht, C.devise)}</b>${C.fodec ? ` · FODEC ${C.fodec} %` : ''}${C.timbre ? ` · timbre ${md(C.timbre, C.devise)}` : ''} · <b>Net ≈ ${md(net, C.devise)}</b> · reste dû sur la facture ${md(C.reste, C.devise)}${net > C.reste + 0.0005 ? ` → <b class="rouge">${md(net - C.reste, C.devise)} à rembourser</b>` : ''}`;
  };
  z.addEventListener('change', async (e) => {
    if (e.target.id !== 'av-f') return;
    C = null; DET = {}; $('#av-l').innerHTML = '<div class="vide">Chargement…</div>';
    if (!e.target.value) return;
    try { C = await api('GET', `/api/ventes/factures/${encodeURIComponent(e.target.value)}/creditable`); } catch (x) { $('#av-l').innerHTML = `<div class="vide">${esc(x.message)}</div>`; return; }
    $('#av-l').innerHTML = `<table class="nombres"><thead><tr><th>Désignation</th><th class="n">Facturé</th><th class="n">Déjà crédité</th><th class="n">PRIX H.T.</th><th class="n">À créditer</th></tr></thead><tbody>
      ${C.lignes.map((l) => `<tr data-fiche="${esc(l.article || '')}"><td>${esc(l.designation)}</td><td class="n">${l.qte}</td><td class="n">${l.credite || '—'}</td><td class="n">${md(htAv(C, l), C.devise)}</td>
        <td class="n" style="white-space:nowrap"><input data-q="${l.index}" type="number" step="any" min="0" max="${l.creditable}" value="0" style="width:80px" ${l.creditable <= 0 ? 'disabled' : ''}> <span data-avr="${l.index}">${btnGrAv(l)}</span></td></tr>`).join('')}</tbody></table>
      <div class="row-f" style="justify-content:space-between;padding:8px 0"><button type="button" class="btn ghost sm" data-tout>Tout créditer (avoir total)</button><span class="small" id="av-tot"></span></div>`;
    calc();
  });
  const majR = (i) => { const sp = z.querySelector(`[data-avr="${i}"]`), l = C.lignes.find((y) => y.index === i); if (sp && l) sp.innerHTML = btnGrAv(l, DET[i]); };
  z.addEventListener('input', (e) => { if (e.target.dataset.q !== undefined) { const i = +e.target.dataset.q; if (DET[i] && window.Grille.totalDetail(DET[i]) !== (+e.target.value || 0)) { DET[i] = undefined; majR(i); } calc(); } });
  z.addEventListener('click', (e) => {
    const g = e.target.closest('[data-avgr]'); if (g && C) { e.preventDefault(); return grilleAvoir(C, +g.dataset.avgr, DET, z, () => { majR(+g.dataset.avgr); calc(); }); }
    if (e.target.closest('[data-tout]')) { DET = {}; z.querySelectorAll('[data-q]').forEach((i) => { i.value = C.lignes[+i.dataset.q].creditable; majR(+i.dataset.q); }); calc(); } });
}

/* ---------------------------------------------------------------- Colisage et documents export des factures */
ECRANS.colisage = async (m) => {
  if (exigeVis(m, 'Documents export', ['prix'])) return;
  const G = await gestion(true);
  const facs = (G.invoices || []).filter((f) => f.status !== 'annulee' && (f.export || ['EUR', 'USD'].includes(f.currency))).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const modif = peut('commercial.factures', 'modifier');
  m.innerHTML = entete('Documents export', 'Factures export (EUR / USD, TVA 0 %) : liste de colisage (packing list) et impression de la facture en anglais ou en français, avec Incoterm et poids.', rechercheHtml('Client, n° de facture…')) +
    `<div class="panneau" id="liste" style="overflow:auto"></div>`;
  const dess = () => {
    const q = $('#recherche').value.trim().toLowerCase();
    const l = facs.filter((f) => !q || JSON.stringify([f.number, f.client?.name]).toLowerCase().includes(q));
    $('#liste').innerHTML = l.length ? `<table class="nombres"><thead><tr><th>Facture</th><th>Date</th><th>Client</th><th>Devise</th><th>Incoterm</th><th></th></tr></thead><tbody>
      ${l.map((f) => `<tr><td class="mono small"><b>${esc(f.number)}</b></td><td>${jour(f.date)}</td><td>${esc(f.client?.name || '')}</td><td>${esc(f.currency || 'DT')}</td><td>${esc(f.incoterm || '—')}</td>
        <td><div class="actions"><button class="btn ghost sm" data-c="colis" data-id="${esc(f.id)}">Colisage</button><button class="btn ghost sm" data-c="pl" data-id="${esc(f.id)}">Packing list</button></div></td></tr>`).join('')}</tbody></table>`
      : '<div class="vide">Aucune facture export. Une facture est « export » quand le client est de type Export (EUR / USD) dans Commercial › Clients.</div>';
  };
  $('#recherche').oninput = dess; dess();
  m.onclick = async (e) => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    const f = facs.find((x) => x.id === b.dataset.id);
    try {
      const K = await api('GET', `/api/ventes/colisage/${encodeURIComponent(f.id)}`);
      if (b.dataset.c === 'pl') return imprimerColisage(f, K.colis, f.langue === 'fr' ? 'fr' : 'en');
      let colis = K.colis.length ? K.colis.map((c) => ({ ...c })) : [{ colis: '1', contenu: '', quantite: 0, poids_net: 0, poids_brut: 0, dimensions: '' }];
      const dis = modif ? '' : 'disabled';
      const dessC = () => {
        $('#kc').innerHTML = `<table class="nombres"><thead><tr><th>Colis</th><th>Contenu</th><th class="n">Qté</th><th class="n">Net kg</th><th class="n">Brut kg</th><th>Dimensions</th><th></th></tr></thead><tbody>
          ${colis.map((c, i) => `<tr><td><input data-k="${i}" data-c2="colis" value="${esc(c.colis)}" style="width:50px" ${dis}></td><td><input data-k="${i}" data-c2="contenu" value="${esc(c.contenu)}" style="width:100%" ${dis}></td>
            <td class="n"><input data-k="${i}" data-c2="quantite" type="number" min="0" value="${c.quantite}" style="width:70px" ${dis}></td><td class="n"><input data-k="${i}" data-c2="poids_net" type="number" step="0.001" min="0" value="${c.poids_net}" style="width:80px" ${dis}></td>
            <td class="n"><input data-k="${i}" data-c2="poids_brut" type="number" step="0.001" min="0" value="${c.poids_brut}" style="width:80px" ${dis}></td><td><input data-k="${i}" data-c2="dimensions" value="${esc(c.dimensions)}" style="width:100px" ${dis}></td>
            <td>${modif ? `<button type="button" class="btn ghost sm" data-kdel="${i}">✕</button>` : ''}</td></tr>`).join('')}</tbody></table>${modif ? '<button type="button" class="btn ghost sm" data-kadd style="margin-top:6px">+ Colis</button>' : ''}`;
      };
      grandeFenetre(`<h3>Colisage · facture ${esc(f.number)} · ${esc(f.client?.name || '')}</h3><div class="msg err" hidden role="alert"></div>
        <p class="mute small">Quantités facturées : ${(f.lines || []).reduce((s, l) => s + (+l.qty || 0), 0)} pièce(s).</p><div id="kc" class="panneau" style="padding:6px 10px;overflow:auto"></div>
        <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>${modif ? 'Annuler' : 'Fermer'}</button>${modif ? '<button class="btn" value="ok">Enregistrer</button>' : ''}</div>`, async () => {
        if (!modif) return true;
        await api('PUT', `/api/ventes/colisage/${encodeURIComponent(f.id)}`, { colis, version: K.version }); toast('Colisage enregistré.'); return true;
      });
      dessC();
      const z = $('#fen-form');
      z.addEventListener('input', (ev) => { const t = ev.target; if (t.dataset.k !== undefined) colis[+t.dataset.k][t.dataset.c2] = t.value; });
      z.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-kadd]')) { colis.push({ colis: String(colis.length + 1), contenu: '', quantite: 0, poids_net: 0, poids_brut: 0, dimensions: '' }); dessC(); }
        const kd = ev.target.closest('[data-kdel]'); if (kd) { colis.splice(+kd.dataset.kdel, 1); dessC(); }
      });
    } catch (x) { toast(x.message, true); }
  };
};

/* ---------------------------------------------------------------- Impression FR / EN */
const LIB_V = {
  fr: { devis: 'DEVIS', proformas: 'FACTURE PROFORMA', avoirs: 'AVOIR', pl: 'LISTE DE COLISAGE', no: 'N°', date: 'Date', validite: 'Valable jusqu’au', client: 'Client', ref: 'Votre référence',
    facture: 'Facture d’origine', motif: 'Motif', art: 'Réf.', des: 'Désignation', coul: 'Couleur', tai: 'Taille', qte: 'Qté', pu: 'P.U.', rem: 'Remise', tot: 'Total HT',
    ht: 'Total HT', tva: 'TVA', net: 'Net à payer', netAv: 'Montant de l’avoir', inc: 'Incoterm', dev: 'Devise', cond: 'Conditions', note: 'Note', banque: 'Banque', rib: 'RIB',
    exp: 'Vente à l’exportation — TVA 0 %', colis: 'Colis', contenu: 'Contenu', pn: 'Poids net (kg)', pb: 'Poids brut (kg)', dim: 'Dimensions', totaux: 'Totaux', sig: 'Cachet et signature', mf: 'MF', rc: 'RC', tel: 'Tél.', annule: 'ANNULÉ' },
  en: { devis: 'QUOTATION', proformas: 'PROFORMA INVOICE', avoirs: 'CREDIT NOTE', pl: 'PACKING LIST', no: 'No.', date: 'Date', validite: 'Valid until', client: 'Customer', ref: 'Your reference',
    facture: 'Original invoice', motif: 'Reason', art: 'Ref.', des: 'Description', coul: 'Colour', tai: 'Size', qte: 'Qty', pu: 'Unit price', rem: 'Disc.', tot: 'Amount',
    ht: 'Total excl. VAT', tva: 'VAT', net: 'Total due', netAv: 'Credit amount', inc: 'Incoterm', dev: 'Currency', cond: 'Terms', note: 'Note', banque: 'Bank', rib: 'IBAN / RIB',
    exp: 'Export sale — VAT 0 %', colis: 'Package', contenu: 'Contents', pn: 'Net weight (kg)', pb: 'Gross weight (kg)', dim: 'Dimensions', totaux: 'Totals', sig: 'Stamp and signature', mf: 'Tax ID', rc: 'Trade reg.', tel: 'Tel.', annule: 'CANCELLED' },
};
const CSS_IMP = `body{font:12.5px/1.45 Arial,sans-serif;color:#14263a;margin:28px auto;max-width:780px}h1{font-size:20px;color:#1f4f7d;margin:0}
  .t{display:flex;justify-content:space-between;gap:24px;margin-bottom:18px}.soc b{font-size:15px}.box{border:1px solid #d1dbe5;border-radius:8px;padding:10px 12px}
  table{width:100%;border-collapse:collapse;margin:12px 0}th,td{border-bottom:1px solid #d1dbe5;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eef2f7;font-size:11.5px}
  td.n,th.n{text-align:right;white-space:nowrap}.tot{margin-left:auto;width:46%}.tot td{border:none;padding:3px 8px}.tot tr.g td{font-weight:700;font-size:14px;border-top:2px solid #1f4f7d}
  .m{font-size:11px;color:#55606b;margin-top:14px}.sig{margin-top:30px;display:flex;justify-content:flex-end}.sig div{width:42%;border:1px solid #d1dbe5;height:80px;padding:8px;color:#6b7885}
  .ann{color:#c0392b;font-weight:700}.saut{page-break-before:always}@media print{button{display:none}}`;
const socHtml = (s, L) => `<div class="soc">${s.logo ? `<img src="${esc(s.logo)}" alt="" style="max-height:56px;display:block;margin-bottom:6px">` : ''}<b>${esc(s.nom)}</b><br>${esc(s.adresse)} ${esc(s.ville)}<br>${s.telephone ? L.tel + ' ' + esc(s.telephone) + '<br>' : ''}${s.email ? esc(s.email) + '<br>' : ''}${L.mf} : ${esc(s.mf || '—')}${s.rc ? ' · ' + L.rc + ' : ' + esc(s.rc) : ''}</div>`;
// 0.21.21 : ordre demandé — groupe / maison mère, puis matricule fiscal, puis le nom de l'hôtel, puis l'adresse de livraison.
const cliHtml = (c, L) => `<div class="box"><b>${L.client}</b>${c?.groupe ? `<br><b>${esc(c.groupe)}</b>` : ''}${c?.mf ? `<br>${L.mf} : ${esc(c.mf)}` : ''}<br>${esc(c?.name || '')}<br>${esc(c?.livraison || c?.delivery || c?.address || '')} ${esc(c?.livr_ville || c?.city || '')}${c?.country ? '<br>' + esc(c.country) : ''}</div>`;
function fenetreImp(titre, corps, lang) {
  const w = window.open('', '_blank'); if (!w) { toast('Autorisez les fenêtres pour imprimer.', true); return; }
  w.document.write(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(titre)}</title><style>${CSS_IMP}</style></head><body><button onclick="print()" style="float:right;padding:8px 14px">${lang === 'en' ? 'Print' : 'Imprimer'}</button>${corps}</body></html>`);
  w.document.close();
}
function tableColis(colis, L) {
  const s = (k) => colis.reduce((a, c) => a + (+c[k] || 0), 0);
  return `<table><thead><tr><th>${L.colis}</th><th>${L.contenu}</th><th class="n">${L.qte}</th><th class="n">${L.pn}</th><th class="n">${L.pb}</th><th>${L.dim}</th></tr></thead><tbody>
    ${colis.map((c) => `<tr><td>${esc(c.colis)}</td><td>${esc(c.contenu)}</td><td class="n">${c.quantite}</td><td class="n">${(+c.poids_net || 0).toFixed(3)}</td><td class="n">${(+c.poids_brut || 0).toFixed(3)}</td><td>${esc(c.dimensions || '')}</td></tr>`).join('')}
    <tr><th>${L.totaux}</th><th>${colis.length} ${L.colis.toLowerCase()}(s)</th><th class="n">${s('quantite')}</th><th class="n">${s('poids_net').toFixed(3)}</th><th class="n">${s('poids_brut').toFixed(3)}</th><th></th></tr></tbody></table>`;
}
// 0.9.1 : devis, proformas et avoirs imprimés au format DIGITAL-TEX (même gabarit que les factures et BL de la Gestion).
// La liste de colisage (export) garde sa mise en page propre (imprimerColisage).
async function imprimerVente(type, d) {
  try {
    if (!window.chargerDocsDT) throw new Error('Module d’impression non chargé : rechargez la page (Ctrl+F5).');
    await window.chargerDocsDT();
    const soc = await api('GET', '/api/parametres/societe').catch(() => ({}));
    const G = await gestion().catch(() => null);
    const cl = G && (G.clients || []).find((c) => c.id === d.client_id);
    const bytes = await window.DocsDT.buildDocDT(window.DocsDT.dataVente(type, d, { clientCode: (cl && cl.code) || '', client: cl, societe: soc }));
    ouvrirPdfDT(`${d.numero}.pdf`, bytes);
    if ((d.colisage || []).length) await imprimerColisage({ number: d.numero, date: d.date, incoterm: d.incoterm, client: d.client }, d.colisage, d.langue === 'en' ? 'en' : 'fr');
  } catch (x) { toast(x.message, true); }
}
function ouvrirPdfDT(nom, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const w = window.open(url, '_blank');
  if (!w) { const a = document.createElement('a'); a.href = url; a.download = nom; document.body.appendChild(a); a.click(); a.remove(); }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}
async function imprimerColisage(f, colis, lang) {
  if (!colis.length) return toast('Saisissez d’abord le colisage de cette facture.', true);
  const soc = await api('GET', '/api/parametres/societe'), L = LIB_V[lang];
  fenetreImp(`${L.pl} ${f.number}`, `<div class="t">${socHtml(soc, L)}<div style="text-align:right"><h1>${L.pl}</h1><div>${lang === 'en' ? 'Invoice' : 'Facture'} <b>${esc(f.number)}</b></div><div>${L.date} : ${jour(f.date)}</div>
    ${f.incoterm ? `<div>${L.inc} : ${esc(f.incoterm)}</div>` : ''}</div></div>${cliHtml(f.client, L)}${tableColis(colis, L)}<div class="sig"><div>${L.sig}</div></div>`, lang);
}
