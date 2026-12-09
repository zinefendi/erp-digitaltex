'use strict';
/* ERP DIGITAL-TEX — lot 0.18.0 : parcours des VISUELS de la fiche technique unique (A4 paysage, VC / FC / FF).
   Chargé APRÈS erp-commandes-studio.js (helpers de la coquille : api, toast, peut, voit, esc, $, jour,
   entete, grandeFenetre, route, ECRANS, MODS).
   1. Écran commun « Visuels des fiches » : grille de vignettes, filtres COMBINÉS client × saison (paramètre serveur « saison ») × type (+ recherche).
      Il est placé dans Infographie, Commercial et Production ; le serveur ne renvoie que les types autorisés au compte
      (VC : prix ou prix des produits ; FC : prix ; FF : fiches / commandes / OF).
   2. window.ErpVisuels.ouvrir({ brouillon, commande, of, client, titre }) : même parcours en fenêtre, pré-filtré, ouvert
      depuis chaque endroit où une fiche est produite (commande du Studio, commande à valider, OF).
   3. Boutons ajoutés sur les fenêtres existantes : « Visuels des fiches », « Fiches commerciales (PDF) », « Fiche (PDF) » d'un OF.
   4. (retiré en 0.21.0 avec l'écran Produits 3D). */

const TYPE_V = { VC: ['Proposition client', '#1f5fae', '#e9f1fb'], FC: ['Fiche commerciale', '#b06d12', '#fdf3e4'], FF: ['Fiche de fabrication', '#237a4b', '#e7f4ec'] };

(function styleVisuels() {
  if (document.getElementById('st-visuels')) return;
  const s = document.createElement('style'); s.id = 'st-visuels';
  s.textContent = `
  .vz-filtres{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .vz-filtres .champ{margin:0;min-width:170px}
  .vz-types{display:inline-flex;border:1px solid var(--rule);border-radius:10px;overflow:hidden;background:#fff}
  .vz-types button{height:40px;padding:0 12px;font-size:13px;font-weight:600;color:var(--ink-2);border-right:1px solid var(--rule);display:inline-flex;align-items:center;gap:6px}
  .vz-types button:last-child{border-right:0}
  .vz-types button i{width:9px;height:9px;border-radius:2px;display:inline-block}
  .vz-types button[aria-pressed=true]{background:var(--brand-l,#eef3fa);color:var(--ink)}
  .vz-resume{font-size:12.5px;color:var(--ink-2);margin:10px 2px}
  .vz-grille{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}
  .vz-carte{background:#fff;border:1px solid var(--rule);border-radius:12px;overflow:hidden;display:flex;flex-direction:column;cursor:pointer;text-align:left;transition:box-shadow .15s,border-color .15s}
  .vz-carte:hover,.vz-carte:focus-visible{border-color:var(--brand);box-shadow:0 6px 20px rgba(20,30,50,.10);outline:none}
  .vz-vign{position:relative;aspect-ratio:297/150;background:#f3f5f8;display:flex;align-items:center;justify-content:center;border-bottom:1px solid var(--rule)}
  .vz-vign img{max-width:92%;max-height:92%;object-fit:contain}
  .vz-vign .vz-sans{font-size:12px;color:#9aa2ad}
  .vz-type{position:absolute;left:8px;top:8px;font:700 11px/1 "JetBrains Mono",monospace;padding:4px 6px;border-radius:6px;color:#fff;letter-spacing:.04em}
  .vz-corps{padding:9px 11px 11px;display:flex;flex-direction:column;gap:3px}
  .vz-code{font:600 12px "JetBrains Mono",monospace;color:var(--ink)}
  .vz-nom{font-weight:600;font-size:13.5px;line-height:1.25}
  .vz-meta{font-size:12px;color:var(--ink-2);line-height:1.35}
  .vz-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
  .vz-tags span{font-size:11px;padding:2px 6px;border-radius:6px;background:#f1f3f6;color:#4a525d}
  .vz-apercu{display:grid;grid-template-columns:minmax(0,1fr) 240px;gap:14px;min-height:62vh}
  .vz-apercu iframe{width:100%;height:100%;min-height:62vh;border:1px solid var(--rule);border-radius:10px;background:#fff}
  .vz-apercu dl{margin:0;font-size:13px}.vz-apercu dt{font-size:11px;font-weight:700;color:var(--ink-2);text-transform:uppercase;letter-spacing:.05em;margin-top:9px}.vz-apercu dd{margin:2px 0 0}
  @media (max-width:860px){.vz-apercu{grid-template-columns:1fr}}`;
  document.head.appendChild(s);
})();

