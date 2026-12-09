'use strict';
/* Atelier DIGITAL-TEX — PWA tablette (lot 0.12.0). CDC §4.6.4 : liste des OF avec filtres,
   fiche OF avec les 3 parties (Commencer / Valider / Signaler un problème), fiche technique
   plein écran avec zoom, pointage par le responsable, aucun prix (le serveur n'en envoie pas),
   mode hors ligne court (dernière liste + fiches consultées, validations en file d'attente),
   déconnexion automatique après inactivité. */
const API = '';
const INACTIVITE_MS = 15 * 60 * 1000;
const $ = (s, r) => (r || document).querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const qteF = (v) => (+v || 0).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
const jour = (s) => s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—';
const heure = (s) => s ? new Date(s).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—';
const NOM_PARTIE = { 1: 'Coupe', 2: 'Marquage', 3: 'Assemblage et finition' };
const ETAT_PARTIE = { en_attente: ['En attente', 'b-att'], en_cours: ['En cours', 'b-crs'], validee: ['Validée', 'b-ok'], sans_objet: ['Sans objet', 'b-so'] };
const STATUT_OF = { cree: ['Créé', 'b-att'], en_cours: ['En cours', 'b-crs'], termine: ['Terminé', 'b-ok'], annule: ['Annulé', 'b-att'] };

let etat = { jeton: null, moi: null, onglet: (() => { try { return localStorage.getItem('atelier.poste') ? 'poste' : 'of'; } catch { return 'of'; } })(), filtre: 'en_cours', of: null, ouvriers: [], file: [] };

/* ---------------- stockage local (hors ligne) et file d'attente ---------------- */
const lis = (k, def) => { try { return JSON.parse(localStorage.getItem('atelier.' + k)) ?? def; } catch { return def; } };
const ecris = (k, v) => { try { localStorage.setItem('atelier.' + k, JSON.stringify(v)); } catch { /* stockage plein : on ignore */ } };

async function api(methode, chemin, corps, brut) {
  const r = await fetch(API + chemin, {
    method: methode,
    headers: { ...(etat.jeton ? { authorization: 'Bearer ' + etat.jeton } : {}), ...(brut ? {} : { 'content-type': 'application/json' }) },
    body: brut ? corps : (corps ? JSON.stringify(corps) : undefined),
  });
  if (r.status === 401 && etat.jeton) { deconnexion(true); throw new Error('session_expirée'); }
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.message || 'Erreur ' + r.status); e.code = j.erreur; e.statut = r.status; throw e; }
  return j;
}

/* Appel avec reprise : si le réseau est coupé et que la route est une action de production
   (commencer / valider / pointage / signaler), la demande part en file et se rejouera. */
async function apiOuFile(methode, chemin, corps, libelle) {
  try { return await api(methode, chemin, corps); }
  catch (e) {
    if (e.statut === undefined || navigator.onLine === false) {
      etat.file.push({ methode, chemin, corps, libelle, le: new Date().toISOString() });
      ecris('file', etat.file); majBandeau();
      toast(libelle + ' mis en attente — sera envoyé au retour du réseau.');
      return { en_file: true };
    }
    throw e;
  }
}

async function viderFile() {
  if (!etat.file.length || !navigator.onLine || !etat.jeton) return;
  const restant = [];
  for (const a of etat.file) {
    try { await api(a.methode, a.chemin, a.corps); toast(a.libelle + ' envoyé.'); }
    catch (e) { if (e.statut === undefined) restant.push(a); else toast(a.libelle + ' refusé par le serveur : ' + e.message, true); }
  }
  etat.file = restant; ecris('file', etat.file); majBandeau();
}

function majBandeau() {
  const b = $('#horsligne');
  const n = etat.file.length;
  if (b) b.hidden = !navigator.onLine && !n ? true : !(!navigator.onLine || n);
  if (b) b.textContent = !navigator.onLine ? 'Hors ligne — données enregistrées, envoi au retour du réseau.' :
    n ? `${n} action(s) en attente d’envoi…` : '';
}
addEventListener('online', () => { viderFile(); });
addEventListener('offline', majBandeau);

function toast(msg, erreur) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false; t.style.background = erreur ? '#b91c1c' : '';
  clearTimeout(toast._h); toast._h = setTimeout(() => { t.hidden = true; }, 4000);
}

/* ---------------- inactivité : déconnexion automatique (CDC §4.6.4) ---------------- */
let minuteur;
const reveille = () => {
  clearTimeout(minuteur);
  if (etat.jeton) minuteur = setTimeout(() => deconnexion(true), INACTIVITE_MS);
};
['click', 'touchstart', 'keydown'].forEach((ev) => addEventListener(ev, reveille, { passive: true }));

async function deconnexion(auto) {
  try { if (etat.jeton) await api('POST', '/api/auth/deconnexion'); } catch { /* déjà fermée */ }
  clearTimeout(minuteur); minuteur = undefined;
  etat.jeton = null; etat.moi = null; etat.of = null;
  localStorage.removeItem('atelier.jeton');
  dessiner();
  if (auto) toast('Session fermée après inactivité.');
}

/* ---------------- dessin ---------------- */
function dessiner() {
  const a = $('#app');
  if (!etat.jeton) return login(a);
  a.innerHTML = `
    <div class="barre">
      <h1>Atelier</h1>
      <div class="qui">${esc(etat.moi?.nom_complet || '')}</div>
      <button class="quitter" id="quitter">Quitter</button>
    </div>
    <div class="horsligne" id="horsligne" hidden></div>
    <div class="onglets">
      <button id="ong-po" class="${etat.onglet === 'poste' ? 'actif' : ''}">Mon poste</button>
      <button id="ong-of" class="${etat.onglet === 'of' ? 'actif' : ''}">Ordres de fabrication</button>
      <button id="ong-pg" class="${etat.onglet === 'pointage' ? 'actif' : ''}">Pointage</button>
    </div>
    <div class="corps" id="corps"></div>`;
  $('#quitter').onclick = () => deconnexion(false);
  $('#ong-po').onclick = () => { etat.onglet = 'poste'; dessiner(); };
  $('#ong-of').onclick = () => { etat.onglet = 'of'; dessiner(); };
  $('#ong-pg').onclick = () => { etat.onglet = 'pointage'; dessiner(); };
  majBandeau(); viderFile();
  ({ poste: monPoste, of: listeOF, pointage }[etat.onglet] || listeOF)(a.querySelector('#corps'));
}

