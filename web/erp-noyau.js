'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LIBELLES_ROLES = {};
let MOI = null, ROLES = [], DROITS = null;

async function api(method, url, body) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(url, opt); } catch (_) { throw Object.assign(new Error('Serveur injoignable : vérifiez la connexion Internet.'), { code: 'reseau' }); }
  // 0.20.0 : route /api absente → certains serveurs renvoient la page HTML (code 200) : on la traite comme un 404
  if (r.ok && /^\/api\//.test(url) && /text\/html/.test(r.headers.get('content-type') || '')) throw Object.assign(new Error('Fonction pas encore disponible sur le serveur.'), { code: 'introuvable_route', statut: 404 });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && url !== '/api/auth/connexion') { MOI = null; afficher('connexion'); }
    if (d.erreur === 'mdp_a_changer') { afficher('mdp'); }
    throw Object.assign(new Error(d.message || 'Erreur ' + r.status), { code: d.erreur, statut: r.status });
  }
  return d;
}

function toast(t, err) { const e = $('#toast'); e.textContent = t; e.className = 'toast' + (err ? ' err' : ''); e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (e.hidden = true), 4200); }
function erreurDans(el, msg) { el.textContent = msg; el.hidden = !msg; }
const date = (v) => v ? new Date(v).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const estAdmin = () => !!DROITS?.super_admin;
const peut = (f, a = 'lire') => !!DROITS && (DROITS.super_admin || (DROITS.droits[f] || []).includes(a));
const lisAudit = () => peut('parametres.audit');
const lisComptes = () => peut('parametres.utilisateurs');
const lisRoles = () => peut('parametres.roles');
const lisParams = () => ['parametres.societe', 'parametres.fiscalite', 'parametres.numerotation'].some((f) => peut(f));

function afficher(vue) {
  if (vue !== 'app' && window.nettoyerRhPaie) window.nettoyerRhPaie();
  for (const v of ['connexion', 'mdp', 'app']) $('#v-' + v).hidden = v !== vue;
  if (vue === 'connexion') { setTimeout(() => $('#c-id').focus(), 0); if (window.viderCadres) viderCadres(); }
  if (vue === 'mdp') { $('#mdp-qui').textContent = MOI ? `Compte : ${MOI.identifiant}` : ''; setTimeout(() => $('#m-actuel').focus(), 0); }
}

/* ---------- Connexion ---------- */
// dans l'application Windows, le lien de téléchargement n'a pas de sens
if (window.erpPoste) $('#lien-appli')?.remove();
$('#f-connexion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#connexion-err'); erreurDans(err, '');
  const identifiant = $('#c-id').value.trim(), mot_de_passe = $('#c-mdp').value;
  if (!identifiant || !mot_de_passe) return erreurDans(err, 'Saisissez l’identifiant et le mot de passe.');
  const b = e.submitter; b.disabled = true;
  try {
    const d = await api('POST', '/api/auth/connexion', { identifiant, mot_de_passe });
    $('#c-mdp').value = ''; MOI = d.utilisateur; await entrer();
  } catch (x) { erreurDans(err, x.message); $('#c-mdp').select(); }
  finally { b.disabled = false; }
});

$('#f-mdp').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#mdp-err'); erreurDans(err, '');
  const actuel = $('#m-actuel').value, nouveau = $('#m-nouveau').value;
  if (nouveau !== $('#m-conf').value) return erreurDans(err, 'Les deux nouveaux mots de passe ne sont pas identiques.');
  try {
    await api('POST', '/api/auth/mot-de-passe', { actuel, nouveau });
    for (const i of ['#m-actuel', '#m-nouveau', '#m-conf']) $(i).value = '';
    MOI.doit_changer_mdp = false; toast('Mot de passe enregistré.'); await entrer();
  } catch (x) { erreurDans(err, x.message); }
});

async function entrer() {
  if (MOI.doit_changer_mdp) return afficher('mdp');
  if (typeof ACC !== 'undefined') { ACC = null; GEST = null; CAT_ERP = null; }
  $('#moi-nom').textContent = MOI.nom_complet;
  DROITS = await api('GET', '/api/droits/moi');
  if (lisComptes()) { try { ROLES = await api('GET', '/api/roles'); } catch (_) { ROLES = []; } }
  for (const r of ROLES) LIBELLES_ROLES[r.code] = r.libelle;
  $('#moi-roles').textContent = MOI.roles.map((c) => LIBELLES_ROLES[c] || c).join(' · ');
  afficher('app'); route();
}

/* ---------- Navigation : voir erp-coquille.js?v=0.22.33 (rail, panneau, routes #module/fonction) ---------- */

