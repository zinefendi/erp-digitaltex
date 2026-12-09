// Uniform Studio 3D — back-office « Paramètres » (application Windows).
// Produits, sous-catégories, modèles GLB (avec optimisation), zones d'impression en cm, tailles et prix,
// couleurs, tarifs de marquage, fiche technique. Aperçu 3D en direct du réglage des zones.
import { Engine, loadWebFonts } from './engine.js';
import { ARTICLES, applyCatalog, SECTIONS, GENDERS, SLEEVES, setSections, DEFAULT_SECTIONS } from './articles.js';
import ICONS_RAW from './icons.json';
const ICONS = {};
for (const [k, v] of Object.entries(ICONS_RAW)) ICONS[k] = { label: v.label, svg: `<svg viewBox="0 0 48 44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${v.svg}</svg>` };
const fmtSize = (n) => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} Ko` : `${(n / 1048576).toFixed(1).replace('.', ',')} Mo`;

const CM = 2.54;
const D = window.uniformDesktop;
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r1 = (v) => Math.round((+v || 0) * 10) / 10;
const toCm = (inch) => r1((+inch || 0) * CM);
const toIn = (cm) => Math.round(((+cm || 0) / CM) * 1000) / 1000;
const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'produit';
const ICON_LIST = Object.entries(ICONS).filter(([k]) => !['tee', 'tee_f', 'polo_h', 'polo_f', 'longsleeve', 'oversized', 'crop', 'tee_h'].includes(k));
const BASE_OF = { haut: 'tee_h', bas: 'bermuda', accessoire: 'cap', restauration: 'chef' };
const BASES = { tee_h: 'T-shirt / haut', polo_h: 'Polo', sweat: 'Sweat', hoodie: 'Sweat à capuche', veste: 'Veste', chef: 'Veste de chef', bermuda: 'Bas (bermuda, pantalon)', cap: 'Casquette', apron: 'Tablier' };

import { DEFAULT_STAFF } from './gestion-core.js';
export { DEFAULT_STAFF };
const DEFAULT_COMPANY = { name: 'DIGITAL-TEX S.A.', address: '', city: '', phone: '+216 75 623 791', email: 'hichembachouaa@digital-tex-tunisie.com', web: 'www.digital-tex-tunisie.com', mf: '', rc: '', bank: '', rib: '', logo: '' };
const DEFAULT_GESTION = { orderPrefix: 'CMD', blPrefix: 'BL', invoicePrefix: 'FAC', receiptPrefix: 'REC', tva: 19, timbre: 1, pricesTTC: true, dueDays: 30, paymentModes: ['Espèces', 'Chèque', 'Virement', 'Carte bancaire', 'Traite'], invoiceNote: '', showAdvanceOnSheet: true };
let C = null;          // catalogue en cours d'édition
let dirty = false;
let sel = null;        // id du produit sélectionné
let tab = 'products';
let engine = null, previewTok = 0;
// ERP 0.21.0 « Paramètres produit 3D » : liaison modèle 3D ↔ références (produits finis), seulement dans l'ERP web
const ERP = !!(D && D.erp && D.modeles3d);
let SAVED = new Set();   // modèles présents dans le catalogue enregistré sur le serveur (seuls ceux-là peuvent être reliés)
let ORIG = null;         // dernier catalogue enregistré (pour remettre un modèle dont la suppression est refusée)
let RELIER = null;       // { produit_id, reference } demandé par le Studio 3D (« Ajouter un modèle 3D »)
const REFS = {};         // modele_id → { list, err, charge, tok }
let REFS_TOK = 0;
const memoSaved = (c) => { SAVED = new Set((c.catalog || []).map((x) => x.id)); ORIG = JSON.parse(JSON.stringify(c)); };

/* ----------------------------------------------------------------- chargement */
async function load() {
  const r = await D.catalogue.get();
  C = normalize(r.catalogue);
  memoSaved(C);
  $('#dir').textContent = r.dir;
  $('#state').textContent = ERP ? 'Paramètres produit 3D' : r.custom ? 'Catalogue personnalisé' : 'Catalogue d’origine (vethypro.com, 13/10/2026)';
  if (!sel || !C.catalog.some((x) => x.id === sel)) sel = C.catalog[0] && C.catalog[0].id;
  render();
}
function normalize(c) {
  c.catalog ||= []; c.models ||= {}; c.shop ||= {}; c.shop.articles ||= {}; c.shop.colors ||= [];
  c.shop.printPrice ??= 4; c.shop.embSetup ??= 10; c.shop.embPiece ??= 0.5; c.shop.minQty ??= 1;
  c.shop.money ||= { sym: 'د.ت', pos: 'left_space', dec: 3, ds: ',', ts: '.' };
  c.atelier ||= { printBox: 'flex', service: '' };
  // v3.2 : sections, sous-catégories, staff, société et documents gérés dans les Paramètres
  if (!Array.isArray(c.sections) || !c.sections.length) c.sections = DEFAULT_SECTIONS.map((x) => ({ ...x }));
  for (const sc of c.sections) sc.base ||= BASE_OF[sc.key] || 'tee_h';
  for (const e of c.catalog) if (e.section && !c.sections.some((x) => x.key === e.section)) c.sections.push({ key: e.section, label: e.section, base: e.base || 'tee_h' });
  if (!Array.isArray(c.families)) c.families = [];
  for (const e of c.catalog) {
    e.family ||= slug(e.familyLabel || e.name);
    let f = c.families.find((x) => x.key === e.family && x.section === e.section);
    if (!f) { f = { key: e.family, section: e.section, label: e.familyLabel || e.name, icon: e.familyIcon || e.icon || '' }; c.families.push(f); }
    e.familyLabel = f.label;
  }
  if (!Array.isArray(c.staff) || !c.staff.filter(Boolean).length) c.staff = DEFAULT_STAFF.slice();
  if (c.atelier.service && !(c.staff || []).includes(c.atelier.service)) c.atelier.service = '';
  // v3.3 : palettes du col et des poignets (par défaut : celle du tissu)
  c.shop.trimColors ||= {};
  for (const k of ['collar', 'cuffs']) if (!Array.isArray(c.shop.trimColors[k]) || !c.shop.trimColors[k].length) c.shop.trimColors[k] = c.shop.colors.map((x) => [x[0], x[1]]);
  c.company = { ...DEFAULT_COMPANY, ...(c.company || {}) };
  c.gestion = { ...DEFAULT_GESTION, ...(c.gestion || {}) };
  for (const e of c.catalog) {
    e.print ||= {};
    const a = c.shop.articles[e.id] ||= { name: e.name, price: 0, sizes: [], sp: {} };
    a.sizes = (a.sizes || []).map(String); a.sp ||= {};
    for (const z of a.sizes) if (a.sp[z] === undefined) a.sp[z] = a.price;
  }
  return c;
}
// v3.3 : zones par défaut (pouces) — devant poitrine, dos, manches : 8 × 8 cm sous l'épaule ; côtés : 8 × 12 cm sous l'emmanchure
const ZONE_DEF = {
  front: () => ({ wIn: 4, hIn: 4, gTop: 5.2, offsetIn: 3.6 }), back: () => ({ wIn: 12, hIn: 14, gTop: 3.4, offsetIn: 0 }),
  left: (e) => (e.sideNames === 'cotes' ? { wIn: 3.15, hIn: 4.72, gTop: 9.5, offsetIn: 0 } : { wIn: 3.15, hIn: 3.15, gTop: 3.9, offsetIn: 0 }),
  right: (e) => (e.sideNames === 'cotes' ? { wIn: 3.15, hIn: 4.72, gTop: 9.5, offsetIn: 0 } : { wIn: 3.15, hIn: 3.15, gTop: 3.9, offsetIn: 0 }),
};
const markDirty = () => { dirty = true; $('#save').disabled = false; $('#save').classList.add('pulse'); };

/* ----------------------------------------------------------------- rendu */
function render() {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  const m = $('#main');
  if (tab === 'products') m.innerHTML = productsView();
  else if (tab === 'categories') m.innerHTML = categoriesView();
  else if (tab === 'staff') m.innerHTML = staffView();
  else if (tab === 'colors') m.innerHTML = colorsView();
  else if (tab === 'prices') m.innerHTML = pricesView();
  else if (tab === 'company') { m.innerHTML = companyView(); loadCounters(); }
  else m.innerHTML = fileView();
  if (tab === 'products') { bindProduct(); preview(); if (ERP && sel) chargerRefs(sel); }
}

/* ---- ERP 0.21.0 : références reliées au modèle 3D (produits finis existants ; jamais de prix) */
function bandeauRelier(e) {
  if (!ERP || !RELIER) return '';
  return `<div class="relier-b" style="position:sticky;top:0;z-index:3;display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:#fff6e5;border:1px solid #f1d39a;color:#7a5410;border-radius:10px;padding:10px 12px;margin:0 0 12px">
    <span style="flex:1;min-width:220px">Choisissez ou ajoutez le modèle 3D, puis cliquez « Relier à ${esc(RELIER.reference)} ».</span>
    <button class="btn sm" data-act="relier-go" ${e ? '' : 'disabled'}>Relier à ${esc(RELIER.reference)}</button>
    <button class="btn sm ghost" data-act="relier-x" title="Ne pas relier maintenant">Annuler</button></div>`;
}
function sectionRefs(e) {
  const neuf = !SAVED.has(e.id);
  return `<h3>Références reliées</h3>
    <p class="hint">Les références (produits finis) qui utilisent ce modèle 3D dans le Studio. Une nouvelle référence se crée dans Commercial › Produits finis.</p>
    <div data-refs>${neuf ? '<p class="warn">Modèle pas encore enregistré : cliquez sur « Enregistrer » avant de le relier à une référence.</p>' : '<p class="mute small">Chargement des références…</p>'}</div>
    <div class="row" style="margin-top:8px"><button class="btn sm" data-act="refadd">Relier une référence</button></div>`;
}
const nb = (v) => (Array.isArray(v) ? v.length : +v || 0);
const tailles = (t) => (Array.isArray(t) ? t.join(' ') : String(t || ''));
function dessinerRefs(id) {
  const z = $('[data-refs]'); if (!z || sel !== id || !SAVED.has(id)) return;
  const R = REFS[id];
  if (!R || R.charge) { z.innerHTML = '<p class="mute small">Chargement des références…</p>'; return; }
  if (R.err) { z.innerHTML = `<p class="warn">${esc(R.err)}</p>`; return; }
  z.innerHTML = R.list.length ? `<table class="sz" style="max-width:none"><thead><tr><th>Référence</th><th>Désignation</th><th>Client</th><th>Tailles</th><th></th></tr></thead><tbody>
    ${R.list.map((r) => `<tr><td><b>${esc(r.reference)}</b></td><td>${esc(r.designation || '—')}</td><td>${esc(r.client || '—')}</td><td class="small">${esc(tailles(r.taillant))}</td>
      <td class="r"><button class="btn sm ghost" data-delier="${esc(r.produit_id)}" data-ref="${esc(r.reference)}">Délier</button></td></tr>`).join('')}</tbody></table>`
    : '<p class="mute small">Aucune référence reliée : ce modèle n’est proposé pour aucune référence dans le Studio 3D.</p>';
}
async function chargerRefs(id, force) {
  if (!SAVED.has(id)) return;
  if (REFS[id] && !REFS[id].err && !force) return dessinerRefs(id);
  const tok = ++REFS_TOK; REFS[id] = { list: [], charge: true, tok }; dessinerRefs(id);
  let v;
  try { const r = await D.modeles3d.references(id); v = { list: (r && r.references) || [] }; }
  catch (er) { v = { list: [], err: er.statut === 404 && er.code !== 'modele_introuvable' ? 'Liste des références indisponible sur ce serveur.' : er.message }; }
  if (!REFS[id] || REFS[id].tok !== tok) return; // une liaison / déliaison a répondu entre-temps : sa liste fait foi
  REFS[id] = v; dessinerRefs(id);
}
// fenêtre « Relier une référence » : recherche dans les produits finis non annulés
function choisirReference(e) {
  return new Promise((resolve) => {
    const dlg = $('#dlg'); let tok = 0, L = [];
    dlg.innerHTML = `<div class="dlg-b"><h3>Relier une référence à « ${esc(e.name)} »</h3>
      <p class="hint">Recherche par référence, désignation ou client. Une nouvelle référence se crée dans Commercial › Produits finis.</p>
      <label>Rechercher<input data-q placeholder="Ex. : P00126H, polo, Hôtel…" autocomplete="off"></label>
      <div data-res style="max-height:46vh;overflow:auto;border:1px solid var(--rule);border-radius:10px"><p class="mute small" style="padding:10px">Chargement…</p></div>
      <div class="row dlg-f"><button type="button" class="btn ghost" data-x>Fermer</button></div></div>`;
    const res = dlg.querySelector('[data-res]');
    const dessiner = () => {
      res.innerHTML = L.length ? L.map((p) => { const deja = (p.modeles || []).map(String).includes(String(e.id));
        return `<div style="display:flex;gap:10px;align-items:center;padding:8px 10px;border-bottom:1px solid var(--rule)">
          <div style="flex:1;min-width:0"><b>${esc(p.reference)}</b> — ${esc(p.designation || 'sans désignation')}<br><small class="mute">${esc(p.client || 'sans client')} · ${esc(tailles(p.taillant) || '—')}${(p.modeles || []).length ? ' · ' + (p.modeles || []).length + ' modèle(s) déjà relié(s)' : ''}</small></div>
          ${deja ? '<span class="okk small">Déjà reliée</span>' : `<button type="button" class="btn sm" data-pick="${esc(p.id)}">Relier</button>`}</div>`; }).join('')
        : '<p class="mute small" style="padding:10px">Aucune référence trouvée. Une nouvelle référence se crée dans Commercial › Produits finis.</p>';
    };
    const chercher = async (q) => {
      const t = ++tok;
      try { const r = await D.modeles3d.disponibles(q); if (t !== tok) return; L = Array.isArray(r) ? r : (r && r.references) || []; dessiner(); }
      catch (er) { if (t === tok) res.innerHTML = `<p class="warn" style="margin:8px">${esc(er.message)}</p>`; }
    };
    let deb = null;
    const done = (v) => { dlg.hidden = true; dlg.innerHTML = ''; dlg.oninput = dlg.onclick = null; window.removeEventListener('keydown', k); resolve(v); };
    const k = (ev) => { if (ev.key === 'Escape') done(null); };
    dlg.oninput = (ev) => { if (ev.target.matches('[data-q]')) { clearTimeout(deb); deb = setTimeout(() => chercher(ev.target.value.trim()), 250); } };
    dlg.onclick = (ev) => { const b = ev.target.closest('button'); if (!b) { if (ev.target === dlg) done(null); return; } if (b.hasAttribute('data-x')) done(null); else if (b.dataset.pick) done(L.find((p) => String(p.id) === b.dataset.pick) || null); };
    window.addEventListener('keydown', k);
    dlg.hidden = false; setTimeout(() => { const i = dlg.querySelector('[data-q]'); if (i) i.focus(); }, 30);
    chercher('');
  });
}
function exigerEnregistre(e) {
  if (SAVED.has(e.id)) return true;
  toast('Ce modèle n’est pas encore enregistré : cliquez sur « Enregistrer », puis reliez-le à la référence.', true);
  return false;
}
async function relier(e, produit_id, reference) {
  if (!exigerEnregistre(e)) return false;
  busy('Liaison…');
  try { const r = await D.modeles3d.relier(e.id, produit_id); REFS[e.id] = { list: (r && r.references) || [] }; busy(false); dessinerRefs(e.id); toast(`« ${e.name} » est relié à ${reference || 'la référence'}.`); return true; }
  catch (er) { busy(false); toast(er.message, true); return false; }
}
async function actRefs(k, e, t) {
  if (k === 'refadd' && e) { if (!exigerEnregistre(e)) return; const p = await choisirReference(e); if (p) await relier(e, p.id, p.reference); return; }
  if (k === 'relier-x') { RELIER = null; render(); return; }
  if (k === 'relier-go' && e && RELIER) {
    const R0 = RELIER;
    if (await relier(e, R0.produit_id, R0.reference)) {
      RELIER = null; render();
      if (dirty) { toast(`Relié à ${R0.reference}. Pensez à enregistrer vos autres réglages, puis revenez au Studio 3D.`); return; }
      if (D.retourStudio) setTimeout(() => D.retourStudio(), 900);
    }
  }
  if (k === 'delier' && e) {
    const pid = t.dataset.delier, ref = t.dataset.ref;
    if (!confirm(`Délier « ${e.name} » de ${ref} ? Ce modèle ne sera plus proposé pour cette référence dans le Studio 3D. Les commandes déjà enregistrées ne changent pas.`)) return;
    busy('…');
    try { const r = await D.modeles3d.delier(e.id, pid); REFS[e.id] = { list: (r && r.references) || [] }; busy(false); dessinerRefs(e.id); toast(`${ref} n’est plus reliée à « ${e.name} ».`); }
    catch (er) { busy(false); toast(er.message, true); }
  }
}
// suppression : avant tout, le serveur dit si le modèle a déjà servi (commandes, VC) → sinon proposer de le masquer
async function supprimerModele(e) {
  let u = null;
  if (ERP && SAVED.has(e.id)) {
    busy('Vérification…');
    try { u = await D.modeles3d.utilisations(e.id); } catch (er) { if (!(er.statut === 404 && er.code === 'introuvable')) { busy(false); toast(er.message, true); return false; } }
    busy(false);
  }
  if (u && u.supprimable === false) {
    const n = nb(u.lignes) || nb(u.commandes), v = nb(u.vc);
    const r = await ask({ title: `« ${e.name} » ne peut pas être supprimé`,
      text: `Ce modèle a déjà servi${n ? ` dans ${n} ligne(s) de commande` : ''}${nb(u.commandes) && nb(u.lignes) ? ` (${nb(u.commandes)} commande(s))` : ''}${v ? `${n ? ' et' : ''} dans ${v} visuel(s) client` : ''} : il ne peut pas être supprimé. Cochez « Masquer dans le studio » à la place : il ne sera plus proposé, et les commandes existantes restent intactes.`,
      okLabel: e.hidden ? 'Fermer' : 'Masquer dans le studio' });
    if (r && !e.hidden) { e.hidden = true; markDirty(); render(); toast('Modèle masqué dans le studio. Cliquez sur « Enregistrer ».'); }
    return false;
  }
  const nr = u ? nb(u.references) : 0;
  const refs = u && Array.isArray(u.references) ? u.references.map((x) => x.reference || x).filter((x) => typeof x === 'string').slice(0, 6).join(', ') : '';
  if (!confirm(nr ? `Supprimer « ${e.name} » ? Il est relié à ${nr} référence(s)${refs ? ' (' + refs + ')' : ''} : ces liaisons seront retirées à l’enregistrement.` : `Supprimer « ${e.name} » ?`)) return false;
  return true;
}
// 409 modele_utilise à l'enregistrement : remettre les modèles refusés (masqués) depuis le dernier catalogue enregistré
async function modelesRefuses(er) {
  const L = (er.donnees && er.donnees.modeles) || [];
  const txt = L.map((m) => `« ${m.nom || m.id} »${nb(m.lignes) ? ' : ' + nb(m.lignes) + ' ligne(s) de commande' : ''}${nb(m.vc) ? (nb(m.lignes) ? ',' : ' :') + ' ' + nb(m.vc) + ' visuel(s) client' : ''}`).join(' ; ');
  const r = await ask({ title: 'Enregistrement refusé', text: `${er.message} ${txt ? 'Modèle(s) concerné(s) : ' + txt + '.' : ''}`, okLabel: 'Remettre et masquer ces modèles' });
  if (!r || !ORIG) return;
  let n = 0;
  for (const m of L) {
    if (C.catalog.some((x) => x.id === m.id)) { const x = C.catalog.find((y) => y.id === m.id); x.hidden = true; n++; continue; }
    const o = ORIG.catalog.find((x) => x.id === m.id); if (!o) continue;
    const ne = JSON.parse(JSON.stringify(o)); ne.hidden = true; C.catalog.push(ne);
    if (ORIG.shop.articles[m.id]) C.shop.articles[m.id] = JSON.parse(JSON.stringify(ORIG.shop.articles[m.id]));
    if (ORIG.models[m.id]) C.models[m.id] = JSON.parse(JSON.stringify(ORIG.models[m.id]));
    if (!C.families.some((f) => f.key === ne.family && f.section === ne.section)) { const f = ORIG.families.find((x) => x.key === ne.family && x.section === ne.section); if (f) C.families.push({ ...f }); }
    n++;
  }
  C = normalize(C); if (L[0]) sel = L[0].id;
  markDirty(); render();
  if (n) toast(`${n} modèle(s) remis et masqués dans le studio. Cliquez sur « Enregistrer ».`);
}
window.addEventListener('message', (ev) => {
  if (!ERP || ev.origin !== location.origin || !ev.data || !ev.data.erp || ev.data.type !== 'relier-reference' || !ev.data.produit_id) return;
  RELIER = { produit_id: +ev.data.produit_id, reference: String(ev.data.reference || '').slice(0, 40) || 'la référence' };
  if (tab !== 'products') { tab = 'products'; if (engine) { engine.destroy(); engine = null; } }
  if (C) render();
});

/* ---- Produits : liste + fiche */
function productsView() {
  const e = C.catalog.find((x) => x.id === sel);
  const bySec = {};
  const fi = (x) => C.families.findIndex((f) => f.key === x.family && f.section === x.section);
  for (const x of C.catalog.slice().sort((a, b) => fi(a) - fi(b))) (bySec[x.section] ||= []).push(x);
  const list = C.sections.map((sc) => [sc.key, sc.label]).map(([sk, sl]) => `<div class="sec-h">${esc(sl)} <small>${(bySec[sk] || []).length}</small></div>
      ${(bySec[sk] || []).map((x) => `<button class="it ${x.id === sel ? 'on' : ''}" data-sel="${esc(x.id)}">
        <span class="ic">${(ICONS[x.icon] || ICONS[x.base] || ICONS.tee_h_mc || {}).svg || ''}</span>
        <span class="tx"><b>${esc(x.name)}</b><small>${esc(x.familyLabel || '')}${C.models[x.id] ? ' · 3D' : ' · forme simple'}${x.hidden ? ' · masqué' : ''}</small></span></button>`).join('')}`).join('');
  return `<div class="cols">
    <aside class="plist"><div class="plist-h"><b>${ERP ? 'Modèles 3D' : 'Produits'} (${C.catalog.length})</b><button class="btn sm" data-act="add">+ Ajouter</button></div>${list}</aside>
    <section class="pform">${bandeauRelier(e)}${e ? productForm(e) : `<div class="empty">${ERP ? 'Aucun modèle 3D' : 'Aucun produit'}. Cliquez sur « + Ajouter ».</div>`}</section>
    <section class="pview"><div class="pv-h"><b>Aperçu 3D</b><span id="pvmsg"></span></div><div id="pv3d"></div>
      <div class="pv-b"><button class="btn sm ghost" data-view="front">Devant</button><button class="btn sm ghost" data-view="back">Dos</button><button class="btn sm ghost" data-view="left">Gauche</button><button class="btn sm ghost" data-view="right">Droite</button><button class="btn sm ghost" data-view="threequarter">¾</button></div>
      <p class="hint">Les cadres en pointillé montrent les zones d’impression : ajustez les cotes à gauche jusqu’à ce qu’elles tombent au bon endroit sur le vêtement.</p></section>
  </div>`;
}
function productForm(e) {
  const a = C.shop.articles[e.id], M = C.models[e.id];
  const fams = C.families.filter((f) => f.section === e.section);
  const zone = (sd, lbl) => { const P = e.print[sd]; const on = !!(P && P.wIn > 0);
    return `<fieldset class="zone ${on ? '' : 'off'}"><legend><label><input type="checkbox" data-zon="${sd}" ${on ? 'checked' : ''}> ${lbl}</label></legend>
      ${on ? `<div class="g4"><label>Largeur<input type="number" step="0.5" min="1" data-z="${sd}.wIn" value="${toCm(P.wIn)}"><i>cm</i></label>
      <label>Hauteur<input type="number" step="0.5" min="1" data-z="${sd}.hIn" value="${toCm(P.hIn)}"><i>cm</i></label>
      <label>Depuis le haut<input type="number" step="0.5" data-z="${sd}.gTop" value="${toCm(P.gTop)}"><i>cm</i></label>
      <label>Décalage ↔<input type="number" step="0.5" data-z="${sd}.offsetIn" value="${toCm(P.offsetIn)}"><i>cm</i></label></div>` : '<p class="hint">Pas de marquage sur cette face.</p>'}</fieldset>`; };
  const sizes = a.sizes.map((z, i) => `<tr><td><input data-sz="${i}" value="${esc(z)}"></td><td><input type="number" step="0.001" min="0" data-sp="${esc(z)}" value="${a.sp[z] ?? a.price}"></td>
      <td class="r"><button class="ib" data-szup="${i}" ${i ? '' : 'disabled'} title="Monter">↑</button><button class="ib" data-szdel="${i}" title="Supprimer">✕</button></td></tr>`).join('');
  return `<div class="ff">
    <div class="ff-h"><h2>${esc(e.name)}</h2><div><button class="btn sm ghost" data-act="dup">Dupliquer</button><button class="btn sm danger" data-act="del">Supprimer</button></div></div>

    <h3>Identité</h3>
    <div class="g2"><label class="w2">${ERP ? 'Nom du modèle' : 'Nom affiché'}<input data-f="name" value="${esc(e.name)}"></label>
      <label>Section<select data-f="section">${C.sections.map((sc) => `<option value="${esc(sc.key)}" ${e.section === sc.key ? 'selected' : ''}>${esc(sc.label)}</option>`).join('')}</select></label>
      <label>Sous-catégorie<select data-f="family">${fams.map((f) => `<option value="${esc(f.key)}" ${e.family === f.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}<option value="__new">＋ Nouvelle sous-catégorie…</option></select></label>
      <label>Genre<select data-f="gender"><option value="">— (aucun)</option>${Object.entries(GENDERS).map(([k, l]) => `<option value="${k}" ${e.gender === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Manches<select data-f="sleeve"><option value="">— (aucune)</option>${Object.entries(SLEEVES).map(([k, l]) => `<option value="${k}" ${e.sleeve === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Forme simplifiée (sans GLB)<select data-f="base">${Object.entries(BASES).map(([k, l]) => `<option value="${k}" ${e.base === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Hauteur réelle<input type="number" step="1" min="5" max="200" data-f="realHcm" value="${e.realH ? Math.round(e.realH * 100) : ''}" placeholder="auto"><i>cm</i></label>
      <label class="chk"><input type="checkbox" data-f="hidden" ${e.hidden ? 'checked' : ''}> Masquer dans le studio</label></div>
    ${ERP ? sectionRefs(e) : ''}
    <div class="lbl">Icône</div>
    <div class="icons">${ICON_LIST.map(([k, v]) => `<button class="ico ${e.icon === k ? 'on' : ''}" data-icon="${k}" title="${esc(v.label)}">${v.svg}</button>`).join('')}</div>

    <h3>Modèle 3D (GLB exporté de CLO3D)</h3>
    <div class="glb">${M ? `<span class="okk">● Installé</span> <small>${esc(M.src || M.url.split('/').pop())}${M.size ? ' · ' + fmtSize(M.size) : ''}${M.optimized ? ' · optimisé' : ''}</small>` : '<span class="mute">○ Pas de modèle : forme simplifiée</span>'}
      <label class="btn sm">${M ? 'Remplacer' : 'Choisir un fichier .glb'}<input type="file" accept=".glb" data-glb hidden></label>
      ${M ? '<button class="btn sm ghost" data-act="rmglb">Retirer</button>' : ''}</div>
    ${M ? `<div class="g4"><label>Rotation<select data-m="rot">${[0, 90, 180, 270].map((r) => `<option value="${r}" ${(+M.rot || 0) === r ? 'selected' : ''}>${r}°</option>`).join('')}</select></label>
      <label>Échelle<input type="number" step="0.05" min="0.5" max="2" data-m="scale" value="${M.scale || 1}"></label>
      <label>Zones ↕<input type="number" step="0.5" data-m="dy" value="${toCm(M.dy || 0)}"><i>cm</i></label>
      <label class="chk"><input type="checkbox" data-m="originalColors" ${M.originalColors ? 'checked' : ''}> Couleurs du fichier</label></div>
      <p class="hint">Rotation : si le vêtement apparaît de dos ou de profil. « Zones ↕ » décale toutes les zones vers le bas (positif) ou le haut.</p>` : '<p class="hint">Dans CLO : <i>Fichier ▸ Exporter ▸ glTF 2.0</i>, format <b>GLB</b>, sans avatar, textures intégrées. Le fichier est optimisé automatiquement (5 à 10 fois plus léger).</p>'}

    <h3>Zones d’impression</h3>
    <p class="hint">« Depuis le haut » : distance entre le haut du vêtement et le haut de la zone. « Décalage » : positif = côté cœur (logo poitrine), 0 = centré.</p>
    ${zone('front', 'Devant')}${zone('back', 'Dos')}
    <div class="g2" style="margin:10px 0 2px"><label>Zones latérales<select data-f="sideNames"><option value="manches" ${e.sideNames !== 'cotes' ? 'selected' : ''}>Manche gauche / Manche droite</option><option value="cotes" ${e.sideNames === 'cotes' ? 'selected' : ''}>Côté gauche / Côté droit (pièce sans manches)</option></select></label></div>
    ${zone('left', e.sideNames === 'cotes' ? 'Côté gauche' : 'Manche gauche')}${zone('right', e.sideNames === 'cotes' ? 'Côté droit' : 'Manche droite')}
    <p class="hint">Manches / côtés : « Depuis le haut » = distance entre le haut du vêtement et le haut de la zone (épaule ≈ 8 à 12 cm). « Décalage » : positif = vers l’avant, négatif = vers le dos. La gauche et la droite sont celles de la personne qui porte le vêtement.</p>

    <h3>Col et poignets</h3>
    <div class="g2"><label>Couleur du col<select data-trimset="collar"><option value="auto" ${e.trims && e.trims.collar !== undefined ? '' : 'selected'}>Automatique (polos, t-shirts, sweats)</option><option value="on" ${e.trims && e.trims.collar === true ? 'selected' : ''}>Proposée</option><option value="off" ${e.trims && e.trims.collar === false ? 'selected' : ''}>Non proposée</option></select></label>
      <label>Couleur des poignets<select data-trimset="cuffs"><option value="auto" ${e.trims && e.trims.cuffs !== undefined ? '' : 'selected'}>Automatique (manches longues)</option><option value="on" ${e.trims && e.trims.cuffs === true ? 'selected' : ''}>Proposée</option><option value="off" ${e.trims && e.trims.cuffs === false ? 'selected' : ''}>Non proposée</option></select></label>
      <label>Hauteur du poignet<input type="number" step="0.5" min="1" max="20" data-trimcm value="${(e.trims && e.trims.cuffCm) || 6}"><i>cm</i></label></div>
    <p class="hint">Le col et les manches sont repérés automatiquement dans le modèle 3D. Les couleurs proposées se gèrent dans l’onglet <b>Couleurs</b>.</p>

    <h3>Tailles et prix</h3>
    <div class="g2"><label>Prix de base (une pièce, sans marquage)<input type="number" step="0.001" min="0" data-a="price" value="${a.price}"><i>${esc(C.shop.money.sym)}</i></label>
      <label>Ajout rapide<select data-preset><option value="">Choisir une grille…</option><option value="XS,S,M,L,XL,XXL,3XL">XS → 3XL</option><option value="S,M,L,XL,XXL">S → XXL</option><option value="36,38,40,42,44,46,48,50">36 → 50</option><option value="38,40,42,44,46,48,50,52,54">38 → 54</option><option value="Taille unique">Taille unique</option></select></label></div>
    <table class="sz"><thead><tr><th>Taille</th><th>Prix (${esc(C.shop.money.sym)})</th><th></th></tr></thead><tbody>${sizes || '<tr><td colspan="3" class="mute">Aucune taille : ajoutez-en au moins une.</td></tr>'}</tbody></table>
    <div class="row"><button class="btn sm ghost" data-act="addsize">+ Ajouter une taille</button><button class="btn sm ghost" data-act="sameprice">Même prix pour toutes</button></div>

    <h3>Fiche technique</h3>
    <div class="g2"><label>Tissu / Fabric<input data-f="tissu" value="${esc(e.tissu || '')}" placeholder="Ex. : Piqué 220 g/m²"></label>
      <label>Composition<input data-f="compo" value="${esc(e.compo || '')}" placeholder="Ex. : 65 % polyester, 35 % coton"></label></div>
    <p class="mute small">Identifiant interne : <code>${esc(e.id)}</code></p>
  </div>`;
}

/* ---- Couleurs */
function colorsView() {
  // v3.3 : trois palettes gérées de la même façon — tissu, col, poignets
  const pal = (k) => (k === 'body' ? C.shop.colors : C.shop.trimColors[k]);
  const table = (k, title, hint) => `<h2>${title}</h2><p class="hint">${hint}</p>
    <table class="sz col"><thead><tr><th></th><th>Nom</th><th>Code</th><th></th></tr></thead><tbody>
    ${pal(k).map(([n, h], i) => `<tr><td><input type="color" data-ch="${k}:${i}" value="${esc(h)}"></td><td><input data-cn="${k}:${i}" value="${esc(n)}"></td><td><code>${esc(h)}</code></td>
      <td class="r"><button class="ib" data-cup="${k}:${i}" ${i ? '' : 'disabled'}>↑</button><button class="ib" data-cdel="${k}:${i}">✕</button></td></tr>`).join('') || '<tr><td colspan="4" class="mute">Aucune couleur.</td></tr>'}</tbody></table>
    <div class="row"><button class="btn sm ghost" data-act="addcolor" data-pal="${k}">+ Ajouter une couleur</button>${k !== 'body' ? `<button class="btn sm ghost" data-act="copypal" data-pal="${k}">Copier les couleurs du tissu</button>` : ''}</div>`;
  return `<div class="pane">${table('body', 'Couleurs du tissu', 'Proposées pour tous les produits, dans cet ordre.')}
    ${table('collar', 'Couleurs du col', 'Proposées à l’étape 1 pour les produits avec col (polos, t-shirts…). Le client peut aussi garder la couleur du tissu.')}
    ${table('cuffs', 'Couleurs des poignets', 'Proposées à l’étape 1 pour les produits à manches longues. Le client peut aussi garder la couleur du tissu.')}</div>`;
}
/* ---- Tarifs + fiche */
function pricesView() {
  const s = C.shop, at = C.atelier;
  return `<div class="pane"><h2>Tarifs de marquage</h2>
    <div class="g2"><label>Impression, par face et par pièce<input type="number" step="0.001" min="0" data-s="printPrice" value="${s.printPrice}"><i>${esc(s.money.sym)}</i></label>
      <label>Broderie : programme, par 1000 points (une fois)<input type="number" step="0.001" min="0" data-s="embSetup" value="${s.embSetup}"><i>${esc(s.money.sym)}</i></label>
      <label>Broderie : par 1000 points et par pièce<input type="number" step="0.001" min="0" data-s="embPiece" value="${s.embPiece}"><i>${esc(s.money.sym)}</i></label>
      <label>Quantité minimum par commande<input type="number" step="1" min="1" data-s="minQty" value="${s.minQty}"><i>pcs</i></label></div>
    <h2>Monnaie</h2>
    <div class="g4"><label>Symbole<input data-mo="sym" value="${esc(s.money.sym)}"></label><label>Décimales<input type="number" min="0" max="3" data-mo="dec" value="${s.money.dec}"></label></div>
    <h2>Fiche technique — valeurs par défaut</h2>
    <div class="g2"><label>Case cochée pour « Impression »<select data-at="printBox">${[['flex', 'FLEX'], ['serigraphie', 'SÉRIGRAPHIE'], ['sublimation', 'SUBLIMATION'], ['none', 'Aucune']].map(([k, l]) => `<option value="${k}" ${at.printBox === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Staff par défaut (si aucun n’est choisi)<select data-at="service"><option value="">— Aucun —</option>${C.staff.map((x) => `<option ${at.service === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div>
    <h2>Studio</h2>
    <div class="g2"><label>Produit au démarrage<select data-c="startGarment">${C.catalog.map((e) => `<option value="${esc(e.id)}" ${C.startGarment === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>
      <label>Couleur au démarrage<select data-c="startColor">${C.shop.colors.map(([n, h]) => `<option value="${esc(h)}" ${String(C.startColor).toLowerCase() === h.toLowerCase() ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label></div></div>`;
}
/* ---- Fichier */
function fileView() {
  return `<div class="pane"><h2>Fichier du catalogue</h2>
    <p>Le catalogue (produits, modèles 3D, tailles, prix, couleurs) est enregistré sur ce PC dans :<br><code>${esc($('#dir').textContent)}</code><br>Il est conservé lors des mises à jour de l’application.</p>
    <div class="cards">
      <div class="card"><b>Exporter</b><p>Un seul fichier avec tous les produits et les modèles 3D : sauvegarde, ou installation identique sur un autre poste.</p><button class="btn" data-act="export">Exporter le catalogue…</button></div>
      <div class="card"><b>Importer</b><p>Remplace le catalogue par un fichier exporté (d’un autre poste ou d’une sauvegarde).</p><button class="btn ghost" data-act="import">Importer un catalogue…</button></div>
      <div class="card"><b>Catalogue d’origine</b><p>Revient au catalogue livré avec l’application (vethypro.com, 13/10/2026). Vos modifications et modèles importés sont effacés.</p><button class="btn danger" data-act="reset">Réinitialiser…</button></div>
    </div></div>`;
}

/* ----------------------------------------------------------------- aperçu 3D */
async function preview() {
  const box = $('#pv3d'); if (!box) return;
  const e = C.catalog.find((x) => x.id === sel); if (!e) return;
  const tok = ++previewTok;
  setSections(C.sections);
  applyCatalog(C.catalog.map((x) => ({ ...x })));
  const side = engine && engine.side, cam = engine && engine.camera ? { p: engine.camera.position.clone(), t: engine.controls.target.clone(), id: engine.garmentId } : null;
  if (engine) { engine.destroy(); engine = null; }
  box.innerHTML = '';
  const models = {}; for (const [k, m] of Object.entries(C.models)) models[k] = { ...m };
  const en = new Engine(box, { models, startGarment: e.id, startColor: '#d9dde2', deferGLB: true, watermark: false, wmView: false, allGuides: true });
  engine = en;
  en.on('error', (m) => { const x = $('#pvmsg'); if (x) x.textContent = m; });
  en.on('loading', (st) => { const x = $('#pvmsg'); if (x) x.textContent = st.on ? 'Chargement du modèle…' : ''; });
  try { await en.setGarment(e.id); } catch (er) { const x = $('#pvmsg'); if (x) x.textContent = er.message; }
  if (tok !== previewTok || engine !== en) return;
  en.setColor('#d9dde2');
  if (side && en.g && en.g.printAreas[side]) en.setSide(side);
  if (cam && cam.id === e.id) { en.camera.position.copy(cam.p); en.controls.target.copy(cam.t); en.controls.update(); } else en.setView(en.side === 'back' ? 'back' : 'front', false);
}

/* ----------------------------------------------------------------- liaisons */
function bindProduct() {
  const e = C.catalog.find((x) => x.id === sel); if (!e) return;
  const a = C.shop.articles[e.id];
  const f = $('.ff'); if (!f) return;
  let t3 = null; const re3d = () => { clearTimeout(t3); t3 = setTimeout(preview, 350); };
  f.oninput = (ev) => {
    const t = ev.target, d = t.dataset;
    if (d.trimcm !== undefined) { e.trims ||= {}; e.trims.cuffCm = Math.max(1, +t.value || 6); markDirty(); return; }
    if (d.f === 'sideNames') return;
    if (d.f) {
      if (d.f === 'realHcm') e.realH = t.value ? (+t.value) / 100 : undefined;
      else if (d.f === 'hidden') e.hidden = t.checked;
      else if (d.f === 'section' || d.f === 'family') return; // traités dans onchange
      else { e[d.f] = t.value; if (d.f === 'name') { a.name = t.value; const it = $(`.it[data-sel="${CSS.escape(e.id)}"] b`); if (it) it.textContent = t.value; $('.ff-h h2').textContent = t.value; } }
      markDirty(); if (['realHcm', 'base', 'section'].includes(d.f)) re3d();
    } else if (d.z) { const [sd, k] = d.z.split('.'); e.print[sd][k] = toIn(t.value); markDirty(); re3d(); }
    else if (d.m) { const M = C.models[e.id]; M[d.m] = d.m === 'originalColors' ? t.checked : d.m === 'dy' ? toIn(t.value) : +t.value; markDirty(); re3d(); }
    else if (d.a === 'price') { const old = a.price; a.price = +t.value || 0; for (const z of a.sizes) if (+a.sp[z] === +old) a.sp[z] = a.price; markDirty(); }
    else if (d.sp !== undefined) { a.sp[d.sp] = +t.value || 0; markDirty(); }
    else if (d.sz !== undefined) { const i = +d.sz, old = a.sizes[i], nv = t.value.trim(); if (!nv || (nv !== old && a.sizes.includes(nv))) return; a.sp[nv] = a.sp[old]; delete a.sp[old]; a.sizes[i] = nv; const sp = t.closest('tr').querySelector('[data-sp]'); if (sp) sp.dataset.sp = nv; markDirty(); }
  };
  f.onchange = async (ev) => {
    const t = ev.target, d = t.dataset;
    if (d.zon) { if (t.checked) e.print[d.zon] = ZONE_DEF[d.zon](e); else delete e.print[d.zon]; markDirty(); render(); }
    else if (d.trimset) { e.trims ||= {}; if (t.value === 'auto') delete e.trims[d.trimset]; else e.trims[d.trimset] = t.value === 'on'; markDirty(); }
    else if (d.f === 'sideNames') { e.sideNames = t.value; markDirty(); render(); }
    else if (t.matches('[data-preset]') && t.value) { for (const z of t.value.split(',')) if (!a.sizes.includes(z)) { a.sizes.push(z); a.sp[z] = a.price; } markDirty(); render(); }
    else if (d.glb !== undefined && t.files[0]) await importGLB(e, t.files[0]);
    else if (d.f === 'section') {
      e.section = t.value; let f = C.families.find((x) => x.section === e.section);
      if (!f) { f = newFamily(e.familyLabel || e.name, e.section, e.icon); }
      e.family = f.key; e.familyLabel = f.label;
      const sc = C.sections.find((x) => x.key === e.section); if (sc && !C.models[e.id]) e.base = sc.base || e.base;
      markDirty(); render();
    } else if (d.f === 'family') {
      if (t.value === '__new') {
        const r = await ask({ title: 'Nouvelle sous-catégorie', text: `Dans la section « ${secLabel(e.section)} ».`, fields: [{ k: 'label', label: 'Nom de la sous-catégorie', value: '', placeholder: 'Ex. : Calot, Gilet, Pantalon de cuisine' }] });
        if (!r || !r.label.trim()) { render(); return; }
        const f = newFamily(r.label.trim(), e.section, e.icon); e.family = f.key; e.familyLabel = f.label;
      } else { const f = C.families.find((x) => x.key === t.value && x.section === e.section); if (f) { e.family = f.key; e.familyLabel = f.label; } }
      markDirty(); render();
    } else if (d.f === 'gender' || d.f === 'sleeve' || d.f === 'base') render();
  };
}
async function importGLB(e, file) {
  busy(`Lecture de ${file.name}…`);
  try {
    let buf = new Uint8Array(await file.arrayBuffer());
    if (String.fromCharCode(...buf.slice(0, 4)) !== 'glTF') throw new Error('Ce n’est pas un fichier .glb (CLO : Fichier ▸ Exporter ▸ glTF, format GLB).');
    const before = buf.length; let optimized = false;
    try {
      if (!window.PatronGLBOptimize) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'glb-optimizer.js'; s.onload = res; s.onerror = () => rej(new Error('optimiseur absent')); document.head.appendChild(s); });
      const out = await window.PatronGLBOptimize(buf.buffer.slice(0), (m) => busy('Optimisation : ' + m));
      if (out && out.length < buf.length) { buf = out; optimized = true; }
    } catch (er) { console.warn('optimisation ignorée', er); }
    busy('Enregistrement…');
    const r = await D.catalogue.saveModel(e.id, buf);
    const old = C.models[e.id] || {};
    C.models[e.id] = { rot: old.rot || 0, dy: old.dy || 0, scale: old.scale || 1, originalColors: !!old.originalColors, url: r.url, size: r.size, src: file.name, optimized };
    markDirty(); busy(false);
    const fmt = (n) => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} Ko` : `${(n / 1048576).toFixed(1)} Mo`;
    toast(optimized ? `Modèle installé et optimisé : ${fmt(before)} → ${fmt(r.size)}.` : 'Modèle installé.');
    render();
  } catch (er) { busy(false); toast(er.message, true); }
}

/* ----------------------------------------------------------------- actions */
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button'); if (!t) return;
  const d = t.dataset;
  if (d.tab) { tab = d.tab; if (engine) { engine.destroy(); engine = null; } render(); return; }
  if (t.closest('#dlg')) return;
  if (d.sel) { sel = d.sel; render(); return; }
  if (d.view && engine) { if (engine.g && engine.g.printAreas[d.view]) engine.setSide(d.view); engine.setView(d.view); return; }
  if (d.icon) { const e = cur(); e.icon = d.icon; markDirty(); document.querySelectorAll('.ico').forEach((b) => b.classList.toggle('on', b === t)); const ic = $(`.it.on .ic`); if (ic) ic.innerHTML = ICONS[d.icon].svg; return; }
  const e = cur(), a = e && C.shop.articles[e.id];
  if (d.szdel !== undefined) { const z = a.sizes.splice(+d.szdel, 1)[0]; delete a.sp[z]; markDirty(); render(); }
  else if (d.szup !== undefined) { const i = +d.szup; [a.sizes[i - 1], a.sizes[i]] = [a.sizes[i], a.sizes[i - 1]]; markDirty(); render(); }
  else if (d.cdel !== undefined) { const [L, i] = palOf(d.cdel); if (L === C.shop.colors && L.length <= 1) { toast('Gardez au moins une couleur de tissu.', true); return; } L.splice(i, 1); markDirty(); render(); }
  else if (d.cup !== undefined) { const [L, i] = palOf(d.cup); [L[i - 1], L[i]] = [L[i], L[i - 1]]; markDirty(); render(); }
  else if (d.act === 'addcolor') { (d.pal && d.pal !== 'body' ? C.shop.trimColors[d.pal] : C.shop.colors).push(['Nouvelle couleur', '#888888']); markDirty(); render(); }
  else if (d.act === 'copypal') { if (C.shop.trimColors[d.pal].length && !confirm('Remplacer cette liste par les couleurs du tissu ?')) return; C.shop.trimColors[d.pal] = C.shop.colors.map((x) => [x[0], x[1]]); markDirty(); render(); }
  else if (d.delier !== undefined) await actRefs('delier', e, t);
  else if (d.act) await act(d.act, e, a, t);
});
document.addEventListener('input', (ev) => {
  const t = ev.target, d = t.dataset;
  if (d.cn !== undefined) { const [L, i] = palOf(d.cn); L[i][0] = t.value; markDirty(); }
  else if (d.ch !== undefined) { const [L, i] = palOf(d.ch); L[i][1] = t.value; const c = t.closest('tr').querySelector('code'); if (c) c.textContent = t.value; markDirty(); }
  else if (d.s) { C.shop[d.s] = +t.value || 0; markDirty(); }
  else if (d.mo) { C.shop.money[d.mo] = d.mo === 'dec' ? +t.value : t.value; markDirty(); }
  else if (d.at) { C.atelier[d.at] = t.value; markDirty(); }
  else if (d.c) { C[d.c] = t.value; markDirty(); }
  else if (d.secl !== undefined) { C.sections[+d.secl].label = t.value; markDirty(); }
  else if (d.faml !== undefined) { const f = C.families[+d.faml]; f.label = t.value; for (const e of C.catalog) if (e.family === f.key && e.section === f.section) e.familyLabel = t.value; markDirty(); }
  else if (d.stf !== undefined) { C.staff[+d.stf] = t.value; markDirty(); }
  else if (d.co) { C.company[d.co] = t.value; markDirty(); if (d.co === 'address' || d.co === 'mf') { const miss = ['address', 'mf'].filter((k) => !C.company[k]); let w = $('.pane .warn'); if (!miss.length) { if (w) w.remove(); } else { if (!w) { w = document.createElement('p'); w.className = 'warn'; $('.pane h2').after(w); } w.textContent = 'À compléter avant d’émettre des factures : ' + miss.map((k) => ({ address: 'adresse', mf: 'matricule fiscal' }[k])).join(', ') + '.'; } } }
  else if (d.ge) { const k = d.ge; C.gestion[k] = t.type === 'checkbox' ? t.checked : ['tva', 'timbre', 'dueDays'].includes(k) ? +t.value || 0 : k === 'pricesTTC' ? t.value === '1' : k === 'paymentModes' ? t.value.split(',').map((x) => x.trim()).filter(Boolean) : t.value; markDirty(); }
});
document.addEventListener('change', async (ev) => {
  const t = ev.target, d = t.dataset;
  if (d.secb !== undefined) { C.sections[+d.secb].base = t.value; markDirty(); }
  else if (d.fams !== undefined) {
    const f = C.families[+d.fams], to = t.value; if (to === f.section) return;
    if (C.families.some((x) => x.key === f.key && x.section === to)) { toast('Cette section contient déjà une sous-catégorie avec ce nom.', true); render(); return; }
    for (const e of C.catalog) if (e.family === f.key && e.section === f.section) e.section = to;
    f.section = to; markDirty(); render();
  } else if (d.logo !== undefined && t.files[0]) {
    const file = t.files[0]; if (!/image\/(png|jpeg)/.test(file.type)) return toast('Logo : PNG ou JPG uniquement.', true);
    if (file.size > 600 * 1024) return toast('Logo trop lourd (600 Ko maximum).', true);
    const r = new FileReader(); r.onload = () => { C.company.logo = r.result; markDirty(); render(); }; r.readAsDataURL(file);
  } else if (d.counter) {
    const y = new Date().getFullYear(), v = Math.max(1, Math.floor(+t.value || 1));
    const used = await D.db.peek(d.counter, y);
    if (v < used && !confirm(`Le prochain numéro était ${used}. Revenir à ${v} peut créer des doublons de numéros. Continuer ?`)) { t.value = used; return; }
    await D.db.setCounter(d.counter, y, v); toast('Numérotation mise à jour (appliquée immédiatement).');
  }
});
const cur = () => C.catalog.find((x) => x.id === sel);
const palOf = (ref) => { const [k, i] = String(ref).includes(':') ? String(ref).split(':') : ['body', ref]; return [k === 'body' ? C.shop.colors : C.shop.trimColors[k], +i]; };
async function act(k, e, a, t) {
  if (ERP && ['refadd', 'relier-go', 'relier-x'].includes(k)) return actRefs(k, e, t);
  if (k === 'add') {
    const sec0 = e ? e.section : (C.sections[0] && C.sections[0].key);
    const r = await ask({ title: ERP ? 'Nouveau modèle 3D' : 'Nouveau produit', fields: [
      { k: 'name', label: ERP ? 'Nom du modèle 3D' : 'Nom du produit', value: '', placeholder: 'Ex. : Polo homme manches courtes' },
      { k: 'section', label: 'Section', type: 'select', value: sec0, options: C.sections.map((x) => [x.key, x.label]) },
      { k: 'family', label: 'Sous-catégorie', type: 'select', value: e ? e.family : '', dependsOn: 'section', options: (v) => [...C.families.filter((f) => f.section === v.section).map((f) => [f.key, f.label]), ['__new', '＋ Nouvelle sous-catégorie (même nom que le produit)']] },
    ] });
    if (!r || !r.name.trim()) return;
    const name = r.name.trim(), sec = r.section;
    let id = slug(name), n = 2; while (C.catalog.some((x) => x.id === id)) id = slug(name) + '_' + n++;
    let fam = C.families.find((f) => f.key === r.family && f.section === sec);
    if (!fam) fam = newFamily(name, sec, 'tee_h_mc');
    const scb = (C.sections.find((x) => x.key === sec) || {}).base;
    C.catalog.push({ id, name, section: sec, icon: fam.icon || 'tee_h_mc', base: scb || BASE_OF[sec] || 'tee_h', family: fam.key, familyLabel: fam.label, gender: '', sleeve: '', style: '',
      print: { front: { wIn: 4, hIn: 4, gTop: 5.2, offsetIn: 3.6 }, back: { wIn: 12, hIn: 14, gTop: 3.4, offsetIn: 0 } } });
    C.shop.articles[id] = { name, price: 0, sizes: ['S', 'M', 'L', 'XL', 'XXL'], sp: { S: 0, M: 0, L: 0, XL: 0, XXL: 0 } };
    sel = id; markDirty(); render();
    if (ERP) toast('Modèle ajouté : réglez-le puis cliquez sur « Enregistrer » ; vous pourrez ensuite le relier à une référence.');
  } else if (k === 'dup' && e) {
    let id = e.id + '_copie', n = 2; while (C.catalog.some((x) => x.id === id)) id = e.id + '_copie' + n++;
    const ne = JSON.parse(JSON.stringify(e)); ne.id = id; ne.name = e.name + ' (copie)';
    C.catalog.splice(C.catalog.indexOf(e) + 1, 0, ne);
    C.shop.articles[id] = JSON.parse(JSON.stringify(a)); C.shop.articles[id].name = ne.name;
    if (C.models[e.id]) C.models[id] = { ...C.models[e.id] };
    sel = id; markDirty(); render();
    if (ERP) toast('Copie créée (sans références reliées). Enregistrez-la avant de la relier.');
  } else if (k === 'del' && e) {
    if (!(await supprimerModele(e))) return;
    C.catalog.splice(C.catalog.indexOf(e), 1); delete C.shop.articles[e.id]; delete C.models[e.id];
    sel = C.catalog[0] && C.catalog[0].id; markDirty(); render();
  } else if (k === 'rmglb' && e) { if (!confirm('Retirer le modèle 3D ? Le studio affichera la forme simplifiée.')) return; delete C.models[e.id]; markDirty(); render(); }
  else if (k === 'addsize') { const r = await ask({ title: 'Nouvelle taille', fields: [{ k: 'z', label: 'Taille', placeholder: 'Ex. : XL, 44, Taille unique' }] }); let z = r && r.z; if (!z) return; z = z.trim(); if (a.sizes.includes(z)) return toast('Cette taille existe déjà.', true); a.sizes.push(z); a.sp[z] = a.price; markDirty(); render(); }
  else if (k === 'sameprice') { for (const z of a.sizes) a.sp[z] = a.price; markDirty(); render(); }
  else if (await actCats(k)) return;
  else if (k === 'addcolor') { C.shop.colors.push(['Nouvelle couleur', '#888888']); markDirty(); render(); }
  else if (k === 'export') { busy('Export…'); try { const r = await D.catalogue.exportFile(clean()); busy(false); if (r && r.path) toast('Catalogue exporté : ' + r.path); } catch (er) { busy(false); toast(er.message, true); } }
  else if (k === 'import') { try { const r = await D.catalogue.importFile(); if (r && r.catalogue) { C = normalize(r.catalogue); sel = C.catalog[0] && C.catalog[0].id; markDirty(); tab = 'products'; render(); toast('Catalogue importé. Cliquez sur « Enregistrer » pour l’appliquer.'); } } catch (er) { toast('Import impossible : ' + er.message, true); } }
  else if (k === 'reset') { if (!confirm('Revenir au catalogue d’origine ? Vos produits, modèles 3D et prix personnalisés seront effacés.')) return; try { await D.catalogue.reset(); } catch (er) { return toast(er.message, true); } dirty = false; await load(); toast('Catalogue d’origine rétabli.'); }
}
function clean() {
  const c = JSON.parse(JSON.stringify(C));
  for (const e of c.catalog) { const f = c.families.find((x) => x.key === e.family && x.section === e.section); if (f) { e.familyLabel = f.label; if (f.icon) e.familyIcon = f.icon; else delete e.familyIcon; } }
  c.families = c.families.filter((f) => c.sections.some((x) => x.key === f.section));
  for (const e of c.catalog) { const a = c.shop.articles[e.id]; if (a) { a.name = e.name; a.price = Math.min(...a.sizes.map((z) => +a.sp[z]).filter((v) => !isNaN(v)), a.price || Infinity); if (!isFinite(a.price)) a.price = 0; } }
  for (const id of Object.keys(c.shop.articles)) if (!c.catalog.some((e) => e.id === id)) delete c.shop.articles[id];
  for (const id of Object.keys(c.models)) if (!c.catalog.some((e) => e.id === id)) delete c.models[id];
  c.staff = c.staff.map((x) => String(x).trim()).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
  return c;
}
async function save() {
  const c = clean();
  const bad = c.catalog.filter((e) => !(c.shop.articles[e.id] && c.shop.articles[e.id].sizes.length));
  if (bad.length) return toast(`Ajoutez au moins une taille à : ${bad.map((e) => e.name).join(', ')}.`, true);
  busy('Enregistrement…');
  try { await D.catalogue.save(c); C = normalize(c); memoSaved(C); dirty = false; $('#save').disabled = true; $('#save').classList.remove('pulse'); $('#state').textContent = ERP ? 'Paramètres produit 3D' : 'Catalogue personnalisé'; busy(false); if (ERP) render(); toast(IN_WIN ? 'Paramètres enregistrés et envoyés au studio.' : 'Paramètres enregistrés. Ils s’appliquent au studio dès que vous y revenez.'); if (D.notify) D.notify('catalogue-saved'); }
  catch (er) { busy(false); if (er.code === 'modele_utilise') return modelesRefuses(er); toast('Enregistrement impossible : ' + er.message, true); }
}
$('#save').onclick = save;
const IN_WIN = /[?&]win=1/.test(location.search); // v3.2 : fenêtre séparée (la commande du studio reste ouverte)
if (IN_WIN) { $('#back').textContent = 'Fermer'; $('#back').title = 'Fermer la fenêtre des paramètres'; }
$('#back').onclick = () => { if (dirty && !confirm('Des modifications ne sont pas enregistrées. Fermer sans enregistrer ?')) return; dirty = false; if (IN_WIN) window.close(); else location.href = 'index.html'; };
window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (dirty) save(); } });
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

/* ----------------------------------------------------------------- utilitaires */
/* ----------------------------------------------------------------- v3.2 : sections, sous-catégories, staff, société */
const secLabel = (k) => (C.sections.find((x) => x.key === k) || {}).label || k;
const famCount = (f) => C.catalog.filter((e) => e.family === f.key && e.section === f.section).length;
function newFamily(label, section, icon) {
  let key = slug(label), n = 2; while (C.families.some((x) => x.key === key && x.section === section)) key = slug(label) + '_' + n++;
  const f = { key, section, label, icon: icon || '' }; C.families.push(f); return f;
}
const icoOf = (k) => (ICONS[k] || ICONS.tee_h_mc || {}).svg || '';
function categoriesView() {
  const secRows = C.sections.map((sc, i) => { const n = C.catalog.filter((e) => e.section === sc.key).length, nf = C.families.filter((f) => f.section === sc.key).length;
    return `<tr><td><input data-secl="${i}" value="${esc(sc.label)}" aria-label="Nom de la section"></td>
      <td><select data-secb="${i}" aria-label="Forme 3D par défaut">${Object.entries(BASES).map(([k, l]) => `<option value="${k}" ${sc.base === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
      <td class="mute small">${nf} sous-cat. · ${n} produit${n > 1 ? 's' : ''}</td>
      <td class="r"><button class="ib" data-secup="${i}" ${i ? '' : 'disabled'} title="Monter">↑</button><button class="ib" data-secdel="${i}" title="Supprimer la section">✕</button></td></tr>`; }).join('');
  const famBlocks = C.sections.map((sc) => { const L = C.families.map((f, i) => [f, i]).filter(([f]) => f.section === sc.key);
    return `<div class="fam-sec"><div class="fam-sh"><b>${esc(sc.label)}</b><button class="btn sm ghost" data-famadd="${esc(sc.key)}">+ Sous-catégorie</button></div>
      ${L.length ? `<table class="sz fam"><thead><tr><th>Icône</th><th>Nom</th><th>Section</th><th>Produits</th><th></th></tr></thead><tbody>${L.map(([f, i], j) => { const n = famCount(f);
        return `<tr><td><button class="ico mini" data-famico="${i}" title="Changer l’icône">${icoOf(f.icon || (C.catalog.find((e) => e.family === f.key && e.section === f.section) || {}).icon)}</button></td>
        <td><input data-faml="${i}" value="${esc(f.label)}" aria-label="Nom de la sous-catégorie"></td>
        <td><select data-fams="${i}" aria-label="Section">${C.sections.map((x) => `<option value="${esc(x.key)}" ${x.key === f.section ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></td>
        <td>${n ? `<button class="linkb" data-famgo="${i}">${n} produit${n > 1 ? 's' : ''}</button>` : '<span class="mute small">vide</span>'}</td>
        <td class="r"><button class="ib" data-famup="${i}" ${j ? '' : 'disabled'} title="Monter">↑</button><button class="ib" data-famdel="${i}" title="Supprimer">✕</button></td></tr>`; }).join('')}</tbody></table>` : '<p class="hint">Aucune sous-catégorie dans cette section.</p>'}</div>`; }).join('');
  return `<div class="pane wide"><h2>Sections</h2>
    <p class="hint">Les grands onglets du studio (ex. : Hauts, Bas, Restauration, Hôtellerie). L’ordre ici est l’ordre d’affichage. Une section vide n’apparaît pas dans le studio.</p>
    <table class="sz sec"><thead><tr><th>Nom</th><th>Forme 3D par défaut (sans GLB)</th><th>Contenu</th><th></th></tr></thead><tbody>${secRows}</tbody></table>
    <button class="btn sm ghost" data-act="secadd">+ Ajouter une section</button>
    <h2>Sous-catégories</h2>
    <p class="hint">Les boutons de produits dans chaque section (ex. : Polo, T-shirt, Veste de chef). Renommer ou changer la section met à jour tous les produits concernés.</p>
    ${famBlocks}</div>`;
}
function staffView() {
  return `<div class="pane"><h2>Staff — équipes du client</h2>
    <p class="hint">Le staff, c’est l’équipe ou le service du client concerné par une fiche technique (pour un hôtel : JARDIN, RÉCEPTION, HOUSEKEEPING…). Cette liste est proposée dans une <b>liste déroulante</b> quand vous ajoutez un produit à la commande, et le choix est imprimé dans la case « Service / Staff » de la fiche technique.</p>
    <table class="sz staff"><thead><tr><th>#</th><th>Nom du staff</th><th></th></tr></thead><tbody>
    ${C.staff.map((x, i) => `<tr><td class="mute small">${i + 1}</td><td><input data-stf="${i}" value="${esc(x)}" aria-label="Nom du staff"></td><td class="r"><button class="ib" data-stup="${i}" ${i ? '' : 'disabled'} title="Monter">↑</button><button class="ib" data-stdel="${i}" title="Supprimer">✕</button></td></tr>`).join('') || '<tr><td colspan="3" class="mute">Liste vide.</td></tr>'}</tbody></table>
    <div class="row"><button class="btn sm ghost" data-act="stadd">+ Ajouter un staff</button><button class="btn sm ghost" data-act="stsort">Trier A → Z</button><button class="btn sm ghost" data-act="sthotel">Ajouter la liste type « hôtel »</button></div>
    <h2>Staff par défaut</h2>
    <div class="g2"><label>Présélectionné à chaque nouveau produit<select data-at="service"><option value="">— Aucun —</option>${C.staff.map((x) => `<option ${C.atelier.service === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div></div>`;
}
function companyView() {
  const co = C.company, g = C.gestion, miss = ['address', 'mf'].filter((k) => !co[k]);
  const f = (k, l, ph = '', w2 = false) => `<label class="${w2 ? 'w2' : ''}">${l}<input data-co="${k}" value="${esc(co[k] || '')}" placeholder="${esc(ph)}"></label>`;
  const y = new Date().getFullYear();
  const cnt = (k, l, pk) => `<label>${l}<span class="pfx"><input data-ge="${pk}" value="${esc(g[pk])}" aria-label="Préfixe"><b>-${y}-</b><input type="number" min="1" step="1" data-counter="${k}" value="" aria-label="Prochain numéro"></span></label>`;
  return `<div class="pane"><h2>Société (en-tête des BL, factures et reçus)</h2>
    ${miss.length ? `<p class="warn">À compléter avant d’émettre des factures : ${miss.map((k) => ({ address: 'adresse', mf: 'matricule fiscal' }[k])).join(', ')}.</p>` : ''}
    <div class="g2">${f('name', 'Raison sociale')}${f('mf', 'Matricule fiscal', 'Ex. : 1234567/A/M/000')}
      ${f('address', 'Adresse', 'Rue, zone industrielle…', true)}${f('city', 'Code postal et ville', 'Ex. : 4000 Sousse')}${f('rc', 'Registre du commerce', '')}
      ${f('phone', 'Téléphone')}${f('email', 'E-mail')}${f('web', 'Site web')}${f('bank', 'Banque', '')}${f('rib', 'RIB (20 chiffres)', '', true)}</div>
    <div class="lbl">Logo (PNG ou JPG)</div>
    <div class="glb">${co.logo ? `<img src="${esc(co.logo)}" alt="" class="logo-pv"><button class="btn sm ghost" data-act="rmlogo">Retirer</button>` : '<span class="mute">Aucun logo : le nom de la société est écrit en en-tête.</span>'}
      <label class="btn sm">${co.logo ? 'Remplacer' : 'Choisir une image'}<input type="file" accept="image/png,image/jpeg" data-logo hidden></label></div>
    <h2>Numérotation automatique</h2>
    <p class="hint">Format : préfixe-année-numéro (ex. : ${esc(g.orderPrefix)}-${y}-0001). La numérotation repart à 1 chaque année. Le prochain numéro s’applique immédiatement.</p>
    <div class="g2">${cnt('order', 'Commandes', 'orderPrefix')}${cnt('bl', 'Bons de livraison', 'blPrefix')}${cnt('invoice', 'Factures', 'invoicePrefix')}${cnt('receipt', 'Reçus d’avance', 'receiptPrefix')}</div>
    <h2>Factures</h2>
    <div class="g2"><label>Les prix du catalogue sont<select data-ge="pricesTTC"><option value="1" ${g.pricesTTC ? 'selected' : ''}>TTC (TVA comprise)</option><option value="0" ${g.pricesTTC ? '' : 'selected'}>HT (hors taxe)</option></select></label>
      <label>Taux de TVA<input type="number" step="0.5" min="0" max="30" data-ge="tva" value="${g.tva}"><i>%</i></label>
      <label>Droit de timbre par facture<input type="number" step="0.1" min="0" data-ge="timbre" value="${g.timbre}"><i>DT</i></label>
      <label>Échéance de paiement<input type="number" step="1" min="0" data-ge="dueDays" value="${g.dueDays}"><i>jours</i></label>
      <label class="w2">Modes de paiement (séparés par des virgules)<input data-ge="paymentModes" value="${esc(g.paymentModes.join(', '))}"></label>
      <label class="w2">Mention en bas de facture<input data-ge="invoiceNote" value="${esc(g.invoiceNote)}" placeholder="Ex. : Pénalités de retard… / Exonération TVA selon…"></label>
      <label class="chk w2"><input type="checkbox" data-ge="showAdvanceOnSheet" ${g.showAdvanceOnSheet ? 'checked' : ''}> Indiquer l’avance reçue en bas de la fiche technique</label></div>
    <p class="hint">Vérifiez le taux de TVA et le droit de timbre en vigueur avec votre comptable (valeurs proposées : 19 % et 1 DT).</p></div>`;
}
async function loadCounters() {
  if (!D.db) return; const y = new Date().getFullYear();
  for (const el of document.querySelectorAll('[data-counter]')) el.value = await D.db.peek(el.dataset.counter, y);
}
async function pickIcon(cur) {
  return ask({ title: 'Choisir une icône', fields: [{ k: 'icon', type: 'icons', value: cur }] });
}
async function actCats(k) {
  const ds = (window.__lastBtn || {}).dataset || {};
  if (k === 'secadd') {
    const r = await ask({ title: 'Nouvelle section', fields: [{ k: 'label', label: 'Nom de la section', placeholder: 'Ex. : Hôtellerie, Médical, Sport' }, { k: 'base', label: 'Forme 3D par défaut (sans GLB)', type: 'select', value: 'tee_h', options: Object.entries(BASES) }] });
    if (!r || !r.label.trim()) return true;
    let key = slug(r.label), n = 2; while (C.sections.some((x) => x.key === key)) key = slug(r.label) + '_' + n++;
    C.sections.push({ key, label: r.label.trim(), base: r.base }); markDirty(); render(); toast('Section ajoutée. Ajoutez-y une sous-catégorie puis des produits.'); return true;
  }
  if (k === 'stadd') { const r = await ask({ title: 'Nouveau staff', fields: [{ k: 'v', label: 'Nom', placeholder: 'Ex. : SPA, SÉCURITÉ, BAR' }] }); if (r && r.v.trim()) { if (C.staff.includes(r.v.trim())) toast('Ce staff existe déjà.', true); else { C.staff.push(r.v.trim()); markDirty(); render(); } } return true; }
  if (k === 'stsort') { C.staff.sort((a, b) => a.localeCompare(b, 'fr')); markDirty(); render(); return true; }
  if (k === 'sthotel') { let n = 0; for (const x of DEFAULT_STAFF) if (!C.staff.includes(x)) { C.staff.push(x); n++; } markDirty(); render(); toast(n ? `${n} staff ajouté${n > 1 ? 's' : ''}.` : 'La liste contient déjà tous les staffs type hôtel.'); return true; }
  if (k === 'rmlogo') { C.company.logo = ''; markDirty(); render(); return true; }
  return false;
}
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button'); if (!t || t.closest('#dlg')) return; window.__lastBtn = t;
  const d = t.dataset;
  if (d.secup !== undefined) { const i = +d.secup, L = C.sections; [L[i - 1], L[i]] = [L[i], L[i - 1]]; markDirty(); render(); }
  else if (d.secdel !== undefined) {
    const sc = C.sections[+d.secdel]; if (C.sections.length < 2) return toast('Il faut garder au moins une section.', true);
    const prods = C.catalog.filter((e) => e.section === sc.key), fams = C.families.filter((f) => f.section === sc.key);
    if (prods.length || fams.length) {
      const r = await ask({ title: `Supprimer la section « ${sc.label} »`, text: `Elle contient ${fams.length} sous-catégorie(s) et ${prods.length} produit(s). Où les déplacer ?`, fields: [{ k: 'to', label: 'Déplacer vers la section', type: 'select', value: '', options: C.sections.filter((x) => x !== sc).map((x) => [x.key, x.label]) }], okLabel: 'Déplacer et supprimer', danger: true });
      if (!r) return;
      for (const f of fams) { let key = f.key, n = 2; while (C.families.some((x) => x !== f && x.key === key && x.section === r.to)) key = f.key + '_' + n++; for (const e of prods) if (e.family === f.key) { e.family = key; } f.key = key; f.section = r.to; }
      for (const e of prods) e.section = r.to;
    } else if (!confirm(`Supprimer la section « ${sc.label} » ?`)) return;
    C.sections.splice(C.sections.indexOf(sc), 1); markDirty(); render();
  }
  else if (d.famadd !== undefined) {
    const r = await ask({ title: 'Nouvelle sous-catégorie', text: `Dans la section « ${secLabel(d.famadd)} ».`, fields: [{ k: 'label', label: 'Nom', placeholder: 'Ex. : Calot, Gilet, Blouse' }, { k: 'icon', label: 'Icône', type: 'icons', value: 'tee_h_mc' }] });
    if (!r || !r.label.trim()) return; newFamily(r.label.trim(), d.famadd, r.icon); markDirty(); render(); toast('Sous-catégorie ajoutée. Elle apparaîtra dans le studio dès qu’un produit y sera rangé.');
  }
  else if (d.famico !== undefined) { const f = C.families[+d.famico]; const r = await pickIcon(f.icon); if (r && r.icon) { f.icon = r.icon; markDirty(); render(); } }
  else if (d.famup !== undefined) { const i = +d.famup, f = C.families[i]; let j = i - 1; while (j >= 0 && C.families[j].section !== f.section) j--; if (j >= 0) { C.families.splice(i, 1); C.families.splice(j, 0, f); markDirty(); render(); } }
  else if (d.famgo !== undefined) { const f = C.families[+d.famgo]; const e = C.catalog.find((x) => x.family === f.key && x.section === f.section); if (e) { sel = e.id; tab = 'products'; render(); } }
  else if (d.famdel !== undefined) {
    const f = C.families[+d.famdel], prods = C.catalog.filter((e) => e.family === f.key && e.section === f.section);
    if (prods.length) {
      const others = C.families.filter((x) => x !== f);
      const r = await ask({ title: `Supprimer « ${f.label} »`, text: `${prods.length} produit(s) sont rangés dans cette sous-catégorie : ${prods.map((e) => e.name).slice(0, 6).join(', ')}${prods.length > 6 ? '…' : ''}.`, fields: [{ k: 'to', label: 'Que faire des produits ?', type: 'select', value: '', options: [...others.map((x) => [x.section + '|' + x.key, `Déplacer vers ${secLabel(x.section)} › ${x.label}`]), ['__del', `Supprimer aussi les ${prods.length} produit(s)`]] }], okLabel: 'Supprimer', danger: true });
      if (!r) return;
      if (r.to === '__del') { if (!confirm(`Supprimer définitivement ${prods.length} produit(s) et leurs modèles 3D ?`)) return; for (const e of prods) { C.catalog.splice(C.catalog.indexOf(e), 1); delete C.shop.articles[e.id]; delete C.models[e.id]; } if (!C.catalog.some((x) => x.id === sel)) sel = C.catalog[0] && C.catalog[0].id; }
      else { const [sec, key] = r.to.split('|'), tf = C.families.find((x) => x.key === key && x.section === sec); for (const e of prods) { e.section = sec; e.family = key; e.familyLabel = tf.label; } }
    } else if (!confirm(`Supprimer la sous-catégorie « ${f.label} » ?`)) return;
    C.families.splice(C.families.indexOf(f), 1); markDirty(); render();
  }
  else if (d.stup !== undefined) { const i = +d.stup, L = C.staff; [L[i - 1], L[i]] = [L[i], L[i - 1]]; markDirty(); render(); }
  else if (d.stdel !== undefined) { const x = C.staff[+d.stdel]; if (!confirm(`Retirer « ${x} » de la liste ? Les commandes déjà enregistrées gardent ce nom.`)) return; C.staff.splice(+d.stdel, 1); if (C.atelier.service === x) C.atelier.service = ''; markDirty(); render(); }
});

/* ---- fenêtre de saisie (remplace prompt(), non pris en charge par Electron) */
function ask({ title, text = '', fields = [], okLabel = 'Valider', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('#dlg'), v = {};
    for (const f of fields) v[f.k] = f.value ?? (f.type === 'select' ? '' : '');
    const opts = (f) => (typeof f.options === 'function' ? f.options(v) : f.options) || [];
    const draw = () => {
      for (const f of fields) if (f.type === 'select') { const o = opts(f); if (o.length && !o.some(([k]) => k === v[f.k])) v[f.k] = o[0][0]; }
      dlg.innerHTML = `<form class="dlg-b" novalidate><h3>${esc(title)}</h3>${text ? `<p class="hint">${esc(text)}</p>` : ''}
        ${fields.map((f) => f.type === 'select' ? `<label>${esc(f.label)}<select data-k="${f.k}">${opts(f).map(([k, l]) => `<option value="${esc(k)}" ${k === v[f.k] ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
          : f.type === 'icons' ? `${f.label ? `<div class="lbl">${esc(f.label)}</div>` : ''}<div class="icons">${ICON_LIST.map(([k, ic]) => `<button type="button" class="ico ${v[f.k] === k ? 'on' : ''}" data-ik="${f.k}" data-iv="${k}" title="${esc(ic.label)}">${ic.svg}</button>`).join('')}</div>`
          : `<label>${esc(f.label)}<input data-k="${f.k}" value="${esc(v[f.k])}" placeholder="${esc(f.placeholder || '')}" autocomplete="off"></label>`).join('')}
        <div class="row dlg-f"><button type="button" class="btn ghost" data-x>Annuler</button><button type="submit" class="btn ${danger ? 'danger-f' : ''}">${esc(okLabel)}</button></div></form>`;
      const first = dlg.querySelector('input[data-k],select[data-k]'); if (first) setTimeout(() => first.focus(), 30);
    };
    const done = (r) => { dlg.hidden = true; dlg.innerHTML = ''; dlg.oninput = dlg.onchange = dlg.onclick = dlg.onsubmit = null; window.removeEventListener('keydown', esc_); resolve(r); };
    const esc_ = (e) => { if (e.key === 'Escape') done(null); };
    dlg.oninput = (e) => { const k = e.target.dataset.k; if (k) v[k] = e.target.value; };
    dlg.onchange = (e) => { const k = e.target.dataset.k; if (k) { v[k] = e.target.value; if (fields.some((f) => f.dependsOn === k)) draw(); } };
    dlg.onclick = (e) => { const b = e.target.closest('button'); if (!b) { if (e.target === dlg) done(null); return; } if (b.hasAttribute('data-x')) done(null); else if (b.dataset.ik) { v[b.dataset.ik] = b.dataset.iv; dlg.querySelectorAll(`[data-ik="${b.dataset.ik}"]`).forEach((x) => x.classList.toggle('on', x === b)); } };
    dlg.onsubmit = (e) => { e.preventDefault(); done({ ...v }); };
    window.addEventListener('keydown', esc_);
    dlg.hidden = false; draw();
  });
}
window.__ask = ask;

function busy(m) { const b = $('#busy'); if (!m) { b.hidden = true; return; } b.hidden = false; $('#busy span').textContent = m; }
let tt; function toast(m, err) { const t = $('#toast'); t.textContent = m; t.className = 'show' + (err ? ' err' : ''); clearTimeout(tt); tt = setTimeout(() => { t.className = ''; }, err ? 6000 : 3800); }

loadWebFonts();
if (!D || !D.catalogue) { document.body.innerHTML = '<p style="padding:40px;font:16px system-ui">Les paramètres sont disponibles uniquement dans l’application Windows Uniform Studio 3D.</p>'; }
else load().catch((e) => toast('Chargement impossible : ' + e.message, true));