/* ---------------- connexion : identifiant + PIN (clavier numérique) ---------------- */
function login(a) {
  let saisi = '';
  const dess = () => { $('.pin-ecran').textContent = '•'.repeat(saisi.length) || ' '; };
  a.innerHTML = `<div class="login">
    <h1>Atelier DIGITAL-TEX</h1>
    <p class="sous">Identifiant puis code PIN</p>
    <div class="champ" style="width:240px"><input id="id" autocomplete="username" autocapitalize="none" placeholder="Identifiant" maxlength="60" style="text-align:center"></div>
    <div class="pin-ecran" style="margin-top:12px">&nbsp;</div>
    <div class="pav">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-n="${n}">${n}</button>`).join('')}
      <button class="eff" data-eff="1">✕</button><button data-n="0">0</button><button data-ok="1">OK</button></div>
    <div class="erreur" id="log-err" hidden></div>
    <p class="info" style="margin-top:20px">Aucun prix ni donnée sensible n’apparaît sur la tablette.</p>
  </div>`;
  const err = (m) => { const e = $('#log-err'); e.textContent = m; e.hidden = !m; };
  a.onclick = async (ev) => {
    const b = ev.target.closest('button');
    if (ev.target.id === 'id') return;
    if (!b) return;
    if (b.dataset.n) { if (saisi.length < 8) { saisi += b.dataset.n; dess(); } return; }
    if (b.dataset.eff) { saisi = saisi.slice(0, -1); dess(); return; }
    if (b.dataset.ok) {
      const identifiant = $('#id').value.trim();
      if (!identifiant) return err('Saisissez votre identifiant.');
      if (saisi.length !== 4) return err('Le PIN compte 4 chiffres.');
      b.disabled = true;
      try {
        const r = await fetch('/api/auth/connexion-pin', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifiant, pin: saisi }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { err(j.message || 'Connexion refusée.'); saisi = ''; dess(); b.disabled = false; return; }
        etat.jeton = r.jeton ?? j.jeton; etat.moi = j.utilisateur;
        ecris('jeton', etat.jeton); etat.file = lis('file', []); dessiner();
      } catch { err('Réseau indisponible — réessayez.'); b.disabled = false; }
    }
  };
}

/* ---------------- liste des OF (filtres CDC §4.6.4) ---------------- */
const FILTRES = { en_cours: 'En cours', cree: 'Créés', termine: 'Terminés', tous: 'Tous' };

async function listeOF(z) {
  const cache = lis('of.liste', []);
  if (!navigator.onLine && cache.length) return dessinerListeOF(z, cache, true);
  const L = await api('GET', '/api/prod/of');
  ecris('of.liste', L); dessinerListeOF(z, L, false);
}

function dessinerListeOF(z, L, cache) {
  const q = lis('of.q', '');
  z.innerHTML = `${cache ? '<div class="horsligne" style="margin-bottom:8px">Liste enregistrée sur la tablette (hors ligne).</div>' : ''}
    <div class="filtres">${Object.entries(FILTRES).map(([k, v]) => `<button data-f="${k}" class="${etat.filtre === k ? 'actif' : ''}">${v}</button>`).join('')}</div>
    <div class="champ"><input id="cher" placeholder="Rechercher : n°, client, produit…" value="${esc(q)}"></div>
    <div id="liste"></div>`;
  const dess = () => {
    const c = $('#cher').value.trim().toLowerCase();
    const l = L.filter((o) => (etat.filtre === 'tous' ? true : etat.filtre === 'en_cours' ? o.statut === 'en_cours' || o.statut === 'cree' : o.statut === etat.filtre)
      && (!c || JSON.stringify([o.numero, o.client_nom, o.reference, o.commande_numero]).toLowerCase().includes(c)));
    $('#liste').innerHTML = l.map((o) => `<div class="carte cliq" data-id="${o.id}">
      <div class="numero">${esc(o.numero)} <span class="badge ${(STATUT_OF[o.statut] || ['', 'b-att'])[1]}">${(STATUT_OF[o.statut] || [o.statut])[0]}</span></div>
      <div class="ligne2">${esc(o.reference)} · ${esc(o.client_nom || '—')} · ${qteF(o.pieces)} pièce(s)</div>
      <div class="ligne2">Livraison promise : ${jour(o.date_livraison)} · lancé le ${jour(o.date_lancement)}</div>
      <div class="parts">${(o.parties || []).map((p) => { const e = ETAT_PARTIE[p.etat] || [p.etat, '']; return `<span class="puce ${p.etat}">${NOM_PARTIE[p.partie].split(' ')[0]} ${(e[0] === 'En attente' ? '·' : e[0] === 'En cours' ? '→' : e[0] === 'Validée' ? '✓' : '—')}</span>`; }).join('')}</div>
    </div>`).join('') || '<div class="carte">Aucun OF pour ce filtre.</div>';
  };
  dess();
  $('#cher').oninput = () => { ecris('of.q', $('#cher').value); dess(); };
  z.querySelectorAll('.filtres button').forEach((b) => b.onclick = () => { etat.filtre = b.dataset.f; dessinerListeOF(z, L, cache); });
  $('#liste').onclick = (ev) => { const c = ev.target.closest('[data-id]'); if (!c) return; const o = L.find((x) => x.id === +c.dataset.id); if (o && o.circuit === 'v2') ficheV2(o.id); else ficheOF(+c.dataset.id); };
}

/* ---------------- fiche OF : 3 parties + commencer / valider / signaler ---------------- */
async function ficheOF(id) {
  let of;
  try { of = await api('GET', `/api/prod/of/${id}`); ecris('of.' + id, of); }
  catch { of = lis('of.' + id, null); if (!of) return toast('Fiche non disponible hors ligne.', true); }
  etat.of = of;
  try { etat.ouvriers = await api('GET', '/api/prod/ouvriers'); } catch { etat.ouvriers = lis('ouvriers', []); }
  ecris('ouvriers', etat.ouvriers);
  dessinerFiche();
}

function dessinerFiche() {
  const of = etat.of;
  const prochaine = [1, 2, 3].find((n) => ['en_attente', 'en_cours'].includes(of.parties.find((p) => p.partie === n).etat)
    && of.parties.filter((p) => p.partie < n).every((p) => ['validee', 'sans_objet'].includes(p.etat)));
  const a = $('#app');
  a.innerHTML = `
    <div class="barre">
      <button class="retour" id="ret">‹ Retour</button>
      <h1 style="font-size:17px">${esc(of.numero)}</h1>
      <button class="quitter" id="quitter">Quitter</button>
    </div>
    <div class="horsligne" id="horsligne" hidden></div>
    <div class="corps">
      <div class="entete-of">
        <div class="numero">${esc(of.numero)} <span class="badge ${(STATUT_OF[of.statut] || ['', 'b-att'])[1]}">${(STATUT_OF[of.statut] || [of.statut])[0]}</span>${of.fiche_modifiee ? ' <span class="badge b-crs">fiche modifiée</span>' : ''}</div>
        <div class="grille">
          <div><span class="info">Produit</span><br><b>${esc(of.reference)}</b></div>
          <div><span class="info">Client</span><br><b>${esc(of.client_nom || '—')}</b></div>
          <div><span class="info">Livraison promise</span><br><b>${jour(of.date_livraison)}</b></div>
          <div><span class="info">Pièces</span><br><b>${qteF((of.tailles_couleurs || []).reduce((s, t) => s + t.qte, 0))}</b></div>
        </div>
        <table class="table-qte"><thead><tr><th>Taille</th><th>Couleur</th><th>Quantité</th></tr></thead><tbody>
          ${(of.tailles_couleurs || []).map((t) => `<tr><td>${esc(t.taille || '—')}</td><td>${esc(t.couleur || '—')}</td><td><b>${qteF(t.qte)}</b></td></tr>`).join('')}</tbody></table>
        <button class="gros second" id="fiche">Fiche technique (plein écran)</button>
      </div>
      ${[1, 2, 3].map((n) => {
        const p = of.parties.find((x) => x.partie === n);
        const e = ETAT_PARTIE[p.etat] || [p.etat, 'b-att'];
        const ouv = of.affectations.filter((x) => x.partie === n && !x.annule).map((x) => x.ouvrier);
        const active = prochaine === n && of.statut !== 'annule' && of.statut !== 'termine';
        return `<div class="partie">
          <div class="tete"><b style="font-size:17px">${NOM_PARTIE[n]}</b> <span class="badge ${e[1]}">${e[0]}</span></div>
          <div class="ouvriers">${ouv.length ? 'Affecté(s) : ' + esc(ouv.join(', ')) : 'Aucun ouvrier affecté (affectation depuis l’écran web Affectation).'}</div>
          <div class="info">Validé à ce jour : ${qteF((p.qtes_validees || []).reduce((s, q) => s + q.qte, 0))} / ${qteF((of.tailles_couleurs || []).reduce((s, t) => s + t.qte, 0))}</div>
          ${active && p.etat === 'en_attente' ? '<button class="gros" data-commencer="' + n + '">Commencer</button>' : ''}
          ${active && p.etat === 'en_cours' ? '<button class="gros" data-valider="' + n + '">Valider</button>' : ''}
        </div>`;
      }).join('')}
      <button class="gros alerte" id="signaler">⚠ Signaler un problème</button>
      <h3 style="margin:16px 0 6px">Dernières validations</h3>
      ${of.validations.filter((v) => !v.annule).slice(-5).reverse().map((v) => `<div class="carte"><b>${NOM_PARTIE[v.partie]}</b> — ${jour(v.date)} ${heure(v.horodatage)}
        <div class="ligne2">${(v.qtes || []).map((q) => `${esc(q.taille)} ${esc(q.couleur)} : ${qteF(q.qte)}`).join(' · ')}${v.photo_nom ? ' · 📷 photo' : ''}${v.remarques ? ' · ' + esc(v.remarques) : ''}</div></div>`).join('') || '<div class="carte info">Aucune validation encore.</div>'}
    </div>`;
  $('#ret').onclick = () => { etat.of = null; dessiner(); };
  $('#quitter').onclick = () => deconnexion(false);
  $('#fiche').onclick = () => ficheTech();
  $('#signaler').onclick = () => formSignaler();
  a.querySelectorAll('[data-commencer]').forEach((b) => b.onclick = async () => {
    const n = +b.dataset.commencer;
    b.disabled = true;
    try { await apiOuFile('POST', `/api/prod/of/${of.id}/partie/${n}/commencer`, undefined, 'Début de ' + NOM_PARTIE[n]); if (!etat.file.length) toast(NOM_PARTIE[n] + ' démarrée.'); await recharger(of.id); }
    catch (e) { b.disabled = false; toast(e.message, true); }
  });
  a.querySelectorAll('[data-valider]').forEach((b) => b.onclick = () => formValider(+b.dataset.valider));
}

async function recharger(id) {
  try { etat.of = await api('GET', `/api/prod/of/${id}`); ecris('of.' + id, etat.of); } catch { /* hors ligne : on garde */ }
  dessinerFiche();
}

/* ---------------- validation d'une partie (gros champs, photo) ---------------- */
function formValider(n) {
  const of = etat.of;
  const p = of.parties.find((x) => x.partie === n);
  const cumul = new Map((p.qtes_validees || []).map((t) => [JSON.stringify([t.taille, t.couleur]), +t.qte || 0]));
  const restes = (of.tailles_couleurs || []).map((t) => ({ ...t, reste: Math.round(((t.qte - (cumul.get(JSON.stringify([t.taille, t.couleur])) || 0)) * 1000)) / 1000 })).filter((t) => t.reste > 0.0005);
  if (!restes.length) return toast('Rien à valider sur cette partie.', true);
  let photo = null;
  const a = $('#app');
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">Valider — ${NOM_PARTIE[n]}</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="corps">
      <div class="info" style="margin-bottom:8px">${esc(of.numero)} · ${esc(of.reference)}${n === 3 ? ' · les pièces validées entrent en stock produits finis.' : ''}</div>
      <table class="table-qte"><thead><tr><th>Taille</th><th>Couleur</th><th>Reste</th><th>Validé maintenant</th></tr></thead><tbody>
        ${restes.map((t, i) => `<tr><td><b>${esc(t.taille || '—')}</b></td><td>${esc(t.couleur || '—')}</td><td>${qteF(t.reste)}</td>
          <td><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" step="1" min="0" max="${t.reste}" value="${t.reste}" data-q="${i}"></td></tr>`).join('')}</tbody></table>
      <div class="champ"><label for="v-rem">Remarques</label><textarea id="v-rem" maxlength="500" placeholder="Qualité, rebuts, équipe…"></textarea></div>
      <div class="champ"><label>Photo (facultative)</label><input type="file" accept="image/*" capture="environment" id="v-photo" style="font-size:16px"></div>
      <button class="gros" id="v-ok">Valider la partie</button>
      <div class="erreur" id="v-err" hidden></div>
    </div>`;
  $('#ret').onclick = dessinerFiche; $('#quitter').onclick = () => deconnexion(false);
  $('#v-photo').onchange = () => { photo = $('#v-photo').files[0] || null; };
  $('#v-ok').onclick = async () => {
    const err = $('#v-err');
    const qtes = restes.map((t, i) => ({ taille: t.taille, couleur: t.couleur, qte: +$(`[data-q="${i}"]`).value || 0 })).filter((t) => t.qte > 0);
    if (!qtes.length) { err.textContent = 'Saisissez au moins une quantité.'; err.hidden = false; return; }
    const corps = { qtes };
    if ($('#v-rem').value.trim()) corps.remarques = $('#v-rem').value.trim();
    $('#v-ok').disabled = true;
    try {
      if (photo) {
        const r = await fetch(`/api/fichiers?nature=photo_atelier&cible_type=of&cible_id=${of.id}`, {
          method: 'POST', headers: { authorization: 'Bearer ' + etat.jeton }, body: photo,
        });
        if (!r.ok) throw new Error('Photo refusée : ' + ((await r.json().catch(() => ({}))).message || r.status));
        corps.photo_id = (await r.json()).id;
      }
      const r = await apiOuFile('POST', `/api/prod/of/${of.id}/partie/${n}/valider`, corps, 'Validation de ' + NOM_PARTIE[n]);
      if (!r || !r.en_file) toast(r && r.statut === 'termine' ? 'OF terminé — produits finis entrés en stock.' : NOM_PARTIE[n] + ' validée.');
      etat.of = null; dessiner();
    } catch (e) { err.textContent = e.message; err.hidden = false; $('#v-ok').disabled = false; }
  };
}

/* ---------------- signaler un problème ---------------- */
function formSignaler() {
  const of = etat.of;
  const a = $('#app');
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">Signaler un problème</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="corps">
      <div class="info" style="margin-bottom:8px">${esc(of.numero)} · ${esc(of.reference)}</div>
      <div class="champ"><label for="sg-p">Partie concernée</label><select id="sg-p"><option value="">— générale —</option>${[1, 2, 3].map((n) => `<option value="${n}">${NOM_PARTIE[n]}</option>`).join('')}</select></div>
      <div class="champ"><label for="sg-t">Qu’est-ce qui bloque ? *</label><textarea id="sg-t" maxlength="500" placeholder="Tissu manquant, machine en panne, erreur de couleur…"></textarea></div>
      <button class="gros" id="sg-ok">Envoyer le signalement</button>
      <div class="erreur" id="sg-err" hidden></div>
    </div>`;
  $('#ret').onclick = dessinerFiche; $('#quitter').onclick = () => deconnexion(false);
  $('#sg-ok').onclick = async () => {
    const texte = $('#sg-t').value.trim();
    if (texte.length < 3) { const e = $('#sg-err'); e.textContent = 'Décrivez le problème (3 caractères au moins).'; e.hidden = false; return; }
    $('#sg-ok').disabled = true;
    try {
      const corps = { texte }; if ($('#sg-p').value) corps.partie = +$('#sg-p').value;
      await apiOuFile('POST', `/api/prod/of/${of.id}/signalements`, corps, 'Signalement');
      if (!etat.file.length) toast('Signalement envoyé.');
      dessinerFiche();
    } catch (e) { $('#sg-err').textContent = e.message; $('#sg-err').hidden = false; $('#sg-ok').disabled = false; }
  };
}