/* ---------- Paramètres ---------- */
let PS = {};
async function pageParametres(m) {
  const onglets = [['societe', 'Société', 'parametres.societe'], ['fiscalite', 'Fiscalité', 'parametres.fiscalite'], ['numerotation', 'Numérotation', 'parametres.numerotation'], ['factures', 'Factures', 'parametres.societe']].filter((o) => peut(o[2]));
  let o = location.hash.split('/')[1]; if (!onglets.some((x) => x[0] === o)) o = onglets[0][0];
  m.innerHTML = `<div class="entete"><div><h2>Paramètres</h2><p>Ces informations figurent sur les devis, BL et factures émis par tous les postes.</p></div></div>
    <nav class="onglets">${onglets.map(([k, t]) => `<a href="#parametres/${k}" class="${k === o ? 'on' : ''}">${t}</a>`).join('')}</nav><div id="p-param"><div class="vide">Chargement…</div></div>`;
  try { await ({ societe: ongletSociete, fiscalite: ongletFiscalite, numerotation: ongletNumerotation, factures: ongletFactures })[o]($('#p-param')); }
  catch (x) { $('#p-param').innerHTML = `<div class="vide">${esc(x.message)}</div>`; }
}
async function ongletSociete(el) {
  const s = PS.societe = await api('GET', '/api/parametres/societe');
  const ro = !peut('parametres.societe', 'modifier');
  const f = (k, l, attr = '', aide = '') => `<div class="champ"><label for="s-${k}">${l}</label><input id="s-${k}" name="${k}" value="${esc(s[k])}" ${ro ? 'readonly' : ''} ${attr}>${aide ? `<span class="aide">${aide}</span>` : ''}</div>`;
  el.innerHTML = `<form class="panneau form-pan" id="f-societe" novalidate>
    ${s.a_completer.length ? `<div class="msg info">À compléter avant les premières factures : <b>${s.a_completer.map(esc).join(', ')}</b>.</div>` : '<div class="msg ok">Toutes les informations nécessaires aux factures sont renseignées.</div>'}
    <div class="msg err" hidden role="alert"></div>
    <div class="logo-zone">${s.logo ? `<img src="${esc(s.logo)}" alt="Logo de la société">` : '<div class="vide-logo">Pas de logo</div>'}
      <div><b>Logo</b><div class="mute small">PNG, JPEG ou WebP, 500 Ko maximum. Imprimé en haut des documents.</div>
      ${ro ? '' : `<div class="row" style="margin-top:8px;gap:6px"><label class="btn ghost sm" style="cursor:pointer">Choisir une image<input type="file" accept="image/png,image/jpeg,image/webp" id="s-logo-f" hidden></label>${s.logo ? '<button type="button" class="btn ghost sm" data-act="logo-retirer">Retirer</button>' : ''}</div>`}</div></div>
    <div class="grille2">${f('nom', 'Raison sociale', 'maxlength="120"')}${f('mf', 'Matricule fiscal', 'maxlength="40"')}
      ${f('adresse', 'Adresse', 'maxlength="200"')}${f('ville', 'Code postal et ville', 'maxlength="80"')}
      ${f('telephone', 'Téléphone', 'maxlength="40"')}${f('email', 'E-mail', 'type="email" maxlength="120"')}
      ${f('web', 'Site web', 'maxlength="120"')}${f('rc', 'Registre de commerce (RC)', 'maxlength="40"')}
      ${f('banque', 'Banque', 'maxlength="80"')}${f('rib', 'RIB', 'maxlength="30" inputmode="numeric"', '20 chiffres, les espaces sont retirés.')}</div>
    <div class="champ"><label for="s-mentions">Mentions légales en pied de document</label><textarea id="s-mentions" name="mentions" rows="3" maxlength="1000" ${ro ? 'readonly' : ''} style="width:100%;border:1px solid var(--rule);border-radius:10px;padding:10px 12px">${esc(s.mentions)}</textarea>
      <span class="aide">À reprendre des modèles validés par votre comptable : aucune mention n’est ajoutée automatiquement.</span></div>
    ${ro ? '<p class="mute small">Lecture seule.</p>' : '<div class="row" style="justify-content:flex-end"><button class="btn" style="flex:none">Enregistrer</button></div>'}</form>`;
  if (ro) return;
  const form = $('#f-societe');
  $('#s-logo-f').onchange = (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 500 * 1024) return toast('Image trop lourde : 500 Ko maximum.', true);
    const r = new FileReader(); r.onload = () => { PS.logo = r.result; form.querySelector('.logo-zone img, .logo-zone .vide-logo').outerHTML = `<img src="${r.result}" alt="Logo de la société">`; toast('Logo prêt : cliquez sur Enregistrer.'); }; r.readAsDataURL(file);
  };
  PS.logo = undefined;
  form.onsubmit = async (e) => {
    e.preventDefault(); const err = $('.msg.err', form); erreurDans(err, '');
    const body = { version: s.version };
    for (const k of ['nom', 'adresse', 'ville', 'telephone', 'email', 'web', 'mf', 'rc', 'banque', 'rib', 'mentions']) body[k] = form[k].value;
    if (PS.logo !== undefined) body.logo = PS.logo;
    try { await api('PUT', '/api/parametres/societe', body); toast('Informations de la société enregistrées.'); ongletSociete(el); }
    catch (x) { erreurDans(err, x.message); err.scrollIntoView({ block: 'nearest' }); }
  };
}
const dateFr = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('fr-FR') : '—';
async function ongletFiscalite(el) {
  const L = await api('GET', '/api/parametres/fiscalite');
  const ro = !peut('parametres.fiscalite', 'modifier');
  const codes = [...new Set(L.map((x) => x.code))];
  const fmt = (x) => x.unite === '%' ? `${String(x.valeur).replace('.', ',')} %` : `${x.valeur.toFixed(3).replace('.', ',')} DT`;
  el.innerHTML = `<div class="msg info">Un taux ne s’écrase jamais : on ajoute une nouvelle valeur avec sa date d’effet. Chaque document utilise la valeur en vigueur à sa date.
      <b>Les valeurs actuelles viennent de l’application 3.3.0 : faites-les confirmer par votre comptable</b>, ainsi que les autres taux (TVA réduites, retenue à la source).</div>
    ${ro ? '' : '<div class="row" style="justify-content:flex-end;margin-bottom:12px"><button class="btn" style="flex:none" data-act="fisc-ajout">+ Nouvelle valeur datée</button></div>'}
    <div class="panneau"><table><thead><tr><th>Taux</th><th>Valeur</th><th>En vigueur le</th><th>État</th><th class="masque-mobile">Commentaire</th><th></th></tr></thead><tbody>
    ${codes.map((c) => L.filter((x) => x.code === c).map((x, i) => `<tr><td>${i ? '' : `<b>${esc(x.libelle)}</b><div class="mono small mute">${esc(x.code)}</div>`}</td>
      <td class="mono">${fmt(x)}</td><td class="small">${dateFr(x.en_vigueur_le)}</td>
      <td>${x.en_vigueur ? '<span class="badge vig">En vigueur</span>' : x.a_venir ? '<span class="badge fut">À venir</span>' : '<span class="badge anc">Ancienne</span>'}</td>
      <td class="small mute masque-mobile">${esc(x.commentaire)}${x.cree_par ? ` · ${esc(x.cree_par)}` : ''}</td>
      <td>${!ro && x.a_venir ? `<button class="btn ghost sm" data-act="fisc-retirer" data-id="${x.id}">Retirer</button>` : ''}</td></tr>`).join('')).join('')}</tbody></table></div>`;
  PS.fisc = L;
}
// 0.13.0 : Paramètres › Factures — réglages de facturation de l'administrateur
async function ongletFactures(el) {
  const f = PS.factures = await api('GET', '/api/parametres/factures');
  const ro = !peut('parametres.societe', 'modifier');
  el.innerHTML = `<div class="panneau" style="padding:16px 18px">
    <label style="display:flex;gap:14px;align-items:flex-start;cursor:${ro ? 'default' : 'pointer'}">
      <input type="checkbox" id="pf-multibl" style="width:22px;height:22px;margin-top:2px" ${f.multi_bl ? 'checked' : ''} ${ro ? 'disabled' : ''}>
      <span><b>Facturation multi-BL</b> — <span class="${f.multi_bl ? 'vert' : 'rouge'}" id="pf-etat">${f.multi_bl ? 'activée' : 'désactivée'}</span><br>
      <span class="mute small">Activée : une facture peut regrouper plusieurs bons de livraison d’un même client (bouton « Facturer des BL » dans Commercial › Factures) ; les lignes sont groupées par BL, avec les références des BL, des commandes et des BC client, et un récapitulatif.<br>
      Désactivée : une facture reprend un seul BL (fonctionnement d’avant). Les factures déjà émises ne changent pas.</span>
      ${f.maj_par ? `<br><span class="mute small">Dernière modification : ${esc(f.maj_par)} · ${jour(f.maj_le)}</span>` : ''}</span></label>
    ${ro ? '<p class="mute small" style="margin-top:10px">Réservé à l’administrateur (droit Paramètres › Société › modifier).</p>' : ''}</div>`;
  const cb = $('#pf-multibl', el);
  if (cb && !ro) cb.addEventListener('change', async () => {
    try { PS.factures = await api('PUT', '/api/parametres/factures', { multi_bl: cb.checked }); toast(`Facturation multi-BL ${cb.checked ? 'activée' : 'désactivée'}.`); if (typeof versCadres === 'function') versCadres({ type: 'rafraichir' }); ongletFactures(el); }
    catch (x) { cb.checked = !cb.checked; toast(x.message, true); }
  });
}
async function ongletNumerotation(el) {
  const L = PS.num = await api('GET', '/api/parametres/numerotation');
  const ro = !peut('parametres.numerotation', 'modifier');
  const an = new Date().getFullYear();
  el.innerHTML = `<div class="msg info">Les numéros officiels sont attribués par le serveur, au moment de la validation du document : <b>jamais de doublon ni de trou</b>, même si plusieurs postes valident en même temps. Les compteurs ne se modifient pas ; ils repartent à 1 chaque 1er janvier.</div>
    <div class="panneau"><table><thead><tr><th>Document</th><th>Préfixe</th><th>Chiffres</th><th>Dernier numéro ${an}</th><th>Prochain numéro</th><th></th></tr></thead><tbody>
    ${L.map((x) => `<tr data-type="${x.type}"><td><b>${esc(x.libelle)}</b></td>
      <td>${ro ? `<span class="mono">${esc(x.prefixe)}</span>` : `<input class="court" name="prefixe" value="${esc(x.prefixe)}" maxlength="6" aria-label="Préfixe ${esc(x.libelle)}">`}</td>
      <td>${ro ? x.chiffres : `<select class="court" name="chiffres" aria-label="Chiffres ${esc(x.libelle)}">${[3, 4, 5, 6].map((n) => `<option ${n === x.chiffres ? 'selected' : ''}>${n}</option>`).join('')}</select>`}</td>
      <td class="mono">${x.dernier || '—'}</td><td class="num-ex">${esc(x.prochain)}</td>
      <td>${ro ? '' : `<button class="btn ghost sm" data-act="num-enr" data-type="${x.type}">Enregistrer</button>`}</td></tr>`).join('')}</tbody></table></div>`;
}

