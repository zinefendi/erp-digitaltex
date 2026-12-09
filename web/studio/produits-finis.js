'use strict';
// Produits finis (lot 0.8.0) — écran web. Session par cookie (comme la Gestion), aucun prix
// n'est affiché si le serveur ne l'envoie pas (masquage côté serveur, règle CDC § 5.2).
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n3 = (v) => (v === undefined || v === null) ? '—' : Number(v).toFixed(3);
  // 0.19.1 : règle unique de saisie des tailles (espaces ; virgules acceptées et converties, doublons retirés)
  const coupeTailles = (t) => { const vu = new Set(); return String(t || '').split(/[\s,;]+/).map((x) => x.trim().slice(0, 20).toUpperCase()).filter((x) => x && !vu.has(x) && vu.add(x)); };
  const sexeL = { B: 'Bébé', E: 'Enfant', F: 'Femme', H: 'Homme', U: 'Unisexe' };

  let PRODUITS = [], CODES = [], CLIENTS = [], TARIFS = [], TARIFS_DETAIL = { couts: [], tarifs: [] }, COUTS = null, DROITS = null;

  async function api(method, url, body) {
    const opt = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch('/api' + url, opt);
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = '/'; throw new Error('Session expirée.'); }
    if (!r.ok) { const e = new Error(d.message || 'Erreur (' + r.status + ')'); e.code = d.erreur; e.extra = d; throw e; }
    return d;
  }
  const flash = (m, err) => {
    const f = document.createElement('div'); f.className = 'flash' + (err ? ' err' : ''); f.textContent = m;
    document.body.appendChild(f); setTimeout(() => f.remove(), 4200);
  };

  // ---------------------------------------------------------------- chargement
  // 0.21.20 : un seul point de mise à jour des coûts ET des tarifs. Avant, les réponses de « Ajouter » ne
  // renvoyaient qu'une des deux listes : ajouter un coût faisait disparaître les tarifs de l'écran, et inversement.
  function majCouts(r) {
    if (!r) return;
    TARIFS_DETAIL = { couts: r.couts || [], tarifs: r.tarifs || [] };
    TARIFS = TARIFS_DETAIL.tarifs.filter((t) => t.en_vigueur);
  }
  async function charger() {
    [PRODUITS, CODES, TARIFS] = await Promise.all([api('GET', '/produits'), api('GET', '/produits/codes-article'), api('GET', '/produits/couts')]);
    COUTS = TARIFS.couts ? Object.fromEntries((TARIFS.couts || []).filter((c) => c.en_vigueur).map((c) => [c.code, c])) : null;
    majCouts(TARIFS);
    try { const g = await api('GET', '/commercial/gestion'); CLIENTS = g.clients || []; } catch (_) { CLIENTS = []; }
    try {
      const acc = await api('GET', '/accueil');
      DROITS = { super_admin: acc.super_admin, prix: acc.super_admin || (acc.visibilites || []).includes('prix'), couts: acc.super_admin || (acc.visibilites || []).includes('couts') };
      for (const m of acc.modules) for (const f of m.fonctions) DROITS[f.code] = f.actions || [];
    } catch (_) { DROITS = {}; }
    const peut = (f, a) => (DROITS.super_admin || (DROITS[f] || []).includes(a));
    $('#btn-new').classList.toggle('hide', !peut('commercial.produits_finis', 'creer'));
    $('#btn-conv').classList.toggle('hide', !peut('commercial.produits_finis', 'creer'));
    $('#btn-codes').classList.toggle('hide', !peut('parametres.codes_article', 'lire'));
    $('#btn-couts').classList.toggle('hide', !peut('parametres.couts', 'lire'));
    $('#note-prix').textContent = PRODUITS.length && PRODUITS[0].prix_ht === undefined
      ? 'Les prix et coûts ne vous sont pas envoyés par le serveur (règle de confidentialité).' : '';
    afficher();
  }

  const fiche = (id) => PRODUITS.find((p) => p.id === id);
  function afficher() {
    const q = $('#q').value.trim().toLowerCase(), fe = $('#fetat').value;
    const rows = PRODUITS.filter((p) => (!fe || p.etat === fe)
      && (!q || [p.reference, p.designation || '', p.client_nom || 'basique', p.code_article].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (a.client_id ? 1 : 0) - (b.client_id ? 1 : 0)); // Basique (sans client) en tête
    $('#compte').textContent = rows.length + ' produit(s) affiché(s) sur ' + PRODUITS.length;
    const voitPrix = PRODUITS.length && PRODUITS[0].prix_ht !== undefined;
    const voitPri = PRODUITS.length && PRODUITS[0].pri !== undefined;
    $('#liste').innerHTML = rows.map((p) => `<tr data-open="${p.id}">
      <td class="b">${esc(p.reference)}${p.designation ? `<div class="small mute" style="font-weight:400">${esc(p.designation)}</div>` : ''}</td><td>${esc(p.code_article)}</td>
      <td class="small">${p.atelier_code ? esc(ATELIERS[p.atelier_code] || p.atelier_code) : '<span class="warn">à indiquer</span>'}</td>
      <td>${p.client_id ? esc(p.client_nom || '') : '<i>Basique</i>'}</td>
      <td><span class="${p.etat === 'specifique' ? 'warn' : 'ok'}">${p.etat === 'specifique' ? 'Spécifique' : 'Basique'}</span></td>
      <td class="small">${esc((p.taillant || []).join(' '))}</td>
      <td class="n b">${voitPrix ? n3(p.prix_ht) : '—'}</td>
      <td class="n">${voitPri ? n3(p.pri) : '—'}</td>
      <td class="small">${(p.maj_le || '').slice(0, 16).replace('T', ' ')}</td>
      <td>${p.annule ? '<span class="mute">annulé</span>' : '<button class="sm" data-edit="' + p.id + '">Ouvrir</button>'}</td></tr>`).join('')
      || '<tr><td colspan="10" class="mute">Aucun produit fini.</td></tr>';
  }

  // ---------------------------------------------------------------- dialogue générique
  function dlg(html) { $('#dlg').innerHTML = '<div>' + html + '</div>'; $('#dlg').style.display = 'flex'; }
  function fermer() { $('#dlg').style.display = 'none'; $('#dlg').innerHTML = ''; }
  // 0.21.4 : ouverture d'un produit demandée depuis la Gestion (produit bloqué au lancement d'un OF)
  function ouvrirProduit(id, reference) {
    const p = fiche(+id); if (!p) return;
    $('#q').value = reference || p.reference; $('#fetat').value = ''; afficher();
    const b = document.querySelector('[data-edit="' + (+id) + '"]'); if (b) b.click();
  }
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || !e.data.erp || e.data.type !== 'ouvrir-produit') return;
    ouvrirProduit(e.data.id, e.data.reference);
  });
  try {
    const d = JSON.parse(sessionStorage.getItem('erp.produit') || 'null');
    if (d && d.id) { sessionStorage.removeItem('erp.produit'); setTimeout(() => ouvrirProduit(d.id, d.reference), 700); }
  } catch (_) { /* */ }

  $('#dlg').addEventListener('click', (e) => { if (e.target.id === 'dlg') fermer(); });

  // lignes éditables BOM / gamme / marquages
  const bomRow = (l = {}) => `<div class="row" data-l="bom"><input class="w" data-k="designation" placeholder="Désignation matière" value="${esc(l.designation)}">
    <input data-k="qte" type="number" min="0" step="0.001" placeholder="Quantité" value="${esc(l.qte ?? '')}"><input data-k="pu" type="number" min="0" step="0.001" placeholder="Prix unitaire" value="${esc(l.pu ?? '')}"><button class="sm" data-del>✕</button></div>`;
  const gammeRow = (l = {}) => `<div class="row" data-l="gamme"><input class="w" data-k="operation" placeholder="Opération" value="${esc(l.operation)}"><input data-k="temps_min" type="number" min="0" step="0.001" placeholder="Minutes" value="${esc(l.temps_min ?? '')}"><button class="sm" data-del>✕</button></div>`;
  const marqRow = (l = {}) => `<div class="row" data-l="marq">
    <select data-k="type">${TARIFS.map((t) => `<option value="${esc(t.code)}" ${t.code === l.type ? 'selected' : ''}>${esc(t.libelle)} (${esc(t.unite)})</option>`).join('')}</select>
    <input data-k="faces" type="number" min="0" step="1" placeholder="Faces" value="${esc(l.faces ?? '')}"><input data-k="points" type="number" min="0" step="1" placeholder="Points" value="${esc(l.points ?? '')}"><button class="sm" data-del>✕</button></div>`;

  const ATELIERS = { maille: 'Maille', chaine_trame: 'Chaîne et trame' };
  function formulaire(p, nextRef) {
    const voitPrix = p ? p.prix_ht !== undefined : DROITS.prix;
    const peutPrix = DROITS.super_admin || (DROITS['commercial.produits_finis'] || []).includes('creer');
    const prixSaisissable = voitPrix; // le serveur refuse la saisie de prix sans la visibilité
    dlg(`<h3>${p ? 'Produit fini ' + esc(p.reference) : 'Nouveau produit fini'}</h3>
    <div class="row">
      <label>Code article<select id="f-code" ${p ? 'disabled' : ''}>${CODES.filter((c) => c.actif).map((c) => `<option value="${esc(c.code)}" ${p && p.code_article === c.code ? 'selected' : ''}>${esc(c.code)} — ${esc(c.libelle)}</option>`).join('')}</select></label>
      <label>Sexe<select id="f-sexe" ${p ? 'disabled' : ''}>${Object.entries(sexeL).map(([k, v]) => `<option value="${k}" ${p && p.sexe === k ? 'selected' : ''}>${k} — ${v}</option>`).join('')}</select></label>
      <label>Type de fabrication${p ? '' : ' *'}<select id="f-atelier" ${p ? '' : 'required'}>${p ? '' : '<option value="">— choisir —</option>'}${Object.entries(ATELIERS).map(([k, v]) => `<option value="${k}" ${p && p.atelier_code === k ? 'selected' : ''}>${v}</option>`).join('')}${p ? `<option value="" ${!p.atelier_code ? 'selected' : ''}>Non indiqué (OF en 3 parties)</option>` : ''}</select><span class="aide">Décide l’atelier qui fabrique : maille (polos, t-shirts, sweats…) ou chaîne et trame (pantalons, vestes de cuisine…).</span></label>
      <label>Client<select id="f-client"><option value="">Basique (sans client)</option>${CLIENTS.map((c) => `<option value="${esc(c.id)}" ${p && p.client_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label>Tailles (séparées par des espaces)<input id="f-taillant" placeholder="S M L XL XXL" value="${esc(p ? (p.taillant || []).join(' ') : '')}"><span class="aide">Séparez les tailles par un espace. Ex. : S M L XL XXL · 36 38 40 42 · 2A 4A 6A · TU (taille unique).</span></label>
    </div>
    <div class="row">
      <label style="flex:2">Désignation (nom commercial)<input id="f-designation" maxlength="160" placeholder="Ex. : Polo piqué homme manches courtes" value="${esc(p ? p.designation || '' : '')}"></label>
      ${p ? `<label>Collection<input id="f-collection" maxlength="60" placeholder="Ex. : PE 2027" value="${esc(p.collection || '')}"></label>` : ''}
    </div>
    ${p ? '' : `<p class="small mute">Référence qui sera attribuée : <b>${esc(nextRef || '…')}</b> (par le serveur, dans la transaction).</p>`}
    <div class="calc">${voitPrix || !p ? '' : ''}
      ${COUTS ? `<div><span>Coût minute</span><b>${n3(COUTS.cout_minute?.valeur)} DT</b></div><div><span>Perte</span><b>${n3(COUTS.perte_matiere?.valeur)} %</b></div><div><span>Marge par défaut</span><b>${n3(COUTS.marge_defaut?.valeur)} %</b></div>` : ''}
    </div>
    <h2 style="margin-top:12px">BOM — matières (quantité × prix unitaire)</h2>
    <div class="lignes" id="l-bom">${(p ? p.bom || [] : []).map(bomRow).join('')}</div>
    <button class="sm" data-add="bom">+ Ligne matière</button>
    <h2 style="margin-top:12px">Gamme d'assemblage (Σ temps des opérations)</h2>
    <div class="lignes" id="l-gamme">${(p ? p.gamme || [] : []).map(gammeRow).join('')}</div>
    <button class="sm" data-add="gamme">+ Opération</button>
    <h2 style="margin-top:12px">Marquages (tarifs des Paramètres)</h2>
    ${TARIFS.length ? `<div class="lignes" id="l-marq">${(p ? p.marquages || [] : []).map(marqRow).join('')}</div><button class="sm" data-add="marq">+ Marquage</button>`
      : '<p class="small warn">Aucun tarif de marquage en vigueur : saisissez les tarifs dans « Coûts &amp; tarifs » pour utiliser des marquages.</p>'}
    <h2 style="margin-top:12px">Prix</h2>
    <div class="row">
      ${prixSaisissable ? `<label>Source du prix<select id="f-source"><option value="calcule" ${!p || p.prix_source === 'calcule' ? 'selected' : ''}>Calculé (PRI × marge)</option><option value="manuel" ${p && p.prix_source === 'manuel' ? 'selected' : ''}>Saisi à la main</option><option value="devis" ${p && p.prix_source === 'devis' ? 'selected' : ''}>D'après un devis (notez le n° dans la note)</option></select></label>
      <label>Marge %<input id="f-marge" type="text" inputmode="decimal" placeholder="défaut" value="${esc(fr(p && p.marge !== undefined && p.marge !== null ? p.marge : (COUTS && COUTS.marge_defaut ? COUTS.marge_defaut.valeur : '')))}"></label>
      <label>Prix de vente HT (999,999)<input id="f-prix" type="text" inputmode="decimal" value="${esc(fr(p && p.prix_ht !== undefined && p.prix_ht !== null ? p.prix_ht : ''))}"></label>` : '<p class="small mute">Le prix est calculé par le serveur. Vous ne voyez pas les montants.</p>'}
      ${prixSaisissable || DROITS.couts ? '<button class="sm" type="button" data-calcpri>Calculer le prix de revient industriel</button>' : ''}
    </div>
    <div id="pri-res" class="pri-res hide"></div>
    <h2 style="margin-top:12px">Codes-barres</h2>
    ${p ? '<div id="cb-zone" class="small mute">Chargement des codes-barres…</div>'
      : '<p class="small mute">Un code-barres par taille du taillant est créé automatiquement à l’enregistrement du produit (Code 128 interne, ou EAN-13 dès qu’un préfixe GS1 est saisi dans Paramètres › Étiquettes).</p>'}
    <label style="margin-top:8px">Note<input id="f-note" value="${esc(p ? p.note : '')}"></label>
    ${p ? `<p class="small mute">Version ${p.version} · état ${p.etat === 'specifique' ? 'spécifique' : 'basique'} (changer les marquages fait passer de l'un à l'autre, la référence ne change pas).</p>` : ''}
    <label class="small hide" id="lbl-perte" style="flex-direction:row;gap:6px;align-items:center"><input type="checkbox" id="f-perte"> Confirmer la vente à perte</label>
    <div class="actions">
      ${p && peutF('supprimer') ? '<button data-supprimer class="danger">Supprimer le produit</button>' : ''}
      ${p && peutF('annuler') ? '<button data-annuler>Annuler le produit</button>' : ''}
      <button data-fermer>Fermer</button>
      ${(p ? peutF('modifier') : peutF('creer')) ? `<button class="primary" data-enregistrer>${p ? 'Enregistrer' : 'Créer le produit fini'}</button>` : ''}
    </div>`);
    // 0.21.0 : sans le droit « modifier » (ex. infographiste), la fiche s'ouvre en lecture seule
    if (p && !peutF('modifier')) {
      const z = $('#dlg > div');
      z.querySelectorAll('input:not([type=checkbox]),select').forEach((x) => { x.disabled = true; });
      z.querySelectorAll('[data-add],[data-del]').forEach((x) => x.remove());
      z.querySelector('h3')?.insertAdjacentHTML('afterend', '<p class="small mute">Lecture seule : la création et la modification des produits finis sont réservées au commercial.</p>');
    }
    $('#dlg').dataset.edit = p ? p.id : '';
    $('#dlg').dataset.version = p ? p.version : '';
    // 0.18.1 : PRI affiché dès que la BOM et la gamme sont saisies (et recalculé à chaque changement)
    calculAuto();
    if (p) codesBarres(p);
  }

  // ---------------------------------------------------------------- 0.19.0 : codes-barres dans la fiche produit
  const peutF = (a, f = 'commercial.produits_finis') => DROITS.super_admin || (DROITS[f] || []).includes(a);
  async function codesBarres(p) {
    const z = $('#cb-zone'); if (!z) return;
    if (!peutF('lire', 'commercial.codes_barres')) { z.textContent = 'Vous n’avez pas le droit de voir les codes-barres.'; return; }
    let L;
    try { L = await api('GET', '/produits/' + p.id + '/codes-barres'); } catch (e) { z.textContent = e.message; return; }
    const creer = peutF('creer', 'commercial.codes_barres');
    z.classList.remove('mute');
    z.innerHTML = (L.length ? `<div class="cb-grille">${L.filter((c) => c.actif !== false).sort((a, b) => (a.conditionnement - b.conditionnement) || String(a.couleur).localeCompare(String(b.couleur)) || ((p.taillant || []).indexOf(a.taille) - (p.taillant || []).indexOf(b.taille))).map((c) => `<figure class="cb">
        <img src="/api/codes-barres/${encodeURIComponent(c.code)}/image.svg" alt="Code-barres ${esc(c.code)}" loading="lazy">
        <figcaption><b>${esc(c.taille || 'Taille unique')}</b>${c.couleur ? ' · ' + esc(c.couleur) : ''}${c.conditionnement > 1 ? ' · sachet de ' + c.conditionnement : ''}
          <span class="mute">${c.type === 'EAN13' ? 'EAN-13' : 'Code 128'}</span></figcaption></figure>`).join('')}</div>`
      : '<p class="mute">Aucun code-barres pour ce produit.</p>')
      + `<div class="row" style="margin-top:6px">${creer ? `<button class="sm" type="button" data-cbcreer>${L.length ? 'Créer les codes manquants' : 'Créer les codes-barres'}</button>` : ''}
         ${L.length ? '<button class="sm" type="button" data-cbimprimer>Imprimer les codes-barres</button>' : ''}
         ${L.length && peutF('supprimer', 'commercial.codes_barres') ? '<button class="sm danger" type="button" data-cbsupprimer>Supprimer les codes-barres</button>' : ''}</div>
       <p class="small mute" style="margin:4px 0 0">Un code par taille. « Supprimer les codes-barres » les efface de la base ; « Créer les codes-barres » en refait de nouveaux (les anciens numéros ne sont jamais réutilisés).</p>`;
    z.dataset.ref = p.reference; z.dataset.id = p.id;
  }
  async function creerCodes() {
    const z = $('#cb-zone'); const id = +z.dataset.id;
    const r = await api('POST', '/produits/' + id + '/codes-barres', {});
    flash(r.crees.length ? r.crees.length + ' code(s)-barres créé(s).' : 'Tous les codes-barres existent déjà.');
    codesBarres(fiche(id) || { id, reference: z.dataset.ref });
  }
  async function supprimerCodes() {
    const z = $('#cb-zone'); const id = +z.dataset.id, n = z.querySelectorAll('figure').length;
    if (!confirm(`Supprimer les ${n} code(s)-barres du produit ${z.dataset.ref} ?\n\nIls seront effacés de la base de données. Vous pourrez en recréer avec « Créer les codes-barres » : ce seront de NOUVEAUX numéros (les anciens ne sont jamais réutilisés).`)) return;
    try { await api('DELETE', '/produits/' + id + '/codes-barres'); }
    catch (e) {
      if (e.code !== 'codes_imprimes') throw e;
      if (!confirm(e.message)) return;
      await api('DELETE', '/produits/' + id + '/codes-barres?confirmer_etiquettes=true');
    }
    flash('Codes-barres supprimés.');
    codesBarres(fiche(id) || { id, reference: z.dataset.ref });
  }
  function imprimerCodes() {
    const z = $('#cb-zone'); const w = window.open('', '_blank'); if (!w) return flash('Autorisez les fenêtres pour imprimer.', true);
    w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Codes-barres ${esc(z.dataset.ref)}</title>
      <style>body{font:12px system-ui,sans-serif;margin:12mm}h1{font-size:15px}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:8mm}figure{margin:0;text-align:center;border:1px dashed #bbb;padding:4mm}img{width:100%;max-width:60mm}</style></head>
      <body><h1>Codes-barres · ${esc(z.dataset.ref)}</h1><div class="g">${[...z.querySelectorAll('figure')].map((f) => f.outerHTML).join('')}</div>
      <script>window.onload=()=>{setTimeout(()=>window.print(),300)}<\/script></body></html>`);
    w.document.close();
  }

  // ---------------------------------------------------------------- 0.19.0 : suppression d'un produit jamais utilisé
  async function supprimer() {
    const id = $('#dlg').dataset.edit, p = fiche(+id); if (!p) return;
    const u = await api('GET', '/produits/' + id + '/utilisations');
    if (!u.supprimable) {
      alert(`Le produit ${u.reference} ne peut pas être supprimé : il est déjà utilisé.\n\n- ${u.utilisations.map((x) => x.libelle).join('\n- ')}\n\nUtilisez « Annuler le produit » : il disparaît de la liste, mais sa référence et son historique restent conservés.`);
      return;
    }
    if (!confirm(`Supprimer définitivement le produit fini ${u.reference} ?\n\nIl n'a jamais été utilisé (aucune commande, facture, OF, stock ni fiche). Sa BOM, sa gamme et ses codes-barres seront effacés ; la référence et les codes-barres ne seront pas réattribués. Le modèle 3D éventuel est conservé (il redevient « à compléter »).\n\nCette action est inscrite au journal d'audit.`)) return;
    try {
      await api('DELETE', '/produits/' + id + '?version=' + $('#dlg').dataset.version);
      flash('Produit fini ' + u.reference + ' supprimé.'); fermer(); await charger();
    } catch (e) { flash(e.message, true); }
  }

  // ---------------------------------------------------------------- 0.18.1 : prix de revient industriel
  const aBomEtGamme = () => lireLignes('#l-bom', 'bom').some((l) => l.designation && l.qte > 0)
    && lireLignes('#l-gamme', 'gamme').some((l) => l.operation && l.temps_min > 0);
  let minuterie = null;
  function calculAuto() {
    clearTimeout(minuterie);
    if (!$('#pri-res') || !aBomEtGamme()) return;
    minuterie = setTimeout(() => calculerPri(true), 400);
  }
  // 0.21.18 : saisie H.T. « 999,999 » — la virgule est comprise. Un champ « number » vidait sa valeur dès qu'on
  // tapait une virgule : le prix partait à 0 et la source « saisi à la main » n'était plus prise en compte.
  const nb = (v) => { const t = String(v ?? '').trim().replace(/[\s\u00a0]/g, '').replace(',', '.'); if (t === '') return null; const n = Number(t); return Number.isFinite(n) ? n : null; };
  const fr = (v) => (v === '' || v === null || v === undefined ? '' : String(v).replace('.', ','));
  async function calculerPri(silencieux) {
    const box = $('#pri-res'); if (!box) return;
    if (!aBomEtGamme()) {
      box.classList.remove('hide');
      box.innerHTML = '<p class="small warn">Saisissez d’abord la BOM (au moins une matière) et la gamme d’assemblage (au moins une opération avec un temps).</p>';
      return;
    }
    const source = $('#f-source') ? $('#f-source').value : 'calcule';
    const corps = { bom: lireLignes('#l-bom', 'bom'), gamme: lireLignes('#l-gamme', 'gamme'), marquages: lireLignes('#l-marq', 'marq'), prix_source: source };
    const mgC = $('#f-marge') ? nb($('#f-marge').value) : null; if (mgC !== null) corps.marge = mgC;
    const pxC = $('#f-prix') ? nb($('#f-prix').value) : null;
    if (source !== 'calcule' && pxC !== null && pxC > 0) corps.prix_ht = pxC;
    let r;
    try { r = await api('POST', '/produits/calculer-prix', corps); }
    catch (e) { if (!silencieux) flash(e.message, true); box.classList.remove('hide'); box.innerHTML = `<p class="small warn">${esc(e.message)}</p>`; return; }
    // source « calculé » : le prix de vente suit le PRI × marge
    if (source === 'calcule' && $('#f-prix') && r.prix_calcule !== undefined) $('#f-prix').value = fr(r.prix_calcule.toFixed(3));
    const srcL = { calcule: 'Calculé (PRI × marge)', manuel: 'Saisi à la main', devis: 'D’après un devis' }[r.source];
    const c = (lib, val, cls) => `<div class="${cls || ''}"><span>${lib}</span><b>${val}</b></div>`;
    box.classList.remove('hide');
    box.innerHTML = `<div class="calc">
      ${r.pri !== undefined ? c('Matières (BOM)', n3(r.cout_matieres) + ' DT')
        + c('Industrialisation', n3(r.cout_industrialisation) + ' DT<small> · ' + n3(r.minutes_gamme) + ' min × ' + n3(r.cout_minute) + '</small>')
        + c('Marquages', n3(r.cout_marquages) + ' DT') + c('Perte matière', n3(r.perte_matiere) + ' %')
        + c('Prix de revient industriel (PRI)', n3(r.pri) + ' DT', 'fort') : ''}
      ${r.marge !== undefined ? c('Marge appliquée', n3(r.marge) + ' %<small> · défaut ' + n3(r.marge_defaut) + ' %</small>') : ''}
      ${r.prix_calcule !== undefined ? c('Prix calculé (PRI × marge)', n3(r.prix_calcule) + ' DT') : ''}
      ${r.prix_retenu !== undefined ? c('Prix de vente HT retenu', n3(r.prix_retenu) + ' DT<small> · ' + esc(srcL) + '</small>', 'fort') : ''}
      ${r.source !== 'calcule' && r.marge_reelle !== undefined && r.marge_reelle !== null ? c('Marge réelle sur ce prix', n3(r.marge_reelle) + ' %') : ''}
    </div>
    ${r.vente_a_perte ? '<p class="small warn b">Attention : le prix retenu est inférieur au prix de revient (vente à perte).</p>' : ''}
    <p class="small mute">Calcul fait par le serveur avec les coûts en vigueur (Coûts &amp; tarifs). Rien n’est enregistré tant que vous ne cliquez pas sur « ${$('#dlg').dataset.edit ? 'Enregistrer' : 'Créer le produit fini'} ».</p>`;
  }

  function lireLignes(sel, kind) {
    return [...document.querySelectorAll(sel + ' .row')].map((r) => {
      const v = (k) => r.querySelector(`[data-k="${k}"]`)?.value;
      if (kind === 'bom') return { designation: v('designation'), qte: +v('qte') || 0, pu: +v('pu') || 0 };
      if (kind === 'gamme') return { operation: v('operation'), temps_min: +v('temps_min') || 0 };
      return { type: v('type'), libelle: '', faces: +v('faces') || 0, points: +v('points') || 0 };
    });
  }
  async function enregistrer() {
    const id = $('#dlg').dataset.edit;
    const corps = {
      bom: lireLignes('#l-bom', 'bom'), gamme: lireLignes('#l-gamme', 'gamme'),
      marquages: lireLignes('#l-marq', 'marq'),
      taillant: coupeTailles($('#f-taillant').value),
      client_id: $('#f-client').value || null,
      note: $('#f-note').value.trim(),
      designation: $('#f-designation').value.trim(),
    };
    const at = $('#f-atelier') ? $('#f-atelier').value : '';
    if (!id && !at) { flash('Choisissez le type de fabrication : maille ou chaîne et trame.', true); $('#f-atelier').focus(); return; }
    if (!id || at !== (fiche(+id)?.atelier_code || '')) corps.atelier_code = at || null;
    if ($('#f-collection')) corps.collection = $('#f-collection').value.trim();
    const src = $('#f-source') ? $('#f-source').value : 'calcule';
    corps.prix_source = src;
    // 0.21.18 : le prix saisi à la main part TOUJOURS avec sa source, et jamais 0 (0 = « prends le prix calculé »)
    const px = $('#f-prix') ? nb($('#f-prix').value) : null;
    if (src !== 'calcule' && px !== null && px > 0) corps.prix_ht = px;
    const mg = $('#f-marge') ? nb($('#f-marge').value) : null; if (mg !== null) corps.marge = mg;
    if ($('#f-perte')?.checked) corps.confirmer_perte = true;
    try {
      if (id) { corps.version = Number($('#dlg').dataset.version); await api('PUT', '/produits/' + id, corps); flash('Produit enregistré.'); }
      else { const f = await api('POST', '/produits', { ...corps, code_article: $('#f-code').value, sexe: $('#f-sexe').value }); flash('Produit fini ' + f.reference + ' créé.'); }
      fermer(); await charger();
    } catch (e) {
      if (e.code === 'vente_a_perte') {
        $('#lbl-perte').classList.remove('hide');
        flash(e.message, true);
      } else flash(e.message, true);
    }
  }

  // ---------------------------------------------------------------- codes article
  function ecranCodes() {
    dlg(`<h3>Codes article (produits finis)</h3>
    <table><thead><tr><th>Code</th><th>Libellé</th><th>Actif</th><th></th></tr></thead><tbody>
    ${CODES.map((c) => `<tr><td class="b">${esc(c.code)}</td><td>${esc(c.libelle)}</td><td>${c.actif ? 'oui' : 'désactivé'}</td>
      <td>${c.actif ? `<button class="sm" data-cdel="${esc(c.code)}" data-cver="${c.version}">Désactiver</button>` : ''}</td></tr>`).join('')}</tbody></table>
    <div class="row" style="margin-top:10px"><label>Code<input id="c-code" maxlength="10" style="text-transform:uppercase"></label>
      <label>Libellé<input id="c-lib"></label><button class="primary sm" data-cadd>Ajouter</button></div>
    <div class="actions"><button data-fermer>Fermer</button></div>`);
  }
  async function ajouterCode() {
    try { CODES = await api('POST', '/produits/codes-article', { code: $('#c-code').value, libelle: $('#c-lib').value }); flash('Code ajouté.'); ecranCodes(); }
    catch (e) { flash(e.message, true); }
  }
  async function desactiverCode(code, version) {
    if (!confirm('Désactiver le code ' + code + ' ? Il restera dans la liste (rien n\'est supprimé).')) return;
    try { await api('DELETE', '/produits/codes-article/' + encodeURIComponent(code)); await charger(); ecranCodes(); }
    catch (e) { flash(e.message, true); }
  }

  // ---------------------------------------------------------------- coûts & tarifs
  function ecranCouts() {
    const d = TARIFS_DETAIL;
    dlg(`<h3>Coûts et tarifs de production (valeurs datées)</h3>
    <h2 style="margin-top:8px">Coûts</h2>
    <table><thead><tr><th>Code</th><th>Libellé</th><th class="n">Valeur</th><th>Unité</th><th>En vigueur le</th><th>Actuel</th></tr></thead><tbody>
    ${(d.couts || []).map((c) => `<tr><td>${esc(c.code)}</td><td>${esc(c.libelle)}</td><td class="n b">${n3(c.valeur)}</td><td>${esc(c.unite)}</td><td>${esc(c.en_vigueur_le)}</td><td>${c.en_vigueur ? '<span class="ok b">oui</span>' : ''}</td></tr>`).join('')}</tbody></table>
    <div class="row" style="margin-top:10px">
      <label>Coût<select id="k-code"><option value="cout_minute">Coût minute (DT)</option><option value="perte_matiere">Perte matière (%)</option><option value="marge_defaut">Marge par défaut (%)</option></select></label>
      <label>Valeur (999,999)<input id="k-val" type="text" inputmode="decimal"></label>
      <label>En vigueur le<input id="k-date" type="date"></label><button class="primary sm" data-kadd>Nouvelle valeur datée</button>
    </div>
    <h2 style="margin-top:14px">Tarifs de marquage</h2>
    <table><thead><tr><th>Code</th><th>Libellé</th><th>Unité</th><th class="n">Prix</th><th>En vigueur le</th><th>Actuel</th><th></th></tr></thead><tbody>
    ${(d.tarifs || []).map((t) => `<tr><td>${esc(t.code)}</td><td>${esc(t.libelle)}</td><td>${esc(t.unite)}</td><td class="n b">${n3(t.prix)}</td><td>${esc(t.en_vigueur_le)}</td><td>${t.en_vigueur ? '<span class="ok b">oui</span>' : ''}</td>
      <td><button class="sm" data-tdel="${t.id}" data-tlab="${esc(t.libelle)}" title="Supprimer cette valeur datée">✕</button></td></tr>`).join('') || '<tr><td colspan="7" class="mute">Aucun tarif saisi.</td></tr>'}</tbody></table>
    <div class="row" style="margin-top:10px">
      <label>Libellé<input id="t-lib" placeholder="Ex. : Impression 1 face"></label>
      <label>Unité<select id="t-unite"><option value="par_face">par face</option><option value="par_1000_points">par 1 000 points</option><option value="par_piece">par pièce</option></select></label>
      <label>Prix (999,999)<input id="t-prix" type="text" inputmode="decimal"></label>
      <label>En vigueur le<input id="t-date" type="date"></label><button class="primary sm" data-tadd>Ajouter le tarif</button>
    </div>
    <div class="actions"><button data-fermer>Fermer</button></div>`);
    $('#k-date').value = new Date().toISOString().slice(0, 10);
    $('#t-date').value = new Date().toISOString().slice(0, 10);
  }
  async function ajouterCout() {
    const v = nb($('#k-val').value);
    if (v === null) return flash('Indiquez la valeur du coût (999,999).', true);
    try {
      const r = await api('POST', '/produits/couts', { code: $('#k-code').value, valeur: v, en_vigueur_le: $('#k-date').value });
      majCouts(r); flash('Valeur ajoutée.'); ecranCouts();
    } catch (e) { flash(e.message, true); }
  }
  async function ajouterTarif() {
    const lib = $('#t-lib').value.trim();
    if (!lib) return flash('Indiquez le libellé du tarif (ex. : Impression 1 couleur).', true);
    const prix = nb($('#t-prix').value);
    if (prix === null) return flash('Indiquez le prix du tarif (999,999).', true);
    if (!(prix > 0)) return flash('Le prix du tarif doit être supérieur à 0.', true);
    if (!$('#t-date').value) return flash('Indiquez la date de mise en vigueur.', true);
    const code = lib.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 39);
    try {
      const r = await api('POST', '/produits/tarifs-marquages', { code, libelle: lib, unite: $('#t-unite').value, prix, en_vigueur_le: $('#t-date').value });
      majCouts(r); flash('Tarif ajouté.'); ecranCouts();
    } catch (e) { flash(e.message, true); }
  }
  // 0.21.20 : supprimer une valeur datée (une faute de frappe). Refusé par le serveur si un produit l'utilise.
  async function supprimerTarif(id, libelle) {
    if (!confirm('Supprimer cette valeur du tarif « ' + (libelle || '') + ' » ?\n\nLes autres dates du même tarif restent. '
      + 'Si un produit fini utilise ce tarif, la suppression sera refusée.')) return;
    try { const r = await api('DELETE', '/produits/tarifs-marquages/' + id); majCouts(r); flash('Valeur du tarif supprimée.'); ecranCouts(); }
    catch (e) { flash(e.message, true); }
  }

  // ---------------------------------------------------------------- conversion articles 0.7.0
  async function ecranConversion() {
    let articles = [];
    try { articles = (await api('GET', '/commercial/articles')).filter((a) => a.type === 'produit' && !a.produit_id && a.actif); } catch (_) { /* */ }
    dlg(`<h3>Convertir un article (0.7.0) en produit fini</h3>
    <p class="small mute">L'ancien code reste en alias sur l'article ; les prestations (transport…) ne se convertissent pas.</p>
    <table><thead><tr><th>Code</th><th>Désignation</th><th>Code article PF</th><th>Sexe</th><th></th></tr></thead><tbody>
    ${articles.map((a) => `<tr><td class="b">${esc(a.code)}</td><td>${esc(a.designation)}</td>
      <td><select data-conv-code><option value="">— choisir —</option>${CODES.filter((c) => c.actif).map((c) => `<option value="${esc(c.code)}">${esc(c.code)} — ${esc(c.libelle)}</option>`).join('')}</select></td>
      <td><select data-conv-sexe>${Object.keys(sexeL).map((k) => `<option value="${k}">${k}</option>`).join('')}</select></td>
      <td><button class="sm primary" data-conv="${a.id}">Convertir</button></td></tr>`).join('') || '<tr><td colspan="5" class="mute">Tous les articles produits sont déjà convertis.</td></tr>'}</tbody></table>
    <div class="actions"><button data-fermer>Fermer</button></div>`);
  }
  async function convertir(id) {
    const ligne = document.querySelector(`[data-conv="${id}"]`).closest('tr');
    const code = ligne.querySelector('[data-conv-code]').value, sexe = ligne.querySelector('[data-conv-sexe]').value;
    if (!code) return flash('Choisissez le code article du produit fini.', true);
    try { const f = await api('POST', '/produits/convertir-article', { article_id: Number(id), code_article: code, sexe }); flash('Article converti : ' + f.reference + '.'); fermer(); await charger(); }
    catch (e) { flash(e.message, true); }
  }

  // ---------------------------------------------------------------- événements
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('button,tr[data-open],input[type=checkbox]'); if (!t) return;
    const d = t.dataset;
    try {
      if (d.edit) { const p = fiche(+d.edit); const ref = (await api('GET', '/produits/prochaine-reference/' + p.code_article + '/' + p.sexe)).prochaine; formulaire(p, ref); }
      else if (d.add === 'bom') $('#l-bom').insertAdjacentHTML('beforeend', bomRow());
      else if (d.add === 'gamme') $('#l-gamme').insertAdjacentHTML('beforeend', gammeRow());
      else if (d.add === 'marq') $('#l-marq').insertAdjacentHTML('beforeend', marqRow());
      else if ('del' in d && t.closest('.row')) { t.closest('.row').remove(); calculAuto(); }
      else if (d.calcpri !== undefined) await calculerPri(false);
      else if (d.supprimer !== undefined) await supprimer();
      else if (d.cbcreer !== undefined) await creerCodes();
      else if (d.cbimprimer !== undefined) imprimerCodes();
      else if (d.cbsupprimer !== undefined) await supprimerCodes();
      else if (d.enregistrer !== undefined) await enregistrer();
      else if ('fermer' in d) fermer();
      else if (d.annuler !== undefined) {
        if (!confirm('Annuler ce produit fini ? La référence reste réservée, l\'historique est conservé.')) return;
        try { await api('POST', '/produits/' + $('#dlg').dataset.edit + '/annuler', { version: Number($('#dlg').dataset.version), motif: $('#f-note').value }); flash('Produit annulé.'); fermer(); await charger(); }
        catch (er) { flash(er.message, true); }
      }
      else if (t.id === 'btn-new') { const c = $('#f-code'); const ref = await api('GET', '/produits/prochaine-reference/' + (CODES.find((x) => x.actif)?.code || 'P') + '/H'); formulaire(null, ref.prochaine); }
      else if (t.id === 'btn-codes') ecranCodes();
      else if (t.id === 'btn-couts') ecranCouts();
      else if (t.id === 'btn-conv') ecranConversion();
      // 0.21.19 : un bouton écrit SANS valeur (`data-cadd`) donne dataset.cadd === '' → considéré faux.
      // Ces boutons n'exécutaient donc rien, sans le moindre message. On teste la PRÉSENCE de l'attribut.
      else if (d.cadd !== undefined) ajouterCode();
      else if (d.cdel !== undefined) desactiverCode(d.cdel, d.cver);
      else if (d.kadd !== undefined) ajouterCout();
      else if (d.tadd !== undefined) ajouterTarif();
      else if (d.tdel !== undefined) supprimerTarif(d.tdel, d.tlab);
      else if (d.conv) convertir(d.conv);
    } catch (er) { flash(er.message, true); }
  });
  document.addEventListener('input', (e) => { if (e.target.id === 'q' || e.target.id === 'fetat') afficher(); });
  // 0.18.1 : recalcul du PRI quand la BOM, la gamme, les marquages, la marge ou la source changent
  const declencheCalcul = (e) => {
    const t = e.target; if (!t.closest || !t.closest('#dlg') || !$('#pri-res')) return;
    if (t.closest('#l-bom,#l-gamme,#l-marq') || t.id === 'f-marge' || t.id === 'f-source') calculAuto();
    else if (t.id === 'f-prix' && $('#f-source') && $('#f-source').value !== 'calcule') calculAuto();
  };
  document.addEventListener('input', declencheCalcul);
  document.addEventListener('change', declencheCalcul);
  $('#qui').textContent = 'Chargement…';
  charger().then(() => { $('#qui').textContent = ''; }).catch((e) => { $('#qui').textContent = e.message; });
})();