/* ---------------- fiche technique plein écran avec zoom ---------------- */
function ficheTech() {
  const f = etat.of.fiche || {};
  const a = $('#app');
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">Fiche technique — ${esc(etat.of.numero)}</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="corps" style="overflow:auto">
      <a class="gros second" style="display:block;text-align:center;text-decoration:none;margin-bottom:10px" id="ff-pdf" href="#">Fiche de fabrication (PDF) — sans prix</a>
      ${f.illustration ? `<img src="${esc(f.illustration)}" alt="Illustration du modèle" style="width:100%;border-radius:12px;touch-action:pinch-zoom">` : '<div class="carte info">Pas d’illustration sur cette fiche.</div>'}
      <div class="carte"><b>Marquages :</b> ${(f.marquages || []).length ? f.marquages.map((x) => esc(x.libelle || x.type)).join(', ') : 'aucun'}</div>
      <div class="carte"><b>Matières :</b> ${(f.bom || []).length ? f.bom.map((x) => `${esc(x.designation)} × ${qteF(x.qte)}`).join(' · ') : '—'}</div>
      <div class="carte"><b>Gamme :</b> ${(f.gamme || []).length ? f.gamme.map((x) => `${esc(x.operation)} (${qteF(x.temps_min)} min)`).join(' · ') : '—'}</div>
    </div>`;
  $('#ret').onclick = dessinerFiche; $('#quitter').onclick = () => deconnexion(false);
  // 0.18.0 : fiche technique unique « FF » (A4 paysage, aucun prix), ouverte avec le jeton de la tablette
  $('#ff-pdf').onclick = async (e) => {
    e.preventDefault();
    try {
      const r = await fetch(API + `/api/prod/of/${etat.of.id}/fiche.pdf`, { headers: etat.jeton ? { authorization: 'Bearer ' + etat.jeton } : {} });
      if (!r.ok) throw new Error('Fiche indisponible (' + r.status + ')');
      const u = URL.createObjectURL(await r.blob()); const w = window.open(u, '_blank'); if (!w) location.href = u;
    } catch (x) { toast(x.message, true); }
  };
}

/* ---------------- pointage (le responsable pointe pour tous) ---------------- */
async function pointage(z) {
  const Aujourd = new Date().toISOString().slice(0, 10);
  let P = [], actifs = [];
  try {
    [P, actifs] = await Promise.all([api('GET', `/api/prod/pointages?du=${Aujourd}&au=${Aujourd}`), api('GET', '/api/prod/ouvriers')]);
    ecris('pointages.' + Aujourd, P); ecris('ouvriers', actifs);
  } catch { P = lis('pointages.' + Aujourd, []); actifs = lis('ouvriers', []); }
  const duree = (p) => p.fin ? Math.round((new Date(p.fin) - new Date(p.debut)) / 60000) + ' min' : 'en cours';
  const enCours = P.filter((p) => !p.annule && !p.fin);
  z.innerHTML = `<div class="info" style="margin-bottom:8px">${jour(Aujourd)} — pointage du début et de la fin pour chaque ouvrier. Temps prévu : gamme du produit.</div>
    ${actifs.filter((o) => o.actif).map((o) => {
      const ouverts = enCours.filter((p) => p.ouvrier_id === o.id);
      return `<div class="ouv-ligne">
        <div class="nom">${esc(o.nom)}</div>
        ${ouverts.map((p) => `<div class="petit">→ ${esc(p.numero)} · ${NOM_PARTIE[p.partie]} — démarré à ${heure(p.debut)}</div>
          <button class="btn-p finir" data-fin="${p.id}">Terminer (${NOM_PARTIE[p.partie]})</button>`).join('')}
        <button class="btn-p demarrer" data-deb="${o.id}">Démarrer une tâche</button>
      </div>`;
    }).join('') || '<div class="carte info">Aucun ouvrier actif — créez-les depuis l’écran web Affectation.</div>'}
    <h3 style="margin:16px 0 6px">Pointages du jour</h3>
    ${P.filter((p) => !p.annule).map((p) => `<div class="carte"><b>${esc(p.ouvrier || 'ouvrier #' + p.ouvrier_id)}</b> · ${esc(p.numero)} · ${NOM_PARTIE[p.partie]} — ${heure(p.debut)} → ${p.fin ? heure(p.fin) : 'en cours'} (${duree(p)})</div>`).join('') || '<div class="carte info">Aucun pointage aujourd’hui.</div>'}`;
  z.querySelectorAll('[data-deb]').forEach((b) => b.onclick = () => formDebutTache(+b.dataset.deb));
  z.querySelectorAll('[data-fin]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try {
      const p = P.find((x) => x.id === +b.dataset.fin);
      await apiOuFile('PATCH', `/api/prod/pointages/${p.id}`, { version: p.version, fin: new Date().toISOString() }, 'Fin de tâche');
      if (!etat.file.length) toast('Tâche terminée.'); pointage(z);
    } catch (e) { b.disabled = false; toast(e.message, true); }
  });
}

async function formDebutTache(ouvrierId) {
  const ouv = etat.ouvriers.find((o) => o.id === ouvrierId) || { nom: 'ouvrier' };
  let OF;
  try { OF = await api('GET', '/api/prod/of?statut=en_cours'); } catch { OF = lis('of.liste', []).filter((o) => o.statut === 'en_cours'); }
  if (!OF.length) return toast('Aucun OF en cours.', true);
  const a = $('#app');
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">Démarrer — ${esc(ouv.nom)}</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="corps">
      <div class="champ"><label for="d-of">Ordre de fabrication *</label><select id="d-of">${OF.map((o) => `<option value="${o.id}">${esc(o.numero)} — ${esc(o.reference)} · ${esc(o.client_nom || '')}</option>`).join('')}</select></div>
      <div class="champ"><label for="d-p">Partie *</label><select id="d-p">${[1, 2, 3].map((n) => `<option value="${n}">${NOM_PARTIE[n]}</option>`).join('')}</select></div>
      <button class="gros" id="d-ok">Démarrer le pointage</button>
      <div class="erreur" id="d-err" hidden></div>
    </div>`;
  $('#ret').onclick = () => dessiner(); $('#quitter').onclick = () => deconnexion(false);
  $('#d-ok').onclick = async () => {
    $('#d-ok').disabled = true;
    try {
      await apiOuFile('POST', '/api/prod/pointages', { of_id: +$('#d-of').value, partie: +$('#d-p').value, ouvrier_id: ouvrierId, debut: new Date().toISOString(), source: 'tablette' }, 'Pointage');
      if (!etat.file.length) toast('Pointage démarré.');
      dessiner();
    } catch (e) { $('#d-err').textContent = e.message; $('#d-err').hidden = false; $('#d-ok').disabled = false; }
  };
}