/* ---------- Comptes ---------- */
let COMPTES = [];
async function pageComptes(m) {
  m.innerHTML = `<div class="entete"><div><h2>Comptes</h2><p>Chaque personne a son propre compte. Désactivez un compte au lieu de le partager.</p></div>
    <span class="spacer"></span>${estAdmin() ? '<button class="btn" data-act="nouveau">+ Nouveau compte</button>' : ''}</div>
    <div class="panneau"><div class="vide">Chargement…</div></div>`;
  try { COMPTES = await api('GET', '/api/utilisateurs'); } catch (x) { $('.panneau', m).innerHTML = `<div class="vide">${esc(x.message)}</div>`; return; }
  $('.panneau', m).innerHTML = COMPTES.length ? `<table><thead><tr><th>Nom</th><th>Identifiant</th><th class="masque-mobile">Rôles</th><th>État</th><th class="masque-mobile">Dernière connexion</th><th></th></tr></thead><tbody>
    ${COMPTES.map((u) => `<tr><td><b>${esc(u.nom_complet)}</b>${u.email ? `<div class="mute small">${esc(u.email)}</div>` : ''}</td>
      <td class="mono small">${esc(u.identifiant)}</td>
      <td class="masque-mobile">${u.roles.map((r) => `<span class="etiq">${esc(LIBELLES_ROLES[r] || r)}</span>`).join('')}</td>
      <td>${!u.actif ? '<span class="etat inactif">Désactivé</span>' : u.verrouille ? '<span class="etat verrou">Verrouillé</span>' : u.doit_changer_mdp ? '<span class="etat provisoire">Mot de passe provisoire</span>' : '<span class="etat actif">Actif</span>'}</td>
      <td class="masque-mobile small mute">${date(u.derniere_connexion)}</td>
      <td>${estAdmin() ? `<div class="actions"><button class="btn ghost sm" data-act="modifier" data-id="${u.id}">Modifier</button>
        ${u.verrouille ? `<button class="btn ghost sm" data-act="deverrouiller" data-id="${u.id}">Déverrouiller</button>` : ''}
        <button class="btn ghost sm" data-act="reinit" data-id="${u.id}">Nouveau mot de passe</button></div>` : ''}</td></tr>`).join('')}
    </tbody></table>` : '<div class="vide">Aucun compte.</div>';
}