/** Parcours des visuels dans un conteneur. pre = filtres imposés (brouillon, commande, of) ; libres = client/collection/type. */
async function parcoursVisuels(zone, pre = {}) {
  const F = await api('GET', '/api/visuels/filtres');
  const etat = { client: pre.client || '', saison: pre.saison || pre.collection || '', type: pre.type || '', q: '' };
  const fixe = Object.entries({ brouillon: pre.brouillon, commande: pre.commande, of: pre.of }).filter(([, v]) => v !== undefined && v !== null && v !== '');
  zone.innerHTML = `
    <div class="vz-filtres">
      <div class="champ"><select data-vz="client" aria-label="Client"><option value="">Tous les clients</option>${F.clients.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)} (${c.n})</option>`).join('')}</select></div>
      <div class="champ"><select data-vz="saison" aria-label="Saison"><option value="">Toutes les saisons</option>${(F.saisons || F.collections || []).map((c) => `<option value="${esc(c.code)}">${esc(c.code)} (${c.n})</option>`).join('')}</select></div>
      <div class="vz-types" role="group" aria-label="Type de fiche technique">
        <button type="button" data-vt="" aria-pressed="true">Tous types</button>
        ${F.types.map((t) => `<button type="button" data-vt="${t.code}" aria-pressed="false"><i style="background:${TYPE_V[t.code][1]}"></i>${t.code} · ${esc(t.libelle)}</button>`).join('')}
      </div>
      <div class="champ" style="min-width:220px"><input type="search" data-vz="q" placeholder="Référence, produit, couleur, n° commande / OF…" autocomplete="off"></div>
      <label class="chk-l" style="margin:0" title="Montrer aussi les générations précédentes d’un même code"><input type="checkbox" data-vz="historique"> Historique</label>
    </div>
    <div class="vz-resume" aria-live="polite"></div>
    <div class="vz-grille"></div>`;
  const sel = (k) => zone.querySelector(`[data-vz="${k}"]`);
  if (etat.client) sel('client').value = etat.client;
  if (etat.saison) sel('saison').value = etat.saison;
  const marquerType = () => zone.querySelectorAll('[data-vt]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.vt === etat.type)));
  marquerType();
  let jeton = 0;
  async function charger() {
    const n = ++jeton;
    const qs = new URLSearchParams();
    for (const [k, v] of fixe) qs.set(k, v);
    for (const k of ['client', 'saison', 'type', 'q']) if (etat[k]) qs.set(k, etat[k]);
    if (sel('historique').checked) qs.set('historique', 'true');
    const g = zone.querySelector('.vz-grille');
    g.innerHTML = '<div class="vide">Chargement…</div>';
    try {
      const r = await api('GET', '/api/visuels?' + qs.toString());
      if (n !== jeton) return;
      const actifs = [etat.client && (F.clients.find((c) => c.id === etat.client)?.nom || etat.client), etat.saison, etat.type && TYPE_V[etat.type][0]].filter(Boolean);
      zone.querySelector('.vz-resume').textContent = `${r.total} visuel${r.total > 1 ? 's' : ''}${actifs.length ? ' · ' + actifs.join(' × ') : ''}`;
      g.innerHTML = r.visuels.length ? r.visuels.map(carte).join('') : `<div class="vide">Aucun visuel pour ce filtre.${fixe.length ? '' : ' Les visuels apparaissent dès qu’une fiche est générée (envoi du visuel client, validation, lancement d’OF).'}</div>`;
      g.querySelectorAll('[data-vid]').forEach((el) => { el.onclick = () => apercuVisuel(r.visuels.find((x) => String(x.id) === el.dataset.vid)); });
    } catch (x) { g.innerHTML = `<div class="vide">${esc(x.message)}</div>`; }
  }
  zone.addEventListener('change', (e) => { const k = e.target.dataset.vz; if (!k) return; if (k !== 'historique') etat[k] = e.target.value; charger(); });
  let tempo; sel('q').addEventListener('input', (e) => { clearTimeout(tempo); tempo = setTimeout(() => { etat.q = e.target.value.trim(); charger(); }, 250); });
  zone.addEventListener('click', (e) => { const b = e.target.closest('[data-vt]'); if (!b) return; etat.type = b.dataset.vt; marquerType(); charger(); });
  await charger();
}
function carte(v) {
  const [lib, c] = TYPE_V[v.type];
  const img = v.vignette && /^data:image\/(png|jpe?g);base64,/.test(v.vignette) ? `<img src="${v.vignette}" alt="" loading="lazy">` : '<span class="vz-sans">Sans vue 3D</span>';
  return `<button type="button" class="vz-carte" data-vid="${v.id}" aria-label="${esc(lib + ' ' + v.code)}">
    <div class="vz-vign">${img}<span class="vz-type" style="background:${c}">${v.type}</span></div>
    <div class="vz-corps"><span class="vz-code">${esc(v.code)}</span><span class="vz-nom">${esc(v.designation || v.reference)}</span>
      <span class="vz-meta">${esc(v.client_nom || '—')}${v.couleur ? ' · ' + esc(v.couleur) : ''}</span>
      <div class="vz-tags">${(v.saison || v.collection) ? `<span>${esc(v.saison || v.collection)}</span>` : ''}${v.commande_numero ? `<span>${esc(v.commande_numero)}</span>` : v.brouillon_id ? `<span>Commande #${v.brouillon_id}</span>` : ''}${v.of_numero ? `<span>${esc(v.of_numero)}</span>` : ''}<span>${jour(v.cree_le)}</span></div></div></button>`;
}
function apercuVisuel(v) {
  const url = `/api/visuels/${v.id}/pdf`;
  grandeFenetre(`<h3><span class="badge" style="background:${TYPE_V[v.type][2]};color:${TYPE_V[v.type][1]}">${v.type}</span> ${esc(TYPE_V[v.type][0])} · <span class="mono">${esc(v.code)}</span></h3>
    <div class="vz-apercu"><iframe src="${url}#view=FitH" title="${esc(v.code)}"></iframe>
      <dl><dt>Client</dt><dd>${esc(v.client_nom || '—')}</dd><dt>Produit</dt><dd>${esc(v.designation || '')}<div class="mono small">${esc(v.reference)} · v${v.version}</div></dd>
        <dt>Couleur</dt><dd>${esc(v.couleur || 'Uni')}</dd><dt>Saison</dt><dd>${esc(v.saison || v.collection || '—')}</dd>
        <dt>Commande</dt><dd>${esc(v.commande_numero || (v.brouillon_id ? 'En cours #' + v.brouillon_id : '—'))}</dd><dt>OF</dt><dd>${esc(v.of_numero || '—')}</dd>
        <dt>Généré</dt><dd>${jour(v.cree_le)}${v.cree_par_nom ? ' par ' + esc(v.cree_par_nom) : ''}</dd></dl></div>
    <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Fermer</button>
      <a class="btn ghost" href="${url}?entier=true" target="_blank" rel="noopener" data-pdf-url="${url}?entier=true">Document complet (PDF)</a>
      <a class="btn" href="${url}" target="_blank" rel="noopener" data-pdf-url="${url}">Ouvrir cette fiche (PDF)</a></div>`, async () => true);
}

/* ================================================================ 1. écran commun */
ECRANS.visuels = async (m) => {
  m.innerHTML = entete('Visuels des fiches techniques', 'Fiche technique <b>unique</b> (A4 paysage) en trois positions : <b>VC</b> proposition client (prix, sans quantités), <b>FC</b> fiche commerciale (quantités et prix), <b>FF</b> fiche de fabrication (quantités, jamais de prix). Combinez client, collection et type ; cliquez une vignette pour ouvrir la fiche.') +
    '<div class="panneau" style="padding:14px" id="vz"></div>';
  await parcoursVisuels($('#vz'));
};

/* ================================================================ 2. fenêtre pré-filtrée */
window.ErpVisuels = {
  async ouvrir(pre = {}) {
    grandeFenetre(`<h3>Visuels des fiches${pre.titre ? ' · ' + esc(pre.titre) : ''}</h3><div class="msg err" hidden role="alert"></div><div id="vz-fen"></div>
      <div class="pied"><button class="btn ghost" value="annuler" formnovalidate>Fermer</button></div>`, async () => true);
    try { await parcoursVisuels($('#vz-fen'), pre); } catch (x) { $('#vz-fen').innerHTML = `<div class="vide">${esc(x.message)}</div>`; }
  },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-visuels]'); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const d = b.dataset;
  window.ErpVisuels.ouvrir({ brouillon: d.brouillon || undefined, commande: d.commande || undefined, of: d.of || undefined, client: d.client || undefined, titre: d.titre || '' })
    .catch((x) => toast(x.message, true));
});

/* ================================================================ 3. boutons dans les fenêtres qui produisent une fiche */
// La fenêtre est construite par les écrans existants : on y ajoute les boutons par observation, sans réécrire leur code.
const boutonVisuels = (attrs, titre) => `<button type="button" class="btn ghost" data-visuels ${attrs} data-titre="${esc(titre)}" data-ajout-vz>Visuels des fiches</button>`;
new MutationObserver(() => {
  const f = document.getElementById('fen-form'); if (!f || f.querySelector('[data-ajout-vz]') || f.querySelector('#vz-fen')) return;
  const pied = f.querySelector('.pied'); if (!pied) return;
  // commande du Studio (Commandes clients) / commande à valider : lien « fiches.pdf » de la commande
  const lien = f.querySelector('a[href*="/api/studio/commandes/"][href*="fiches.pdf"]');
  if (lien) {
    const id = (lien.getAttribute('href').match(/commandes\/(\d+)\//) || [])[1];
    if (id) {
      pied.insertAdjacentHTML('afterbegin', boutonVisuels(`data-brouillon="${id}"`, 'commande #' + id));
      if (voit('prix') && !f.querySelector('[data-fc-pdf]')) {
        const u = `/api/studio/commandes/${id}/fiches.pdf?type=FC`;
        lien.insertAdjacentHTML('afterend', ` <a class="${lien.className || 'btn ghost'}" data-fc-pdf href="${u}" target="_blank" rel="noopener" data-pdf-url="${u}">${lien.classList.contains('btn') ? 'Fiches commerciales (PDF)' : 'fiches commerciales'}</a>`);
      }
      if (lien.classList.contains('btn')) lien.textContent = 'Fiches de fabrication (PDF)';
    }
    return;
  }
  // OF (Production › Ordres de fabrication) : « Fiche (PDF) » FF + visuels de l'OF
  const h3 = f.querySelector('h3'); const num = h3 && (h3.textContent.match(/OF-\d{4}-\d{4}/) || [])[0];
  if (num && window.__ofOuvert && window.__ofOuvert.numero === num) {
    const id = window.__ofOuvert.id, u = `/api/prod/of/${id}/fiche.pdf`;
    pied.insertAdjacentHTML('afterbegin', `<a class="btn ghost" data-ajout-vz href="${u}" target="_blank" rel="noopener" data-pdf-url="${u}">Fiche de fabrication (PDF)</a>${boutonVisuels(`data-of="${id}"`, num)}`);
  }
}).observe(document.body, { childList: true, subtree: true });
// mémorise l'OF ouvert (l'écran OF appelle GET /api/prod/of/:id) pour poser les boutons sur sa fenêtre
{
  const _api = api;
  // eslint-disable-next-line no-global-assign
  api = async function (methode, chemin, ...r) {
    const res = await _api(methode, chemin, ...r);
    const m = methode === 'GET' && /^\/api\/prod\/of\/(\d+)$/.exec(chemin);
    if (m && res && res.numero) window.__ofOuvert = { id: +m[1], numero: res.numero };
    return res;
  };
}

/* 4. (0.21.0) l'écran « Produits 3D » est supprimé : la collection se règle dans Commercial › Produits finis. */

/* ================================================================ menus : « Visuels des fiches » dans chaque module producteur */
(function menusVisuels() {
  const ajouter = (mod, apres, fonction) => {
    if (!MODS[mod]) return;
    const f = MODS[mod].f, out = {}, item = { t: 'natif', ecran: 'visuels', fonction, ico: 'doc', libelle: 'Visuels des fiches', d: 'Fiche technique unique : parcourir les visuels VC / FC / FF par client, collection et type' };
    for (const [k, v] of Object.entries(f)) { if (k === 'visuels') continue; out[k] = v; if (k === apres) out.visuels = item; }
    if (!out.visuels) out.visuels = item;
    MODS[mod].f = out;
  };
  ajouter('infographie', 'commandes_clients', 'fiches');
  ajouter('commercial', 'commandes', 'commandes');
  ajouter('production', 'etapes', 'of');
})();