/* ---------------- 0.22.0 : MON POSTE (circuit par ateliers) ----------------
   Le poste est choisi une fois sur la tablette (gardé en local). La file liste les OF dont une étape du poste
   a des pièces à faire ou à envoyer ; l'opérateur commence, déclare « fait », puis « envoie » à l'étape suivante.
   Au contrôle : création des paquets et étiquettes QR ; envois par scan des paquets (caméra) ou saisie du code. */
const NOM_ETAPE = { coupe: 'Coupe', controle: 'Contrôle après coupe', marquage: 'Marquage', broderie: 'Broderie', impression: 'Impression', controle_marquage: 'Contrôle du marquage', assemblage: 'Assemblage', finition: 'Finition' };
const SUIVANTE = { coupe: 'le contrôle', controle: 'l’étape suivante', marquage: 'le contrôle du marquage', broderie: 'l’étape suivante', impression: 'le contrôle du marquage', controle_marquage: 'l’assemblage', assemblage: 'la finition' };

async function monPoste(z) {
  const poste = lis('poste', null);
  if (!poste) return choisirPoste(z);
  let F;
  try { F = await api('GET', `/api/atelier/poste/${poste.id}/file`); ecris('file.' + poste.id, F); ecris('poste', { ...poste, type: F.poste.type, techniques: F.poste.techniques || [] }); }
  catch (e) { if (e.statut === 404 || e.code === 'poste_inactif') { localStorage.removeItem('atelier.poste'); return choisirPoste(z); } F = lis('file.' + poste.id, null); if (!F) throw e; }
  z.innerHTML = `<div class="carte"><b>${esc(F.poste.libelle)}</b> <span class="info">(${esc(F.poste.code)})</span>
      <button class="btn-p" id="chg" style="float:right">Changer de poste</button>
      <div class="ligne2">${esc(F.poste.usine || '')} · étapes : ${F.poste.etapes.filter((e) => e !== 'marquage').map((e) => NOM_ETAPE[e]).join(' + ')}</div></div>
    <button class="gros second" id="scan">▣ Scanner un paquet</button>
    ${F.file.map((x, i) => `<div class="carte cliq" data-i="${i}">
      <div class="numero">${esc(x.numero)} <span class="badge ${x.etat === 'en_cours' ? 'b-crs' : 'b-att'}">${esc(x.nom_etape)}</span></div>
      <div class="ligne2">${esc(x.reference)} · ${esc(x.client_nom || '—')} · livraison ${jour(x.date_livraison)}${x.autre_usine ? ` · <b>OF de ${esc(x.usine)}</b> (retour au contrôle de ${esc(x.usine)})` : ''}</div>
      <div class="ligne2">Reçu <b>${qteF(x.recu)}</b> · fait <b>${qteF(x.faites)}</b>${x.etape !== 'finition' ? ` · envoyé <b>${qteF(x.envoyees)}</b>` : ''}
        ${x.a_faire > 0 ? ` · <b>${qteF(x.a_faire)} à faire</b>` : ''}${x.a_envoyer > 0 ? ` · <b>${qteF(x.a_envoyer)} à envoyer</b>` : ''}</div>
    </div>`).join('') || '<div class="carte info">Rien à faire à ce poste pour l’instant.</div>'}`;
  $('#chg').onclick = () => { localStorage.removeItem('atelier.poste'); monPoste(z); };
  $('#scan').onclick = () => scanner((code) => ouvrirPaquet(code));
  z.querySelectorAll('[data-i]').forEach((c) => c.onclick = () => ficheV2(F.file[+c.dataset.i].of_id, F.file[+c.dataset.i].etape));
}