function choixRoles(coches = []) {
  return `<div class="roles-choix">${ROLES.slice().sort((a, b) => (b.systeme - a.systeme) || a.id - b.id).map((r) => `<label title="${esc(r.description)}"><input type="checkbox" name="roles" value="${r.code}" ${coches.includes(r.code) ? 'checked' : ''}><span><b>${esc(r.libelle)}</b><br><span class="mute small">${esc(r.description)}</span></span></label>`).join('')}</div>`;
}

function fenetre(html, onValider) {
  // formulaire neuf à chaque ouverture : les écouteurs de la fenêtre précédente ne s'accumulent pas
  const d = $('#fen'), f0 = $('#fen-form'), f = f0.cloneNode(false); f0.replaceWith(f);
  f.innerHTML = html;
  f.onsubmit = async (e) => {
    if (e.submitter?.value === 'annuler') return;
    e.preventDefault();
    const err = $('.msg.err', f); if (err) erreurDans(err, '');
    try { const ferme = await onValider(f); if (ferme !== false) d.close(); }
    catch (x) { if (err) erreurDans(err, x.message); else toast(x.message, true); }
  };
  d.showModal();
  setTimeout(() => $('input:not([type=checkbox])', f)?.focus(), 0);
}

function montrerSecret(titre, identifiant, secret) {
  fenetre(`<h3>${esc(titre)}</h3>
    <p>Transmettez ce mot de passe provisoire à la personne, de vive voix ou sur papier. <b>Il ne sera plus affiché.</b></p>
    <p class="mute small">Identifiant : <span class="mono">${esc(identifiant)}</span></p>
    <div class="secret">${esc(secret)}</div>
    <p class="mute small">À la première connexion, il faudra choisir un nouveau mot de passe.</p>
    <div class="pied"><button class="btn ghost" type="button" data-act="copier">Copier</button><button class="btn" value="ok">C’est noté</button></div>`, () => true);
  $('#fen-form').querySelector('[data-act=copier]').onclick = () => navigator.clipboard?.writeText(secret).then(() => toast('Copié.'), () => toast('Copie impossible : notez-le à la main.', true));
}

const lireRoles = (f) => [...f.querySelectorAll('input[name=roles]:checked')].map((x) => x.value);

function nouveauCompte() {
  fenetre(`<h3>Nouveau compte</h3><div class="msg err" hidden role="alert"></div>
    <div class="champ"><label for="n-nom">Nom complet</label><input id="n-nom" name="nom" required maxlength="120"></div>
    <div class="champ"><label for="n-id">Identifiant de connexion</label><input id="n-id" name="id" required maxlength="40" autocapitalize="none" spellcheck="false" placeholder="prenom.nom">
      <span class="aide">Minuscules sans accent, chiffres, point ou tiret.</span></div>
    <div class="champ"><label for="n-mail">E-mail (facultatif)</label><input id="n-mail" name="mail" type="email" maxlength="200"></div>
    <div class="champ"><label>Rôles</label>${choixRoles()}</div>
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Créer le compte</button></div>`, async (f) => {
    const d = await api('POST', '/api/utilisateurs', { identifiant: f.id.value.trim(), nom_complet: f.nom.value.trim(), email: f.mail.value.trim() || null, roles: lireRoles(f) });
    $('#fen').close(); route(); montrerSecret('Compte créé', d.utilisateur.identifiant, d.mot_de_passe_provisoire); return false;
  });
  const f = $('#fen-form');
  f.nom.addEventListener('input', () => { if (!f.id.dataset.touche) f.id.value = f.nom.value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '').slice(0, 40); });
  f.id.addEventListener('input', () => (f.id.dataset.touche = '1'));
}

function modifierCompte(id) {
  const u = COMPTES.find((x) => x.id === id); if (!u) return;
  const soi = u.id === MOI.id;
  fenetre(`<h3>Modifier · <span class="mono" style="font-size:15px">${esc(u.identifiant)}</span></h3><div class="msg err" hidden role="alert"></div>
    <div class="champ"><label for="e-nom">Nom complet</label><input id="e-nom" name="nom" value="${esc(u.nom_complet)}" required maxlength="120"></div>
    <div class="champ"><label for="e-mail">E-mail (facultatif)</label><input id="e-mail" name="mail" type="email" value="${esc(u.email || '')}" maxlength="200"></div>
    <div class="champ"><label>Rôles</label>${choixRoles(u.roles)}</div>
    <div class="pied">${soi ? '' : u.actif ? '<button class="btn danger" type="button" data-act="basculer">Désactiver le compte</button>' : '<button class="btn ghost" type="button" data-act="basculer">Réactiver le compte</button>'}
      <span class="spacer"></span><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Enregistrer</button></div>`, async (f) => {
    await api('PATCH', '/api/utilisateurs/' + u.id, { version: u.version, nom_complet: f.nom.value.trim(), email: f.mail.value.trim() || null, roles: lireRoles(f) });
    toast('Compte enregistré.'); route();
  });
  const b = $('#fen-form [data-act=basculer]');
  if (b) b.onclick = async () => {
    if (u.actif && !confirm(`Désactiver le compte de ${u.nom_complet} ? Ses sessions ouvertes seront fermées immédiatement.`)) return;
    try { await api('PATCH', '/api/utilisateurs/' + u.id, { version: u.version, actif: !u.actif }); $('#fen').close(); toast(u.actif ? 'Compte désactivé.' : 'Compte réactivé.'); route(); }
    catch (x) { erreurDans($('#fen-form .msg.err'), x.message); }
  };
}