async function choisirPoste(z) {
  const P = (await api('GET', '/api/prod/postes')).filter((p) => p.actif);
  z.innerHTML = `<div class="info" style="margin-bottom:8px">Choisissez le poste de cette tablette (gardé sur la tablette).</div>
    ${P.map((p) => `<button class="gros second" data-p="${p.id}" style="margin-bottom:8px">${esc(p.libelle)} <span class="info">· ${esc(p.atelier.split(' — ')[0])} · ${esc(p.code)}</span></button>`).join('') || '<div class="carte info">Aucun poste : le responsable les crée dans l’ERP (Production › Ateliers et postes).</div>'}`;
  z.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => { const p = P.find((x) => x.id === +b.dataset.p); ecris('poste', { id: p.id, code: p.code, libelle: p.libelle, type: p.type, techniques: p.techniques || [] }); monPoste(z); });
}

async function ouvrirPaquet(code) {
  try {
    const p = await api('GET', '/api/prod/paquets/' + encodeURIComponent(code.trim()));
    toast(`${p.code} · ${p.taille} ${p.couleur} · ${qteF(p.qte)} pcs · ${NOM_ETAPE[p.etape_courante] || p.etape_courante}`);
    ficheV2(p.of_id, null, p.code);
  } catch (e) { toast(e.message, true); }
}