/* ---------- Journal ---------- */
const ACTIONS = {
  connexion: 'Connexion', deconnexion: 'Déconnexion', connexion_refusee: 'Connexion refusée', compte_verrouille: 'Compte verrouillé',
  mdp_change: 'Mot de passe changé', mdp_change_refuse: 'Changement de mot de passe refusé', mdp_reinitialise: 'Mot de passe réinitialisé',
  utilisateur_cree: 'Compte créé', utilisateur_modifie: 'Compte modifié', utilisateur_desactive: 'Compte désactivé', utilisateur_reactive: 'Compte réactivé',
  utilisateur_deverrouille: 'Compte déverrouillé', role_cree: 'Rôle créé', role_modifie: 'Droits modifiés', role_supprime: 'Rôle supprimé', role_reinitialise: 'Rôle remis par défaut', societe_modifiee: 'Société modifiée', fiscalite_ajoutee: 'Taux ajouté', fiscalite_retiree: 'Taux retiré', numerotation_modifiee: 'Numérotation modifiée', sessions_fermees: 'Sessions fermées', super_admin_cree_console: 'Super admin créé (console serveur)',
};
const MOTIFS = { inconnu: 'identifiant inconnu', mot_de_passe: 'mot de passe incorrect', verrouille: 'compte verrouillé', desactive: 'compte désactivé', actuel_incorrect: 'mot de passe actuel incorrect' };
function resumeAudit(l) {
  const d = l.details || {};
  if (d.motif) return (MOTIFS[d.motif] || d.motif) + (d.identifiant ? ` · « ${d.identifiant} »` : '') + (d.echecs ? ` · ${d.echecs === 1 ? '1re' : d.echecs + 'e'} erreur` : '');
  if (l.action === 'utilisateur_modifie' && l.avant && l.apres) {
    const c = [];
    if (l.avant.nom_complet !== l.apres.nom_complet) c.push(`nom : ${l.avant.nom_complet} → ${l.apres.nom_complet}`);
    if ((l.avant.email || '') !== (l.apres.email || '')) c.push(`e-mail : ${l.avant.email || '—'} → ${l.apres.email || '—'}`);
    if (l.avant.roles.join() !== l.apres.roles.join()) c.push(`rôles : ${l.avant.roles.map((r) => LIBELLES_ROLES[r] || r).join(', ')} → ${l.apres.roles.map((r) => LIBELLES_ROLES[r] || r).join(', ')}`);
    return c.join(' · ') || 'aucun changement';
  }
  if (l.action === 'utilisateur_cree' && l.apres) return `${l.apres.nom_complet} · ${l.apres.roles.map((r) => LIBELLES_ROLES[r] || r).join(', ')}`;
  if (l.entite === 'role') return resumeRole(l);
  if (l.action === 'societe_modifiee' && l.avant && l.apres) return Object.keys(l.apres).filter((k) => !['version', 'maj_le'].includes(k) && JSON.stringify(l.avant[k]) !== JSON.stringify(l.apres[k])).map((k) => k === 'logo' ? 'logo' : `${k} : ${l.avant[k] || '—'} → ${l.apres[k] || '—'}`).join(' · ') || 'aucun changement';
  if (l.action === 'fiscalite_ajoutee' && l.apres) return `${l.apres.libelle} : ${l.apres.valeur} ${l.apres.unite} au ${dateFr(l.apres.en_vigueur_le)}`;
  if (l.action === 'numerotation_modifiee' && l.avant) return `${l.entite_id} : ${l.avant.prefixe}/${l.avant.chiffres} → ${l.apres.prefixe}/${l.apres.chiffres}`;
  if (d.nombre != null) return `${d.nombre} session(s)`;
  return '';
}
let JOURNAL = { lignes: [], suite: null, filtres: {} };
async function pageJournal(m, plus) {
  if (!plus) {
    JOURNAL = { lignes: [], suite: null, filtres: JOURNAL.filtres };
    m.innerHTML = `<div class="entete"><div><h2>Journal</h2><p>Chaque action est enregistrée et ne peut être ni modifiée ni effacée.</p></div></div>
      <form class="filtres" id="f-journal"><div class="champ"><label for="j-action">Action</label><select id="j-action"><option value="">Toutes</option>
        ${Object.entries(ACTIONS).map(([k, v]) => `<option value="${k}" ${JOURNAL.filtres.action === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="champ"><label for="j-jour">Depuis le</label><input id="j-jour" type="date" value="${esc(JOURNAL.filtres.jour || '')}"></div>
        <button class="btn ghost">Filtrer</button></form>
      <div class="panneau" id="p-journal"><div class="vide">Chargement…</div></div>`;
    $('#f-journal').onsubmit = (e) => { e.preventDefault(); JOURNAL.filtres = { action: $('#j-action').value, jour: $('#j-jour').value }; pageJournal(m); };
  }
  const q = new URLSearchParams({ limite: 100 });
  if (JOURNAL.filtres.action) q.set('action', JOURNAL.filtres.action);
  if (JOURNAL.filtres.jour) q.set('depuis', new Date(JOURNAL.filtres.jour + 'T00:00:00').toISOString());
  if (plus && JOURNAL.suite) q.set('avant_id', JOURNAL.suite);
  let d;
  try { d = await api('GET', '/api/audit?' + q); } catch (x) { $('#p-journal').innerHTML = `<div class="vide">${esc(x.message)}</div>`; return; }
  JOURNAL.lignes.push(...d.lignes); JOURNAL.suite = d.suite;
  $('#p-journal').innerHTML = JOURNAL.lignes.length ? `<table><thead><tr><th>Date</th><th>Qui</th><th>Action</th><th class="masque-mobile">Détail</th><th class="masque-mobile">Poste · IP</th></tr></thead><tbody>
    ${JOURNAL.lignes.map((l) => `<tr><td class="small mono">${date(l.horodatage)}</td><td class="mono small">${esc(l.identifiant || '—')}</td>
      <td>${esc(ACTIONS[l.action] || l.action)}</td><td class="detail masque-mobile">${esc(resumeAudit(l))}</td>
      <td class="small mute masque-mobile">${esc([l.poste, l.ip].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}</tbody></table>
    ${JOURNAL.suite ? '<div class="vide"><button class="btn ghost sm" data-act="journal-plus">Afficher plus</button></div>' : ''}` : '<div class="vide">Aucune action ne correspond.</div>';
}

/* ---------- Rôles et droits ---------- */
let CAT = null, RS = { liste: [], id: null, role: null, brouillon: null, modifie: false };
const ABR = { lire: 'Lire', creer: 'Créer', modifier: 'Modifier', valider: 'Valider', annuler: 'Annuler', supprimer: 'Suppr. brouillon', exporter: 'Exporter' };
function resumeRole(l) {
  const lib = (l.apres || l.avant)?.libelle || '';
  if (l.action !== 'role_modifie' || !l.avant || !l.apres || typeof l.avant.droits !== 'object') return lib;
  const paires = (d) => new Set(Object.entries(d || {}).flatMap(([f, a]) => a.map((x) => f + '/' + x)));
  const av = paires(l.avant.droits), ap = paires(l.apres.droits);
  const plus = [...ap].filter((x) => !av.has(x)).length, moins = [...av].filter((x) => !ap.has(x)).length;
  const vp = l.apres.visibilites.filter((x) => !l.avant.visibilites.includes(x)), vm = l.avant.visibilites.filter((x) => !l.apres.visibilites.includes(x));
  return [lib, plus && `+${plus} droit(s)`, moins && `−${moins} droit(s)`, vp.length && `voit : ${vp.join(', ')}`, vm.length && `ne voit plus : ${vm.join(', ')}`].filter(Boolean).join(' · ');
}
async function pageRoles(m, garder) {
  if (!CAT) CAT = await api('GET', '/api/droits/catalogue');
  RS.liste = await api('GET', '/api/roles');
  if (!garder || !RS.liste.some((r) => r.id === RS.id)) RS.id = (RS.liste.find((r) => r.code !== 'super_admin') || RS.liste[0]).id;
  m.innerHTML = `<div class="entete"><div><h2>Rôles et droits</h2><p>${estAdmin() ? 'Cochez ce que chaque rôle peut faire. Un nouveau rôle démarre sans aucun droit.' : 'Lecture seule : seul le Super administrateur modifie les droits.'}</p></div>
    <span class="spacer"></span>${estAdmin() ? '<button class="btn" data-act="role-nouveau">+ Nouveau rôle</button>' : ''}</div>
    <div class="roles-page"><nav class="liste-roles" id="liste-roles"></nav><div id="detail-role"></div></div>`;
  dessinerListeRoles(); await ouvrirRole(RS.id);
}
function dessinerListeRoles() {
  const b = (r) => `<button class="${r.id === RS.id ? 'on' : ''}" data-act="role-ouvrir" data-id="${r.id}"><b>${esc(r.libelle)}</b><span>${r.nb_utilisateurs} compte${r.nb_utilisateurs > 1 ? 's' : ''} actif${r.nb_utilisateurs > 1 ? 's' : ''}</span></button>`;
  const f = RS.liste.filter((r) => r.systeme), p = RS.liste.filter((r) => !r.systeme);
  $('#liste-roles').innerHTML = `<h4>Rôles fournis</h4>${f.map(b).join('')}${p.length ? `<h4>Rôles personnalisés</h4>${p.map(b).join('')}` : ''}`;
}
async function ouvrirRole(id) {
  if (RS.modifie && !confirm('Des changements ne sont pas enregistrés. Les abandonner ?')) return;
  RS.id = id; RS.role = await api('GET', '/api/roles/' + id); RS.modifie = false;
  RS.brouillon = RS.role.droits === 'tout' ? null : { droits: structuredClone(RS.role.droits), visibilites: RS.role.visibilites.slice() };
  dessinerListeRoles(); dessinerRole();
}
const modifiable = () => estAdmin() && RS.role.code !== 'super_admin';
function dessinerRole() {
  const r = RS.role, el = $('#detail-role'), tout = r.code === 'super_admin', ro = !modifiable();
  const coche = (f, a) => tout || (RS.brouillon.droits[f] || []).includes(a);
  const lignes = CAT.modules.map((mo) => `<tr class="mod"><td colspan="${CAT.actions.length + 1}"><span class="num">${String(mo.numero).padStart(2, '0')}</span>${esc(mo.libelle)}
      ${ro ? '' : `<button type="button" data-act="mod-lecture" data-mod="${mo.code}">Lecture seule</button><button type="button" data-act="mod-tout" data-mod="${mo.code}">Tout</button><button type="button" data-act="mod-rien" data-mod="${mo.code}">Aucun</button>`}</td></tr>
    ${mo.fonctions.map((f) => `<tr><td class="f">${esc(f.libelle)}</td>${CAT.actions.map((a) => f.actions.includes(a.code)
      ? `<td class="c"><input class="case" type="checkbox" data-f="${f.code}" data-a="${a.code}" aria-label="${esc(f.libelle)} : ${esc(a.libelle)}" ${coche(f.code, a.code) ? 'checked' : ''} ${ro ? 'disabled' : ''}></td>`
      : '<td class="c na" aria-hidden="true">·</td>').join('')}</tr>`).join('')}`).join('');
  const vis = CAT.visibilites.map((v) => `<label><input class="case" type="checkbox" data-vis="${v.code}" ${tout || RS.brouillon.visibilites.includes(v.code) ? 'checked' : ''} ${ro ? 'disabled' : ''}>
    <span><b>${esc(v.libelle)}</b><br><span class="mute small">${esc(v.description)}</span></span></label>`).join('');
  el.innerHTML = `<div class="panneau">
    <div style="padding:16px 14px 6px;display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap"><div style="flex:1;min-width:220px"><h3 style="font-size:20px">${esc(r.libelle)}</h3>
      <p class="mute small" style="margin:4px 0 0">${esc(r.description || '')}${r.systeme ? '' : ' · rôle personnalisé'}</p></div>
      ${modifiable() && r.systeme ? '<button class="btn ghost sm" data-act="role-defaut">Revenir au cahier des charges</button>' : ''}
      ${modifiable() && !r.systeme ? '<button class="btn ghost sm" data-act="role-renommer">Renommer</button><button class="btn danger sm" data-act="role-supprimer">Supprimer</button>' : ''}</div>
    ${tout ? '<div class="msg info" style="margin:8px 14px">Le Super administrateur a tous les droits, par construction. Ce rôle ne se règle pas.</div>' : ''}
    <div class="section-t">Ce que le rôle voit</div><p>Sans ces cases, le serveur retire les montants avant de les envoyer : le poste ne les reçoit jamais.</p>
    <div class="vis">${vis}</div>
    <div class="section-t">Ce que le rôle peut faire</div><p>« Lire » est coché automatiquement dès qu’une autre action l’est. Un point (·) = action sans objet pour cette fonction.</p>
    <div style="overflow-x:auto;margin-top:10px"><table class="matrice"><thead><tr><th>Fonction</th>${CAT.actions.map((a) => `<th class="act">${ABR[a.code] || esc(a.libelle)}</th>`).join('')}</tr></thead><tbody>${lignes}</tbody></table></div>
    ${modifiable() ? `<div class="barre"><span class="modifie" id="etat-role" ${RS.modifie ? '' : 'hidden'}>Changements non enregistrés</span><span class="spacer"></span>
      <button class="btn ghost" data-act="role-annuler" ${RS.modifie ? '' : 'disabled'}>Annuler</button><button class="btn" data-act="role-enregistrer" ${RS.modifie ? '' : 'disabled'}>Enregistrer les droits</button></div>` : ''}</div>`;
}
function marquerModifie() {
  RS.modifie = true; $('#etat-role').hidden = false;
  for (const b of document.querySelectorAll('[data-act=role-annuler],[data-act=role-enregistrer]')) b.disabled = false;
}
document.addEventListener('change', (e) => {
  const c = e.target; if (!c.classList?.contains('case') || !RS.brouillon || !modifiable()) return;
  if (c.dataset.vis) {
    const v = RS.brouillon.visibilites; const i = v.indexOf(c.dataset.vis);
    if (c.checked && i < 0) v.push(c.dataset.vis); if (!c.checked && i >= 0) v.splice(i, 1);
  } else {
    const f = c.dataset.f, a = c.dataset.a, d = RS.brouillon.droits; let l = d[f] || [];
    if (c.checked) { l = [...new Set([...l, a, 'lire'])]; } else if (a === 'lire') { l = []; } else { l = l.filter((x) => x !== a); }
    if (l.length) d[f] = l; else delete d[f];
    for (const x of document.querySelectorAll(`.case[data-f="${f}"]`)) x.checked = (d[f] || []).includes(x.dataset.a);
  }
  marquerModifie();
});
function reglerModule(mod, mode) {
  const mo = CAT.modules.find((x) => x.code === mod);
  for (const f of mo.fonctions) {
    if (mode === 'rien') delete RS.brouillon.droits[f.code];
    else RS.brouillon.droits[f.code] = mode === 'tout' ? f.actions.slice() : ['lire'];
  }
  dessinerRole(); marquerModifie();
}

/* ---------- Actions ---------- */
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = +b.dataset.id;
  const u = COMPTES.find((x) => x.id === id);
  switch (b.dataset.act) {
    case 'deconnexion':
      try { await api('POST', '/api/auth/deconnexion'); } catch (_) { /* déjà déconnecté */ }
      MOI = null; DROITS = null; CAT = null; COMPTES = []; history.replaceState(null, '', '/'); afficher('connexion'); break;
    case 'mon-mdp':
      fenetre(`<h3>Changer mon mot de passe</h3><div class="msg err" hidden role="alert"></div>
        <div class="champ"><label for="p-a">Mot de passe actuel</label><input id="p-a" name="a" type="password" autocomplete="current-password" required></div>
        <div class="champ"><label for="p-n">Nouveau mot de passe</label><input id="p-n" name="n" type="password" autocomplete="new-password" required>
          <span class="aide">Au moins 10 caractères, 3 types de caractères, ou une phrase de 16 caractères.</span></div>
        <div class="champ"><label for="p-c">Confirmer</label><input id="p-c" name="c" type="password" autocomplete="new-password" required></div>
        <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Enregistrer</button></div>`, async (f) => {
        if (f.n.value !== f.c.value) throw new Error('Les deux nouveaux mots de passe ne sont pas identiques.');
        await api('POST', '/api/auth/mot-de-passe', { actuel: f.a.value, nouveau: f.n.value });
        toast('Mot de passe changé. Vos autres sessions ont été fermées.');
      }); break;
    case 'nouveau': nouveauCompte(); break;
    case 'modifier': modifierCompte(id); break;
    case 'deverrouiller':
      try { await api('POST', `/api/utilisateurs/${id}/deverrouiller`); toast('Compte déverrouillé.'); route(); } catch (x) { toast(x.message, true); } break;
    case 'reinit':
      if (!u || !confirm(`Donner un nouveau mot de passe provisoire à ${u.nom_complet} ? L’ancien ne fonctionnera plus et ses sessions seront fermées.`)) return;
      try { const d = await api('POST', `/api/utilisateurs/${id}/reinitialiser-mdp`); route(); montrerSecret('Nouveau mot de passe provisoire', d.identifiant, d.mot_de_passe_provisoire); }
      catch (x) { toast(x.message, true); } break;
    case 'journal-plus': pageJournal($('#contenu'), true); break;
    case 'logo-retirer': PS.logo = ''; b.closest('.logo-zone').querySelector('img').outerHTML = '<div class="vide-logo">Pas de logo</div>'; b.remove(); toast('Logo retiré : cliquez sur Enregistrer.'); break;
    case 'num-enr': {
      const tr = b.closest('tr'), x = PS.num.find((n) => n.type === b.dataset.type);
      try { await api('PUT', '/api/parametres/numerotation/' + x.type, { version: x.version, prefixe: tr.querySelector('[name=prefixe]').value, chiffres: +tr.querySelector('[name=chiffres]').value }); toast('Numérotation enregistrée.'); ongletNumerotation($('#p-param')); }
      catch (e2) { toast(e2.message, true); } break;
    }
    case 'fisc-retirer':
      if (!confirm('Retirer cette valeur à venir ?')) return;
      try { await api('DELETE', '/api/parametres/fiscalite/' + id); toast('Valeur retirée.'); ongletFiscalite($('#p-param')); } catch (e2) { toast(e2.message, true); } break;
    case 'fisc-ajout': {
      const codes = [...new Map(PS.fisc.map((x) => [x.code, x])).values()];
      fenetre(`<h3>Nouvelle valeur datée</h3><div class="msg err" hidden role="alert"></div>
        <div class="champ"><label for="fi-code">Taux</label><select id="fi-code" name="code">${codes.map((x) => `<option value="${x.code}">${esc(x.libelle)} (${x.unite})</option>`).join('')}<option value="">Nouveau taux…</option></select></div>
        <div id="fi-nouveau" hidden><div class="grille2"><div class="champ"><label for="fi-lib">Libellé</label><input id="fi-lib" name="lib" maxlength="80" placeholder="Ex. : TVA taux réduit"></div>
          <div class="champ"><label for="fi-unite">Unité</label><select id="fi-unite" name="unite"><option>%</option><option>DT</option></select></div></div>
          <div class="champ"><label for="fi-c">Code interne</label><input id="fi-c" name="c" maxlength="40" placeholder="tva_reduite" autocapitalize="none"></div></div>
        <div class="grille2"><div class="champ"><label for="fi-val">Valeur</label><input id="fi-val" name="val" inputmode="decimal" required></div>
          <div class="champ"><label for="fi-date">En vigueur le</label><input id="fi-date" name="date" type="date" required></div></div>
        <div class="champ"><label for="fi-com">Commentaire (ex. : loi de finances, validé par le comptable)</label><input id="fi-com" name="com" maxlength="300"></div>
        <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Ajouter</button></div>`, async (f) => {
        const nouveau = !f.code.value;
        const val = Number(String(f.val.value).replace(',', '.'));
        if (!Number.isFinite(val)) throw new Error('Saisissez une valeur numérique.');
        if (!f.date.value) throw new Error('Indiquez la date d’entrée en vigueur.');
        const r = await api('POST', '/api/parametres/fiscalite', { code: nouveau ? f.c.value.trim() : f.code.value, ...(nouveau ? { libelle: f.lib.value.trim(), unite: f.unite.value } : {}), valeur: val, en_vigueur_le: f.date.value, commentaire: f.com.value.trim() });
        toast(r.avertissement || 'Valeur ajoutée.'); ongletFiscalite($('#p-param'));
      });
      $('#fi-code').onchange = (e) => { $('#fi-nouveau').hidden = !!e.target.value; };
      break;
    }
    case 'role-ouvrir': ouvrirRole(id); break;
    case 'mod-tout': case 'mod-rien': case 'mod-lecture': reglerModule(b.dataset.mod, b.dataset.act.slice(4)); break;
    case 'role-annuler': RS.modifie = false; ouvrirRole(RS.id); break;
    case 'role-enregistrer':
      try {
        RS.role = await api('PUT', '/api/roles/' + RS.id, { version: RS.role.version, droits: RS.brouillon.droits, visibilites: RS.brouillon.visibilites });
        RS.modifie = false; RS.brouillon = { droits: structuredClone(RS.role.droits), visibilites: RS.role.visibilites.slice() };
        dessinerRole(); toast('Droits enregistrés. Ils s’appliquent dès la prochaine action des comptes concernés.');
      } catch (x) { toast(x.message, true); } break;
    case 'role-defaut':
      if (!confirm(`Remettre « ${RS.role.libelle} » aux droits prévus par le cahier des charges ? Vos réglages sur ce rôle seront perdus.`)) return;
      try { RS.role = await api('POST', `/api/roles/${RS.id}/reinitialiser`); RS.modifie = false; await ouvrirRole(RS.id); toast('Rôle remis aux droits du cahier des charges.'); } catch (x) { toast(x.message, true); } break;
    case 'role-nouveau':
      fenetre(`<h3>Nouveau rôle</h3><div class="msg err" hidden role="alert"></div>
        <div class="champ"><label for="r-lib">Nom du rôle</label><input id="r-lib" name="lib" required maxlength="60" placeholder="Ex. : Chef d’équipe coupe"></div>
        <div class="champ"><label for="r-desc">Description (facultatif)</label><input id="r-desc" name="desc" maxlength="300"></div>
        <div class="champ"><label for="r-copie">Point de départ</label><select id="r-copie" name="copie"><option value="">Aucun droit (recommandé : on coche ensuite)</option>
          ${RS.liste.filter((r) => r.code !== 'super_admin').map((r) => `<option value="${r.id}">Copier « ${esc(r.libelle)} »</option>`).join('')}</select></div>
        <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Créer le rôle</button></div>`, async (f) => {
        const r = await api('POST', '/api/roles', { libelle: f.lib.value.trim(), description: f.desc.value.trim(), ...(f.copie.value ? { copier_de: +f.copie.value } : {}) });
        RS.id = r.id; RS.modifie = false; await pageRoles($('#contenu'), true); ROLES = await api('GET', '/api/roles'); toast('Rôle créé. Cochez maintenant ses droits.');
      }); break;
    case 'role-renommer':
      fenetre(`<h3>Renommer le rôle</h3><div class="msg err" hidden role="alert"></div>
        <div class="champ"><label for="rr-lib">Nom</label><input id="rr-lib" name="lib" value="${esc(RS.role.libelle)}" required maxlength="60"></div>
        <div class="champ"><label for="rr-desc">Description</label><input id="rr-desc" name="desc" value="${esc(RS.role.description || '')}" maxlength="300"></div>
        <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Annuler</button><button class="btn" value="ok">Enregistrer</button></div>`, async (f) => {
        await api('PUT', '/api/roles/' + RS.id, { version: RS.role.version, libelle: f.lib.value.trim(), description: f.desc.value.trim() });
        RS.modifie = false; await pageRoles($('#contenu'), true); toast('Rôle renommé.');
      }); break;
    case 'role-supprimer':
      if (!confirm(`Supprimer le rôle « ${RS.role.libelle} » ?`)) return;
      try { await api('DELETE', '/api/roles/' + RS.id); RS.modifie = false; RS.id = null; await pageRoles($('#contenu')); ROLES = await api('GET', '/api/roles'); toast('Rôle supprimé.'); } catch (x) { toast(x.message, true); } break;
  }
});

/* ---------- Démarrage : session déjà ouverte ? ---------- */
(async () => {
  try { MOI = await api('GET', '/api/auth/moi'); await entrer(); }
  catch (x) { if (x.code === 'reseau') { afficher('connexion'); erreurDans($('#connexion-err'), x.message); } else if (!MOI) afficher('connexion'); }
})();