/* Lecture QR : BarcodeDetector (Chrome Android) ; sinon saisie du code. */
function scanner(rappel) {
  const fond = document.createElement('div');
  fond.className = 'scan-fond';
  fond.innerHTML = `<div class="scan-boite"><video playsinline muted style="width:100%;border-radius:10px;background:#000"></video>
    <div class="champ"><input id="sc-code" placeholder="ou tapez le code : OF-2026-0001-001" autocapitalize="characters"></div>
    <div style="display:flex;gap:8px"><button class="gros second" id="sc-x">Fermer</button><button class="gros" id="sc-ok">OK</button></div></div>`;
  document.body.appendChild(fond);
  let flux = null, fini = false;
  const fermer = () => { fini = true; if (flux) flux.getTracks().forEach((t) => t.stop()); fond.remove(); };
  const rendre = (c) => { if (fini || !c) return; fermer(); rappel(String(c).trim().toUpperCase()); };
  fond.querySelector('#sc-x').onclick = fermer;
  fond.querySelector('#sc-ok').onclick = () => rendre(fond.querySelector('#sc-code').value);
  fond.querySelector('#sc-code').onkeydown = (e) => { if (e.key === 'Enter') rendre(e.target.value); };
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices) { fond.querySelector('video').hidden = true; fond.querySelector('#sc-code').focus(); return; }
  const det = new window.BarcodeDetector({ formats: ['qr_code'] });
  const v = fond.querySelector('video');
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then((f) => {
    flux = f; v.srcObject = f; v.play();
    const boucle = async () => { if (fini) return; try { const r = await det.detect(v); if (r[0]) return rendre(r[0].rawValue); } catch { /* image pas prête */ } setTimeout(boucle, 250); };
    boucle();
  }).catch(() => { v.hidden = true; fond.querySelector('#sc-code').focus(); });
}

async function ouvrirPdf(chemin) {
  try {
    const r = await fetch(API + chemin, { headers: etat.jeton ? { authorization: 'Bearer ' + etat.jeton } : {} });
    if (!r.ok) throw new Error('Document indisponible (' + r.status + ')');
    const u = URL.createObjectURL(await r.blob()); const w = window.open(u, '_blank'); if (!w) location.href = u;
  } catch (x) { toast(x.message, true); }
}

/* Fiche OF v2 sur tablette : étapes, actions de l'étape du poste, paquets. */
async function ficheV2(id, etapeChoisie, paquetScanne) {
  let v;
  try { v = await api('GET', `/api/prod/of/${id}/v2`); ecris('v2.' + id, v); } catch { v = lis('v2.' + id, null); if (!v) return toast('Fiche non disponible hors ligne.', true); }
  const poste = lis('poste', null);
  const mesEtapes = poste ? (poste.type === 'marquage' ? ['marquage', ...(poste.techniques || [])] : ({ coupe: ['coupe'], controle: ['controle', 'controle_marquage'], assemblage: ['assemblage'], finition: ['finition'] })[poste.type]) : [];
  const totalOF = (v.tailles_couleurs || []).reduce((s, t) => s + t.qte, 0);
  const a = $('#app');
  const pat = v.patronage.pdf ? `<button class="gros second" id="pat">Patronage Lectra ${esc(v.patronage.nom)} (PDF)</button>` : `<div class="carte">Patronage manuel : <b>${esc(v.patronage.nom)}</b></div>`;
  const ici = (e) => v.paquets.filter((p) => p.statut === 'actif' && p.etape_courante === e);
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">${esc(v.numero)}</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="horsligne" id="horsligne" hidden></div>
    <div class="corps">
      <div class="entete-of"><div class="numero">${esc(v.numero)} · ${esc(v.reference)}</div>
        <div class="ligne2">${esc(v.client_nom || '—')} · livraison ${jour(v.date_livraison)} · ${qteF(totalOF)} pièce(s) · ${esc(v.atelier || '')}</div>
        <table class="table-qte"><thead><tr><th>Taille</th><th>Couleur</th><th>Quantité</th></tr></thead><tbody>
          ${(v.tailles_couleurs || []).map((t) => `<tr><td>${esc(t.taille || '—')}</td><td>${esc(t.couleur || '—')}</td><td><b>${qteF(t.qte)}</b></td></tr>`).join('')}</tbody></table>
        ${pat}<button class="gros second" id="ff">Fiche de fabrication (PDF)</button></div>
      ${paquetScanne ? `<div class="carte"><b>Paquet scanné : ${esc(paquetScanne)}</b></div>` : ''}
      ${v.etapes.map((e, i) => {
        const recu = i === 0 ? totalOF : v.etapes[i - 1].envoyees;
        const aFaire = Math.round((recu - e.faites) * 1000) / 1000, aEnv = e.etape === 'finition' ? 0 : Math.round((e.faites - e.envoyees) * 1000) / 1000;
        const moi = mesEtapes.includes(e.etape) && !['termine', 'annule'].includes(v.statut);
        const paq = ici(e.etape);
        return `<div class="partie" ${etapeChoisie === e.etape ? 'style="outline:3px solid #2563eb"' : ''}>
          <div class="tete"><b style="font-size:17px">${esc(e.nom)}</b> <span class="badge ${e.etat === 'terminee' ? 'b-ok' : e.etat === 'en_cours' ? 'b-crs' : 'b-att'}">${e.etat === 'terminee' ? 'Terminée' : e.etat === 'en_cours' ? 'En cours' : 'En attente'}</span></div>
          <div class="info">Reçu ${qteF(recu)} · fait ${qteF(e.faites)}${e.etape !== 'finition' ? ` · envoyé ${qteF(e.envoyees)}` : ''}${paq.length ? ` · ${paq.length} paquet(s) ici` : ''}</div>
          ${moi && e.etat === 'en_attente' && recu > 0 ? `<button class="gros" data-act="commencer" data-e="${e.etape}">Commencer</button>` : ''}
          ${moi && aFaire > 0 && recu > 0 ? `<button class="gros" data-act="fait" data-e="${e.etape}">Déclarer fait${e.etape === 'finition' ? ' (entrée en stock)' : ''}</button>` : ''}
          ${moi && e.etape === 'controle' && e.faites > v.paquets.filter((p) => p.statut === 'actif').reduce((s, p) => s + p.qte, 0) ? `<button class="gros second" data-act="paquets">Créer les paquets</button>` : ''}
          ${moi && paq.length && e.etape === 'controle' ? `<button class="gros second" data-act="etiq">Imprimer les étiquettes QR</button>` : ''}
          ${moi && aEnv > 0 ? `<button class="gros" data-act="envoyer" data-e="${e.etape}">Envoyer à ${SUIVANTE[e.etape] || 'l’étape suivante'}</button>` : ''}
        </div>`;
      }).join('')}
    </div>`;
  $('#ret').onclick = () => { etat.onglet = poste ? 'poste' : 'of'; dessiner(); };
  $('#quitter').onclick = () => deconnexion(false);
  $('#ff').onclick = () => ouvrirPdf(`/api/prod/of/${v.id}/fiche.pdf`);
  if ($('#pat')) $('#pat').onclick = () => ouvrirPdf(`/api/prod/patronage/${v.patronage.pdf.id}.pdf`);
  a.querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
    const act = b.dataset.act, e = b.dataset.e;
    if (act === 'etiq') return ouvrirPdf(`/api/prod/of/${v.id}/paquets/etiquettes.pdf`);
    if (act === 'paquets') return formPaquets(v);
    if (act === 'commencer') {
      b.disabled = true;
      try { await api('POST', `/api/prod/of/${v.id}/etapes/${e}/commencer`, { poste_id: poste.id }); toast(NOM_ETAPE[e] + ' commencée.'); ficheV2(v.id, e); }
      catch (x) { b.disabled = false; toast(x.message, true); }
      return;
    }
    formDeclarer(v, e, act, paquetScanne);
  });
}

function formDeclarer(v, etape, action, paquetScanne) {
  const poste = lis('poste', null);
  const i = v.etapes.findIndex((x) => x.etape === etape), e = v.etapes[i];
  const cumul = (l) => new Map((l || []).map((q) => [JSON.stringify([q.taille, q.couleur]), q.qte]));
  const recu = i === 0 ? cumul(v.tailles_couleurs) : cumul(v.etapes[i - 1].qtes_envoyees);
  const base = action === 'fait' ? recu : cumul(e.qtes_faites), deja = cumul(action === 'fait' ? e.qtes_faites : e.qtes_envoyees);
  const lignes = (v.tailles_couleurs || []).map((t) => { const k = JSON.stringify([t.taille, t.couleur]); return { ...t, reste: Math.round(((base.get(k) || 0) - (deja.get(k) || 0)) * 1000) / 1000 }; }).filter((t) => t.reste > 0.0005);
  const parPaquets = action === 'envoyer' && etape !== 'coupe';
  const dispo = parPaquets ? v.paquets.filter((p) => p.statut === 'actif' && p.etape_courante === etape) : [];
  const choisis = new Set(paquetScanne && dispo.some((p) => p.code === paquetScanne) ? [paquetScanne] : []);
  const a = $('#app');
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">${action === 'fait' ? 'Fait' : 'Envoyer'} — ${NOM_ETAPE[etape]}</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="corps">
      <div class="info" style="margin-bottom:8px">${esc(v.numero)} · ${esc(v.reference)}${etape === 'finition' ? ' · les pièces déclarées entrent en stock produits finis.' : ''}${etape === 'coupe' && action === 'fait' ? ' · les matières sortent du stock (prorata des besoins).' : ''}</div>
      ${action === 'fait' ? '<div class="champ"><label for="dc-mr">Motif du rebut (obligatoire si rebut)</label><input id="dc-mr" maxlength="200" placeholder="ex. tache, couture décalée, tissu déchiré"></div>' : ''}
      ${parPaquets ? `<button class="gros second" id="sc">▣ Scanner les paquets</button>
        <div id="lp">${dispo.map((p) => `<label class="carte" style="display:flex;gap:10px;align-items:center"><input type="checkbox" data-pk="${esc(p.code)}" ${choisis.has(p.code) ? 'checked' : ''} style="width:28px;height:28px">
          <span><b>${esc(p.code.replace(v.numero + '-', 'Paquet '))}</b> · ${esc(p.taille || '—')} ${esc(p.couleur || '')} · ${qteF(p.qte)} pcs</span></label>`).join('') || '<div class="carte info">Aucun paquet à cette étape.</div>'}</div>
        <button class="btn-p" id="tous">Tout cocher</button>`
    : `<table class="table-qte"><thead><tr><th>Taille</th><th>Couleur</th><th>Reste</th><th>${action === 'fait' ? 'Fait' : 'Envoyé'} maintenant</th>${action === 'fait' ? '<th>dont rebut</th>' : ''}</tr></thead><tbody>
        ${lignes.map((t, k) => `<tr><td><b>${esc(t.taille || '—')}</b></td><td>${esc(t.couleur || '—')}</td><td>${qteF(t.reste)}</td><td><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" step="1" min="0" max="${t.reste}" value="${t.reste}" data-q="${k}"></td>${action === 'fait' ? `<td><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" step="1" min="0" max="${t.reste}" value="0" data-r="${k}"></td>` : ''}</tr>`).join('')}</tbody></table>`}
      <div class="champ"><label for="dc-r">Remarques</label><textarea id="dc-r" maxlength="500"></textarea></div>
      <button class="gros" id="dc-ok">${action === 'fait' ? 'Déclarer fait' : 'Envoyer'}</button>
      <div class="erreur" id="dc-err" hidden></div>
    </div>`;
  $('#ret').onclick = () => ficheV2(v.id, etape); $('#quitter').onclick = () => deconnexion(false);
  if (parPaquets) {
    $('#tous').onclick = () => a.querySelectorAll('[data-pk]').forEach((c) => { c.checked = true; });
    $('#sc').onclick = () => scanner((code) => { const c = a.querySelector(`[data-pk="${CSS.escape(code)}"]`); if (c) { c.checked = true; toast(code + ' ajouté.'); } else toast(code + ' n’est pas à cette étape pour cet OF.', true); });
  }
  // 0.22.19 : sur certaines tablettes, seul le champ lui-meme ouvrait le clavier.
  // Toute la cellule est maintenant une cible ; les champs n'acceptent que des chiffres.
  a.querySelectorAll('.table-qte td').forEach((td) => {
    const inp = td.querySelector('input');
    if (!inp) return;
    td.addEventListener('pointerup', (ev) => { if (ev.target !== inp) { inp.focus(); inp.select(); } });
  });
  a.querySelectorAll('.table-qte input').forEach((inp) => {
    inp.addEventListener('input', () => { const v = inp.value.replace(/[^0-9]/g, ''); if (v !== inp.value) inp.value = v; });
    inp.addEventListener('focus', () => { inp.setAttribute('inputmode', 'numeric'); setTimeout(() => { try { inp.select(); } catch (x) { /* ignore */ } }, 40); });
  });
  $('#dc-ok').onclick = async () => {
    const err = $('#dc-err'); err.hidden = true;
    const corps = { poste_id: poste ? poste.id : undefined };
    if ($('#dc-r').value.trim()) corps.remarques = $('#dc-r').value.trim();
    if (parPaquets) {
      corps.paquets = [...a.querySelectorAll('[data-pk]:checked')].map((c) => c.dataset.pk);
      if (!corps.paquets.length) { err.textContent = 'Cochez ou scannez au moins un paquet.'; err.hidden = false; return; }
    } else {
      corps.qtes = lignes.map((t, k) => ({ taille: t.taille, couleur: t.couleur, qte: +$(`[data-q="${k}"]`).value || 0 })).filter((t) => t.qte > 0);
      if (!corps.qtes.length) { err.textContent = 'Saisissez au moins une quantité.'; err.hidden = false; return; }
      if (action === 'fait') {
        const rb = lignes.map((t, k) => ({ taille: t.taille, couleur: t.couleur, qte: +$(`[data-r="${k}"]`).value || 0 })).filter((x) => x.qte > 0);
        if (rb.length) {
          const dep = rb.find((x) => {
            const q = (corps.qtes.find((s) => s.taille === x.taille && s.couleur === x.couleur) || {}).qte || 0;
            const l = lignes.find((s) => s.taille === x.taille && s.couleur === x.couleur) || {};
            return q + x.qte > (l.reste || 0) + 0.0005;
          });
          if (dep) { err.textContent = `« ${dep.taille} ${dep.couleur} » : fait + rebut dépasse le reste à faire.`; err.hidden = false; err.scrollIntoView({ block: 'center' }); return; }
          const m = ($('#dc-mr').value || '').trim();
          if (m.length < 3) { err.textContent = 'Indiquez le motif du rebut (au moins 3 caractères).'; err.hidden = false; return; }
          corps.rebuts = rb; corps.motif_rebut = m;
        }
      }
    }
    $('#dc-ok').disabled = true;
    try {
      const r = await api('POST', `/api/prod/of/${v.id}/etapes/${etape}/${action}`, corps);
      toast(r.statut === 'termine' ? 'OF terminé — produits finis en stock.' : action === 'fait' ? NOM_ETAPE[etape] + ' : déclaré fait.' : `Envoyé${r.paquets.length ? ' (' + r.paquets.length + ' paquet(s))' : ''}.`);
      ficheV2(v.id, etape);
    } catch (x) { err.textContent = x.message; err.hidden = false; err.scrollIntoView({ block: 'center' }); $('#dc-ok').disabled = false; }
  };
}

function formPaquets(v) {
  const ctrl = v.etapes.find((e) => e.etape === 'controle');
  const deja = new Map();
  for (const p of v.paquets.filter((x) => x.statut === 'actif')) { const k = JSON.stringify([p.taille, p.couleur]); deja.set(k, (deja.get(k) || 0) + p.qte); }
  const lignes = (ctrl.qtes_faites || []).map((q) => ({ ...q, reste: Math.round((q.qte - (deja.get(JSON.stringify([q.taille, q.couleur])) || 0)) * 1000) / 1000 })).filter((q) => q.reste > 0.0005);
  const a = $('#app');
  a.innerHTML = `
    <div class="barre"><button class="retour" id="ret">‹ Retour</button><h1 style="font-size:17px">Créer les paquets</h1><button class="quitter" id="quitter">Quitter</button></div>
    <div class="corps">
      <div class="info" style="margin-bottom:8px">${esc(v.numero)} · pièces contrôlées pas encore en paquet. Chaque paquet reçoit un code QR.</div>
      <div class="champ"><label for="pq-t">Pièces par paquet (vide = valeur de l’atelier)</label><input id="pq-t" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" min="1" max="500"></div>
      <table class="table-qte"><thead><tr><th>Taille</th><th>Couleur</th><th>Pièces</th><th>Matelas</th><th>Rouleau</th></tr></thead><tbody>
        ${lignes.map((t, k) => `<tr><td><b>${esc(t.taille || '—')}</b></td><td>${esc(t.couleur || '—')}</td><td><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" min="0" max="${t.reste}" value="${t.reste}" data-q="${k}" style="width:80px"></td>
          <td><input data-m="${k}" maxlength="40" style="width:80px"></td><td><input data-r="${k}" maxlength="40" style="width:80px"></td></tr>`).join('')}</tbody></table>
      <button class="gros" id="pq-ok">Créer et imprimer les étiquettes</button>
      <div class="erreur" id="pq-err" hidden></div>
    </div>`;
  $('#ret').onclick = () => ficheV2(v.id, 'controle'); $('#quitter').onclick = () => deconnexion(false);
  $('#pq-ok').onclick = async () => {
    const corps = { lignes: lignes.map((t, k) => ({ taille: t.taille, couleur: t.couleur, qte: +$(`[data-q="${k}"]`).value || 0, matelas: $(`[data-m="${k}"]`).value.trim(), rouleau: $(`[data-r="${k}"]`).value.trim() })).filter((l) => l.qte > 0) };
    if (+$('#pq-t').value) corps.taille_paquet = +$('#pq-t').value;
    if (!corps.lignes.length) { $('#pq-err').textContent = 'Rien à mettre en paquet.'; $('#pq-err').hidden = false; return; }
    $('#pq-ok').disabled = true;
    try {
      const r = await api('POST', `/api/prod/of/${v.id}/paquets`, corps);
      toast(r.paquets.length + ' paquet(s) créé(s).');
      await ouvrirPdf(`/api/prod/of/${v.id}/paquets/etiquettes.pdf?codes=${encodeURIComponent(r.paquets.map((p) => p.code).join(','))}`);
      ficheV2(v.id, 'controle');
    } catch (x) { $('#pq-err').textContent = x.message; $('#pq-err').hidden = false; $('#pq-ok').disabled = false; }
  };
}

/* ---------------- démarrage ---------------- */
(async function demarrer() {
  etat.jeton = lis('jeton', null); etat.file = lis('file', []);
  if (etat.jeton) {
    try { etat.moi = await api('GET', '/api/auth/moi'); } catch { etat.jeton = null; localStorage.removeItem('atelier.jeton'); }
  }
  dessiner(); majBandeau();
  setInterval(viderFile, 30000);
})();