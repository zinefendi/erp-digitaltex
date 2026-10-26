// Patron Studio — article catalogue + GLB (CLO3D export) pipeline with projected printing
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { MATERIALS, shade } from './garments.js';

const IN = 0.0254;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (t) => t * t * (3 - 2 * t);

/*
 * Each article: print zones in inches. gTop = distance from the top of the 3D model to the
 * top of the zone; offsetIn = horizontal shift (+ = wearer's left chest, viewer's right).
 * clo = the free CLO-SET CONNECT item to export as GLB for this slot.
 */
export const ARTICLES = {
  polo_h: { name: 'Polo homme manches courtes', group: 'Hauts', section: 'haut', family: 'polo', familyLabel: 'Polo', gender: 'h', sleeve: 'mc', icon: 'polo_h_mc', fallback: 'tee', realH: 0.74, sides: ['front', 'back'],
    print: { front: { wIn: 4, hIn: 4, gTop: 5.2, offsetIn: 3.6 }, back: { wIn: 12, hIn: 14, gTop: 3.4 } },
    procPrint: { front: { wIn: 4, hIn: 4, topIn: 3.2, offsetIn: 3.6 }, back: { wIn: 12, hIn: 14, topIn: 2.4 } },
    clo: { id: '15fbcad9d5394559ab6b83a7180f11ec', name: 'MV2 Polo Shirt' } },
  polo_f: { name: 'Polo femme manches courtes', group: 'Hauts', section: 'haut', family: 'polo', familyLabel: 'Polo', gender: 'f', sleeve: 'mc', icon: 'polo_f_mc', fallback: 'tee_f', realH: 0.66, sides: ['front', 'back'],
    print: { front: { wIn: 3.5, hIn: 3.5, gTop: 5, offsetIn: 3.2 }, back: { wIn: 11, hIn: 12, gTop: 3.2 } },
    procPrint: { front: { wIn: 3.5, hIn: 3.5, topIn: 3, offsetIn: 3.2 }, back: { wIn: 11, hIn: 12, topIn: 2.2 } },
    clo: { id: '7ea33af828364cca84663958d4d29ce2', name: 'FV2 Polo Shirt' } },
  tee_h: { name: 'T-shirt homme manches courtes', group: 'Hauts', section: 'haut', family: 'tshirt', familyLabel: 'T-shirt', gender: 'h', sleeve: 'mc', icon: 'tee_h_mc', fallback: 'tee', realH: 0.74, sides: ['front', 'back'],
    print: { front: { wIn: 12, hIn: 16, gTop: 5.4 }, back: { wIn: 12, hIn: 16, gTop: 3.2 } },
    procPrint: { front: { wIn: 12, hIn: 16, topIn: 3.2 }, back: { wIn: 12, hIn: 16, topIn: 2.2 } },
    clo: { id: '6580b3ac7f7d42bdb985aa7d132282e5', name: 'MV2 Basic Crewneck T-Shirt' } },
  tee_f: { name: 'T-shirt femme manches courtes', group: 'Hauts', section: 'haut', family: 'tshirt', familyLabel: 'T-shirt', gender: 'f', sleeve: 'mc', icon: 'tee_f_mc', fallback: 'tee_f', realH: 0.66, sides: ['front', 'back'],
    print: { front: { wIn: 10, hIn: 13, gTop: 5 }, back: { wIn: 10, hIn: 14, gTop: 3 } },
    procPrint: { front: { wIn: 10, hIn: 13, topIn: 3 }, back: { wIn: 10, hIn: 14, topIn: 2 } },
    clo: { id: '1228354d874c40e189bd366148041759', name: 'FV2 Crewneck T-Shirt' } },
  polo_h_ml: { name: 'Polo homme manches longues', group: 'Hauts', section: 'haut', family: 'polo', familyLabel: 'Polo', gender: 'h', sleeve: 'ml', icon: 'polo_h_ml', fallback: 'longsleeve', realH: 0.74, sides: ['front', 'back'],
    print: { front: { wIn: 4, hIn: 4, gTop: 5.2, offsetIn: 3.6 }, back: { wIn: 12, hIn: 14, gTop: 3.4 } },
    procPrint: { front: { wIn: 4, hIn: 4, topIn: 3.2, offsetIn: 3.6 }, back: { wIn: 12, hIn: 14, topIn: 2.4 } } },
  polo_f_ml: { name: 'Polo femme manches longues', group: 'Hauts', section: 'haut', family: 'polo', familyLabel: 'Polo', gender: 'f', sleeve: 'ml', icon: 'polo_f_ml', fallback: 'longsleeve', realH: 0.66, sides: ['front', 'back'],
    print: { front: { wIn: 3.5, hIn: 3.5, gTop: 5, offsetIn: 3.2 }, back: { wIn: 11, hIn: 12, gTop: 3.2 } },
    procPrint: { front: { wIn: 3.5, hIn: 3.5, topIn: 3, offsetIn: 3.2 }, back: { wIn: 11, hIn: 12, topIn: 2.2 } } },
  tee_h_ml: { name: 'T-shirt homme manches longues', group: 'Hauts', section: 'haut', family: 'tshirt', familyLabel: 'T-shirt', gender: 'h', sleeve: 'ml', icon: 'tee_h_ml', fallback: 'longsleeve', realH: 0.74, sides: ['front', 'back'],
    print: { front: { wIn: 12, hIn: 16, gTop: 5.4 }, back: { wIn: 12, hIn: 16, gTop: 3.2 } },
    procPrint: { front: { wIn: 12, hIn: 16, topIn: 3.2 }, back: { wIn: 12, hIn: 16, topIn: 2.2 } } },
  tee_f_ml: { name: 'T-shirt femme manches longues', group: 'Hauts', section: 'haut', family: 'tshirt', familyLabel: 'T-shirt', gender: 'f', sleeve: 'ml', icon: 'tee_f_ml', fallback: 'longsleeve', realH: 0.7, sides: ['front', 'back'],
    print: { front: { wIn: 10, hIn: 13, gTop: 5 }, back: { wIn: 10, hIn: 14, gTop: 3 } },
    procPrint: { front: { wIn: 10, hIn: 13, topIn: 3 }, back: { wIn: 10, hIn: 14, topIn: 2 } } },
  sweat: { name: 'Sweat col rond', group: 'Hauts', section: 'haut', family: 'sweat', familyLabel: 'Sweat', style: 'Col rond', icon: 'sweat', fallback: 'sweatshirt', realH: 0.7, sides: ['front', 'back'],
    print: { front: { wIn: 12, hIn: 12, gTop: 5 }, back: { wIn: 12, hIn: 15, gTop: 3.6 } },
    procPrint: { front: { wIn: 12, hIn: 12, topIn: 3.2 }, back: { wIn: 12, hIn: 15, topIn: 2.6 } } },
  hoodie: { name: 'Sweat à capuche', group: 'Hauts', section: 'haut', family: 'sweat', familyLabel: 'Sweat', style: 'Capuche', icon: 'hoodie', fallback: 'hoodie', realH: 0.72, sides: ['front', 'back'],
    print: { front: { wIn: 12, hIn: 9, gTop: 6 }, back: { wIn: 12, hIn: 12, gTop: 9 } },
    procPrint: { front: { wIn: 12, hIn: 9, topIn: 3.8 }, back: { wIn: 12, hIn: 12, topIn: 7.6 } } },
  veste: { name: 'Veste zippée', group: 'Hauts', section: 'haut', family: 'veste', familyLabel: 'Veste', icon: 'veste', fallback: 'ziphoodie', realH: 0.72, sides: ['front', 'back'],
    print: { front: { wIn: 4, hIn: 4, gTop: 5.6, offsetIn: 4.2 }, back: { wIn: 12, hIn: 12, gTop: 9 } },
    procPrint: { front: { wIn: 4, hIn: 4, topIn: 3.6, offsetIn: 4.2 }, back: { wIn: 12, hIn: 12, topIn: 7.6 } } },
  bermuda: { name: 'Bermuda', group: 'Bas', section: 'bas', family: 'bermuda', familyLabel: 'Bermuda', icon: 'bermuda', fallback: 'proc:bermuda', realH: 0.56, sides: ['front', 'back'],
    print: { front: { wIn: 4, hIn: 4, gTop: 5, offsetIn: 4.2 }, back: { wIn: 6, hIn: 3.5, gTop: 2.5 } },
    clo: { id: 'a97f99ef5fa94c6497ac2f45609aebd6', name: 'FV2 Bermuda Shorts (ou MV2 Denim Bermuda Shorts)' } },
  cap: { name: 'Casquette', group: 'Accessoires', section: 'accessoire', family: 'casquette', familyLabel: 'Casquette', icon: 'cap', fallback: 'cap', realH: 0.14, fitBy: 'width', realW: 0.2, sides: ['front', 'back'],
    print: { front: { wIn: 4.5, hIn: 2.2, gTop: 1.3 }, back: { wIn: 3, hIn: 1.2, gTop: 2.6 } },
    clo: { id: 'c2b023d2c3194e2488fc3066b75ed251', name: 'MV2.1 Mid Profile Half curved (+ CapMold)' } },
  chef: { name: 'Veste de chef', group: 'Restauration', section: 'restauration', family: 'chef', familyLabel: 'Veste de chef', icon: 'chef', fallback: 'longsleeve', realH: 0.8, sides: ['front', 'back'],
    print: { front: { wIn: 4, hIn: 3, gTop: 6, offsetIn: 3.8 }, back: { wIn: 12, hIn: 10, gTop: 3.6 } },
    procPrint: { front: { wIn: 4, hIn: 3, topIn: 3.6, offsetIn: 3.8 }, back: { wIn: 12, hIn: 10, topIn: 2.6 } },
    clo: { id: '28fae8247e1d4c578ca9e3554103e994', name: 'MV2 Chef Jacket (ou FV2 Chef Jacket)' } },
  apron: { name: 'Tablier', group: 'Restauration', section: 'restauration', family: 'tablier', familyLabel: 'Tablier', icon: 'apron', fallback: 'proc:apron', realH: 0.95, sides: ['front'],
    print: { front: { wIn: 9, hIn: 9, gTop: 9 } },
    clo: { id: '691b3d0c6e56418ea055cd778eb7d213', name: 'MV2 Utility Apron' } },
};
export const LEGACY_IDS = { tee: 'tee_h', oversized: 'tee_h', boxy: 'tee_h', crop: 'tee_f', longsleeve: 'tee_h_ml', sweatshirt: 'sweat', ziphoodie: 'veste', cap5: 'cap' };
/** v3.3 : nom des zones de marquage (manches, ou côtés pour les pièces sans manches) */
export const SIDE_KEYS = ['front', 'back', 'left', 'right'];
export function sideLabel(sd, art, short) {
  const c = art && art.sideNames === 'cotes';
  const L = { front: ['Devant', 'Devant'], back: ['Dos', 'Dos'], left: [c ? 'Côté gauche' : 'Manche gauche', c ? 'Côté G.' : 'Manche G.'], right: [c ? 'Côté droit' : 'Manche droite', c ? 'Côté D.' : 'Manche D.'] }[sd] || [sd, sd];
  return L[short ? 1 : 0];
}
export const cloUrl = (a) => 'https://connect.clo-set.com/detail/' + ((a.clo && a.clo.id) || '');

/* Sections shown in the studio, in this order. */
export const SECTIONS = { haut: 'Hauts', bas: 'Bas', accessoire: 'Accessoires', restauration: 'Restauration' };
export const DEFAULT_SECTIONS = Object.entries(SECTIONS).map(([key, label]) => ({ key, label }));
/** v3.2 : sections gérées dans les Paramètres (ajout, renommage, ordre, suppression). */
export function setSections(list) {
  if (!Array.isArray(list) || !list.length) return;
  for (const k of Object.keys(SECTIONS)) delete SECTIONS[k];
  for (const x of list) if (x && x.key) SECTIONS[x.key] = x.label || x.key;
  for (const x of list) if (x && x.key && x.base) BASE_OF_SECTION[x.key] = x.base;
}
export const BASE_OF_SECTION = { haut: 'tee_h', bas: 'bermuda', accessoire: 'cap', restauration: 'chef' };
export const GENDERS = { h: 'Homme', f: 'Femme' };
export const SLEEVES = { mc: 'Manches courtes', ml: 'Manches longues' };
export const SLEEVES_SHORT = { mc: 'MC', ml: 'ML' };
const BUILTIN = Object.fromEntries(Object.entries(ARTICLES).map(([k, v]) => [k, v]));

/**
 * Replace the built-in list by the catalogue managed in the WordPress back office.
 * Each entry: { id, name, section, icon, base, sides, print:{front:{wIn,hIn,gTop,offsetIn}, back:{...}} }
 * `base` = built-in article whose simplified 3D shape is used when no GLB is installed.
 */
export function applyCatalog(list) {
  if (!Array.isArray(list) || !list.length) return;
  for (const k of Object.keys(ARTICLES)) delete ARTICLES[k];
  for (const e of list) {
    const base = BUILTIN[e.base] || BUILTIN[BASE_OF_SECTION[e.section]] || BUILTIN.tee_h;
    const print = {};
    for (const sd of ['front', 'back', 'left', 'right']) { // v3.3 : manches gauche / droite (ou côtés pour les pièces sans manches)
      const P = e.print && e.print[sd];
      if (P && P.wIn > 0 && P.hIn > 0) print[sd] = { wIn: +P.wIn, hIn: +P.hIn, gTop: +P.gTop || 0, offsetIn: +P.offsetIn || 0 };
    }
    if (!Object.keys(print).length) Object.assign(print, base.print);
    const sides = Object.keys(print);
    const procPrint = {};
    for (const sd of sides) {
      const bp = (base.procPrint || {})[sd], P = print[sd];
      procPrint[sd] = { wIn: P.wIn, hIn: P.hIn, topIn: bp ? bp.topIn + (P.gTop - ((base.print[sd] || {}).gTop || P.gTop)) * 0.5 : 3, offsetIn: P.offsetIn };
    }
    ARTICLES[e.id] = { ...base, name: e.name, group: SECTIONS[e.section] || e.section || 'Autres', section: e.section, icon: e.icon || e.base, print, sides,
      procPrint: base.procPrint ? { ...base.procPrint, ...procPrint } : undefined, realH: +e.realH || base.realH, clo: e.clo || base.clo,
      family: e.family || e.id, familyLabel: e.familyLabel || e.name, familyIcon: e.familyIcon || e.icon || e.base,
      gender: e.gender || '', sleeve: e.sleeve || '', style: e.style || '', sideNames: e.sideNames === 'cotes' ? 'cotes' : 'manches' };
  }
}

/** Families (sub-categories) in catalogue order: [{ key, label, section, icon, ids:[...] }] */
export function families() {
  const out = [], idx = {};
  for (const [id, a] of Object.entries(ARTICLES)) {
    const k = (a.section || 'haut') + ':' + (a.family || id);
    if (!idx[k]) { idx[k] = { key: a.family || id, label: a.familyLabel || a.name, section: a.section || 'haut', icon: a.familyIcon || a.icon || id, ids: [] }; out.push(idx[k]); }
    idx[k].ids.push(id);
  }
  return out;
}
export const familyOf = (id) => families().find((f) => f.ids.includes(id));

/* ---------- GLB loading ---------- */
const cache = new Map();
const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
/* v2.4.1 : cache des modèles 3D dans le navigateur (Cache Storage).
 * L'adresse de chaque GLB change à chaque nouvel envoi (nom unique), donc un fichier en cache n'est jamais périmé.
 * Un client qui revient ne retélécharge rien ; les anciens fichiers sont effacés automatiquement. */
const GLB_CACHE = 'uniform-studio-glb-v1';
const hasCS = () => { try { return typeof caches !== 'undefined' && window.isSecureContext; } catch (e) { return false; } };
async function fetchGLB(url, onProgress) {
  if (hasCS()) {
    try { const c = await caches.open(GLB_CACHE); const hit = await c.match(url); if (hit) { onProgress && onProgress(1); return hit.arrayBuffer(); } } catch (e) { /* navigation privée */ }
  }
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) throw new Error('Modèle 3D introuvable (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0, enc = r.headers.get('content-encoding');
  let buf;
  if (r.body && r.body.getReader && onProgress) {
    const rd = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (total && !enc) onProgress(Math.min(0.99, got / total)); }
    buf = new Uint8Array(got); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; } buf = buf.buffer;
  } else buf = await r.arrayBuffer();
  if (hasCS()) {
    try {
      const c = await caches.open(GLB_CACHE);
      await c.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'model/gltf-binary' } }));
      const keep = new Set(Object.values(window.__psModelUrls || {}));
      if (keep.size) for (const k of await c.keys()) if (!keep.has(k.url)) c.delete(k);
    } catch (e) { /* quota plein : on continue sans cache */ }
  }
  return buf;
}
export function loadGLB(url, onProgress) {
  if (!cache.has(url)) {
    cache.set(url, fetchGLB(url, onProgress).then((buf) => new Promise((res, rej) => loader.parse(buf, url.replace(/[^/]*$/, ''), res, rej))).catch((err) => { cache.delete(url); throw err; }));
  }
  return cache.get(url);
}
/** Télécharge un modèle en arrière-plan (sans l'afficher) quand le réseau est libre. */
export function prefetchGLB(url) {
  if (!url || cache.has(url) || !hasCS()) return;
  const c = navigator.connection; if (c && (c.saveData || /2g/.test(c.effectiveType || ''))) return;
  caches.open(GLB_CACHE).then((k) => k.match(url)).then((hit) => { if (hit) return; return fetch(url, { credentials: 'same-origin', priority: 'low' }).then((r) => (r.ok ? caches.open(GLB_CACHE).then((k) => k.put(url, r)) : null)); }).catch(() => {});
}

const TRIM_RE = /(button|bouton|zip|zipper|puller|slider|snap|rivet|eyelet|grommet|oeillet|label|etiquette|metal|buckle|boucle|aglet|stopper|cord ?lock)/i;
const SKIP_RE = /(avatar|body|skin|eye|hair|mannequin|dummy)/i;

function grayDetail(tex) {
  // turn a coloured fabric map into a neutral detail map (mean luminance ~ 0.92) so any colour can be applied
  const img = tex.image; if (!img || !img.width) return null;
  const S = Math.min(1024, img.width), H = Math.round((img.height / img.width) * S);
  const c = document.createElement('canvas'); c.width = S; c.height = H;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0, S, H);
  const id = x.getImageData(0, 0, S, H), d = id.data; let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 16) { sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++; }
  const k = (0.92 * 255) / Math.max(sum / n, 1);
  for (let i = 0; i < d.length; i += 4) { const L = clamp((0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) * k, 0, 255); d[i] = d[i + 1] = d[i + 2] = L; }
  x.putImageData(id, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.flipY = tex.flipY; t.wrapS = tex.wrapS; t.wrapT = tex.wrapT;
  t.repeat.copy(tex.repeat); t.offset.copy(tex.offset); t.rotation = tex.rotation; t.channel = tex.channel; t.anisotropy = 8;
  return t;
}

/* ---------- projection-printing material patch ---------- */
function patchMaterial(mat, U) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPsPos;\nvarying vec3 vPsNrm;\nattribute float psTrim;\nattribute float psEnd;\nvarying float vPsTrim;\nvarying float vPsEnd;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPsPos = position;\nvPsNrm = normal;\nvPsTrim = psTrim;\nvPsEnd = psEnd;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vPsPos; varying vec3 vPsNrm;
uniform sampler2D uPsTex; uniform vec4 uPsF; uniform vec4 uPsFA; uniform vec4 uPsB; uniform vec4 uPsBA; uniform float uPsZc; uniform float uPsHasB;
varying float vPsTrim; varying float vPsEnd; uniform vec3 uPsCol; uniform vec3 uPsCuf; uniform vec2 uPsTrimOn; uniform float uPsCufH;
uniform vec4 uPsL; uniform vec4 uPsLA; uniform vec4 uPsR; uniform vec4 uPsRA; uniform vec2 uPsXc; uniform vec2 uPsHasS;
vec4 psSide(vec4 R, vec4 A, float mirror){
  float u = mirror > 0.5 ? (R.x + R.z - vPsPos.z) / R.z : (vPsPos.z - R.x) / R.z;
  float v = (R.y - vPsPos.y) / R.w;
  if (u < 0.0 || u > 1.0 || v < 0.0 || v > 1.0) return vec4(0.0);
  return texture2D(uPsTex, vec2(A.x + u * A.z, A.y - v * A.w));
}
vec4 psSample(vec4 R, vec4 A, float mirror){
  float u = mirror > 0.5 ? (R.x + R.z - vPsPos.x) / R.z : (vPsPos.x - R.x) / R.z;
  float v = (R.y - vPsPos.y) / R.w;
  if (u < 0.0 || u > 1.0 || v < 0.0 || v > 1.0) return vec4(0.0);
  return texture2D(uPsTex, vec2(A.x + u * A.z, A.y - v * A.w));
}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  // v3.3 : col et poignets d'une autre couleur (le relief du tissu est conservé)
  vec3 dk = max(diffuse, vec3(0.004));
  if (uPsTrimOn.x > 0.5 && vPsTrim > 0.5 && vPsTrim < 1.5) diffuseColor.rgb = diffuseColor.rgb / dk * uPsCol;
  else if (uPsTrimOn.y > 0.5 && vPsTrim > 1.5 && vPsEnd < uPsCufH) diffuseColor.rgb = diffuseColor.rgb / dk * uPsCuf;
}
{
  vec3 nn = normalize(vPsNrm);
  vec4 ps = vec4(0.0);
  if (uPsHasS.x > 0.5 && nn.x > 0.3 && vPsPos.x > uPsXc.x) ps = psSide(uPsL, uPsLA, 1.0);
  if (ps.a == 0.0 && uPsHasS.y > 0.5 && nn.x < -0.3 && vPsPos.x < uPsXc.y) ps = psSide(uPsR, uPsRA, 0.0);
  if (ps.a == 0.0) {
    if (nn.z > 0.12 && vPsPos.z > uPsZc) ps = psSample(uPsF, uPsFA, 0.0);
    else if (uPsHasB > 0.5 && nn.z < -0.12 && vPsPos.z < uPsZc) ps = psSample(uPsB, uPsBA, 1.0);
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, ps.rgb, ps.a);
}`);
  };
  mat.customProgramCacheKey = () => 'patron-projected-v33';
  mat.needsUpdate = true;
}

/* ---------- bake any Object3D into a printable "projected garment" ---------- */
export function projectedGarment(id, art, source, colorHex, materialId, opts = {}) {
  const group = new THREE.Group();
  source.updateMatrixWorld(true);
  const meshes = [];
  const v = new THREE.Vector3();
  source.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.visible) return;
    if (opts.skipAvatar !== false && SKIP_RE.test(o.name || '') && !/cloth|fabric|garment|shirt|polo/i.test(o.name)) return;
    let g = o.geometry.clone();
    // v2.4.1 : modèles optimisés (quantifiés, int16/int8 normalisés) → float32 avant toute transformation
    for (const k of Object.keys(g.attributes)) {
      const at = g.attributes[k];
      if (at.isInterleavedBufferAttribute || at.normalized || !(at.array instanceof Float32Array)) {
        const n = at.count, sz = at.itemSize, out = new Float32Array(n * sz);
        for (let i = 0; i < n; i++) for (let c = 0; c < sz; c++) out[i * sz + c] = at.getComponent ? at.getComponent(i, c) : [at.getX(i), at.getY(i), at.getZ(i), at.getW(i)][c];
        g.setAttribute(k, new THREE.BufferAttribute(out, sz));
      }
    }
    if (o.isSkinnedMesh) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); o.applyBoneTransform(i, v); p.setXYZ(i, v.x, v.y, v.z); }
      g.deleteAttribute('skinIndex'); g.deleteAttribute('skinWeight');
    }
    g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    meshes.push({ g, mats: Array.isArray(o.material) ? o.material : [o.material], name: o.name || '' });
  });
  if (!meshes.length) throw new Error('Le fichier GLB ne contient aucun maillage.');

  // orientation + normalisation to real-world size (metres)
  const rot = ((opts.rot || 0) * Math.PI) / 180;
  const box = new THREE.Box3();
  for (const m of meshes) { if (rot) m.g.rotateY(rot); m.g.computeBoundingBox(); box.union(m.g.boundingBox); }
  const size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
  let s = 1;
  if (opts.normalize !== false) s = art.fitBy === 'width' ? (art.realW || 0.2) / size.x : (art.realH || 0.7) / size.y;
  if (opts.scale) s *= opts.scale;
  const M = new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-ctr.x, -ctr.y, -ctr.z));
  const bb = new THREE.Box3();
  for (const m of meshes) { m.g.applyMatrix4(M); m.g.computeBoundingBox(); bb.union(m.g.boundingBox); m.g.computeBoundingSphere(); }

  // v3.3 : repérage du col (pièces hautes et centrées) et des manches (pièces latérales) pour les colorier à part
  const bw = bb.max.x - bb.min.x, bh = bb.max.y - bb.min.y, half = Math.max(-bb.min.x, bb.max.x);
  const THREAD_RE = /(topstitch|buttonhole|stitch|thread)/i;
  let nCol = 0, nSlv = 0;
  for (const m of meshes) {
    const b = m.g.boundingBox, cx = (b.min.x + b.max.x) / 2, w = b.max.x - b.min.x;
    const thread = THREAD_RE.test(m.name) || m.mats.every((x) => TRIM_RE.test((x && x.name) || '') || THREAD_RE.test((x && x.name) || ''));
    m.kind = thread ? 0 : (b.min.y > bb.min.y + 0.72 * bh && w < 0.55 * bw && Math.abs(cx) < 0.08 * bw) ? 1
      : (Math.abs(cx) > 0.5 * half && Math.max(Math.abs(b.min.x), Math.abs(b.max.x)) > 0.8 * half && b.max.y < bb.max.y - 0.04 * bh) ? 2 : 0;
    if (m.kind === 1) nCol++; if (m.kind === 2) nSlv++;
  }
  const P3 = new THREE.Vector3(), cuffAxis = {};
  for (const sg of [1, -1]) {
    const pcs = meshes.filter((m) => m.kind === 2 && Math.sign((m.g.boundingBox.min.x + m.g.boundingBox.max.x) / 2) === sg); if (!pcs.length) continue;
    const anc = new THREE.Vector3(0, -1e9, 0);
    for (const m of pcs) { const p = m.g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > anc.y) anc.fromBufferAttribute(p, i); }
    let dmax = 0; for (const m of pcs) { const p = m.g.attributes.position; for (let i = 0; i < p.count; i++) dmax = Math.max(dmax, P3.fromBufferAttribute(p, i).distanceTo(anc)); }
    const far = new THREE.Vector3(); let nf = 0;
    for (const m of pcs) { const p = m.g.attributes.position; for (let i = 0; i < p.count; i++) if (P3.fromBufferAttribute(p, i).distanceTo(anc) > dmax * 0.96) { far.add(P3); nf++; } }
    far.divideScalar(Math.max(nf, 1)); const dir = far.sub(anc).normalize();
    let pmax = -1e9; for (const m of pcs) { const p = m.g.attributes.position; for (let i = 0; i < p.count; i++) pmax = Math.max(pmax, P3.fromBufferAttribute(p, i).sub(anc).dot(dir)); }
    cuffAxis[sg] = { anc, dir, pmax };
  }
  for (const m of meshes) {
    const p = m.g.attributes.position, tr = new Float32Array(p.count), en = new Float32Array(p.count).fill(99);
    const ax = m.kind === 2 ? cuffAxis[Math.sign((m.g.boundingBox.min.x + m.g.boundingBox.max.x) / 2)] : null;
    for (let i = 0; i < p.count; i++) { tr[i] = m.kind; if (ax) en[i] = ax.pmax - P3.fromBufferAttribute(p, i).sub(ax.anc).dot(ax.dir); }
    m.g.setAttribute('psTrim', new THREE.BufferAttribute(tr, 1)); m.g.setAttribute('psEnd', new THREE.BufferAttribute(en, 1));
  }

  // print zones in garment space + atlas canvas
  const PPI = 110, pad = 8;
  const areasW = {}, printAreas = {};
  let ax = 0, maxH = 0;
  const sides = (art.sides || ['front', 'back']).filter((sd) => art.print[sd]);
  // v3.3 : zones des manches (ou des côtés) projetées depuis le côté ; on cherche la surface extérieure dans la bande de hauteur de la zone.
  const sideZone = (side, P) => {
    const sg = side === 'left' ? 1 : -1, w = P.wIn * IN, h = P.hIn * IN, yTop = bb.max.y - (P.gTop + (opts.dy || 0)) * IN, y0 = yTop - h;
    let xo = 0;
    for (const m of meshes) { const p = m.g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y < y0 || y > yTop) continue; const x = p.getX(i) * sg; if (x > xo) xo = x; } }
    if (xo < 0.02) return null;
    const depth = Math.min(0.06, xo * 0.45);
    let z0 = Infinity, z1 = -Infinity;
    for (const m of meshes) { const p = m.g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y < y0 || y > yTop || p.getX(i) * sg < xo - depth) continue; const z = p.getZ(i); if (z < z0) z0 = z; if (z > z1) z1 = z; } }
    const zc = (z0 + z1) / 2 + (P.offsetIn || 0) * IN;
    return { side: true, sg, x0: zc - w / 2, yTop, w, h, xOuter: xo * sg, xCut: (xo - depth) * sg };
  };
  for (const side of sides.slice()) {
    const P = art.print[side];
    const w = P.wIn * IN, h = P.hIn * IN;
    if (side === 'left' || side === 'right') { const Z = sideZone(side, P); if (!Z) { sides.splice(sides.indexOf(side), 1); continue; } areasW[side] = Z; }
    else { const xc = (P.offsetIn || 0) * IN * (side === 'back' ? -1 : 1); areasW[side] = { x0: xc - w / 2, yTop: bb.max.y - (P.gTop + (opts.dy || 0)) * IN, w, h }; }
    const pw = Math.round(P.wIn * PPI), ph = Math.round(P.hIn * PPI);
    printAreas[side] = { x: ax, y: 0, w: pw, h: ph, wIn: P.wIn, hIn: P.hIn };
    ax += pw + pad; maxH = Math.max(maxH, ph);
  }
  const canvas = document.createElement('canvas'); canvas.width = Math.max(ax - pad, 2); canvas.height = Math.max(maxH, 2);
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const TW = canvas.width, TH = canvas.height;
  const atlas = (A) => new THREE.Vector4(A.x / TW, 1 - A.y / TH, A.w / TW, A.h / TH);
  const vec = (R) => new THREE.Vector4(R.x0, R.yTop, R.w, R.h);
  const U = {
    uPsTex: { value: tex }, uPsZc: { value: (bb.min.z + bb.max.z) / 2 }, uPsHasB: { value: sides.includes('back') ? 1 : 0 },
    uPsF: { value: areasW.front ? vec(areasW.front) : new THREE.Vector4(0, -9, 0, 0) }, uPsFA: { value: printAreas.front ? atlas(printAreas.front) : new THREE.Vector4() },
    uPsB: { value: areasW.back ? vec(areasW.back) : new THREE.Vector4() }, uPsBA: { value: printAreas.back ? atlas(printAreas.back) : new THREE.Vector4() },
    uPsL: { value: areasW.left ? vec(areasW.left) : new THREE.Vector4() }, uPsLA: { value: printAreas.left ? atlas(printAreas.left) : new THREE.Vector4() },
    uPsR: { value: areasW.right ? vec(areasW.right) : new THREE.Vector4() }, uPsRA: { value: printAreas.right ? atlas(printAreas.right) : new THREE.Vector4() },
    uPsXc: { value: new THREE.Vector2(areasW.left ? areasW.left.xCut : 1e3, areasW.right ? areasW.right.xCut : -1e3) },
    uPsHasS: { value: new THREE.Vector2(areasW.left ? 1 : 0, areasW.right ? 1 : 0) },
    uPsCol: { value: new THREE.Color(1, 1, 1) }, uPsCuf: { value: new THREE.Color(1, 1, 1) }, uPsTrimOn: { value: new THREE.Vector2(0, 0) }, uPsCufH: { value: 0.06 },
  };

  // materials: clone, classify fabric vs trims, patch for printing
  const fabricMats = [], allMats = [], matCache = new Map();
  const M0 = MATERIALS[materialId] || MATERIALS.jersey;
  const convert = (src) => {
    if (matCache.has(src)) return matCache.get(src);
    const trim = TRIM_RE.test(src.name || '') || (src.metalness || 0) > 0.45;
    const m = new THREE.MeshPhysicalMaterial({
      color: src.color ? src.color.clone() : new THREE.Color(1, 1, 1), map: src.map || null, normalMap: src.normalMap || null,
      roughnessMap: src.roughnessMap || null, metalnessMap: src.metalnessMap || null, aoMap: src.aoMap || null,
      alphaMap: src.alphaMap || null, transparent: !!src.transparent, alphaTest: src.alphaTest || 0, opacity: src.opacity ?? 1,
      roughness: src.roughness ?? 0.9, metalness: src.metalness ?? 0, side: THREE.DoubleSide,
    });
    if (src.normalScale) m.normalScale.copy(src.normalScale);
    m.userData = { trim, origColor: m.color.clone(), origMap: m.map, gray: null };
    if (!trim) { m.sheen = M0.sheen; m.sheenRoughness = 0.8; m.sheenColor = new THREE.Color(1, 1, 1); fabricMats.push(m); }
    patchMaterial(m, U);
    allMats.push(m); matCache.set(src, m);
    return m;
  };
  for (const m of meshes) {
    const mats = m.mats.map(convert);
    const mesh = new THREE.Mesh(m.g, mats.length === 1 ? mats[0] : mats);
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.printable = true; mesh.name = m.name;
    group.add(mesh);
  }

  let originalColors = !!opts.originalColors;
  const setColor = (hex) => {
    for (const m of fabricMats) {
      if (originalColors) { m.color.copy(m.userData.origColor); m.map = m.userData.origMap; }
      else {
        if (m.userData.origMap && !m.userData.gray) m.userData.gray = grayDetail(m.userData.origMap);
        m.map = m.userData.gray || null; m.color.set(hex);
      }
      m.needsUpdate = true;
    }
  };
  const setFabric = (matId) => { const F = MATERIALS[matId] || MATERIALS.jersey; for (const m of fabricMats) { m.sheen = F.sheen; if (!m.roughnessMap) m.roughness = F.rough; } };
  setColor(colorHex); setFabric(materialId);

  const meshList = group.children;
  const trims = { collar: nCol > 0, cuffs: nSlv > 0 };
  const setTrims = (T = {}) => {
    const on = (k) => !!(T[k] && trims[k]);
    U.uPsTrimOn.value.set(on('collar') ? 1 : 0, on('cuffs') ? 1 : 0);
    if (on('collar')) U.uPsCol.value.set(T.collar); if (on('cuffs')) U.uPsCuf.value.set(T.cuffs);
    U.uPsCufH.value = Math.max(0.01, (+T.cuffCm || 6) / 100);
  };
  return {
    trims, setTrims,
    id, def: art, group, canvas, tex, printAreas, TW, TH, sides, isProjected: true, isGLB: !!opts.isGLB, transparentCanvas: true,
    materials: {}, decorate: () => {},
    height: bb.max.y - bb.min.y, span: (bb.max.x - bb.min.x) * 1.08, isCap: art.fitBy === 'width',
    setColor, setFabric,
    setOriginalColors(on, hex) { originalColors = on; setColor(hex); },
    get originalColors() { return originalColors; },
    hit(raycaster) {
      const hits = raycaster.intersectObjects(meshList, false);
      for (const h of hits) {
        const p = group.worldToLocal(h.point.clone());
        const n = h.face ? h.face.normal : new THREE.Vector3(0, 0, 1);
        let side = n.z >= 0 && p.z > U.uPsZc.value ? 'front' : 'back';
        if (areasW.left && n.x > 0.3 && p.x > areasW.left.xCut) side = 'left';
        else if (areasW.right && n.x < -0.3 && p.x < areasW.right.xCut) side = 'right';
        if (!areasW[side]) return null;
        const R = areasW[side], A = printAreas[side];
        const u = side === 'left' ? (R.x0 + R.w - p.z) / R.w : side === 'right' ? (p.z - R.x0) / R.w : side === 'back' ? (R.x0 + R.w - p.x) / R.w : (p.x - R.x0) / R.w;
        const vv = (R.yTop - p.y) / R.h;
        return { x: A.x + u * A.w, y: A.y + vv * A.h, side };
      }
      return null;
    },
    canvasToWorld(px, py, side = 'front') {
      const R = areasW[side] || areasW.front, A = printAreas[side] || printAreas.front;
      const u = (px - A.x) / A.w, vv = (py - A.y) / A.h;
      if (R.side) return group.localToWorld(new THREE.Vector3(R.xOuter, R.yTop - vv * R.h, side === 'left' ? R.x0 + R.w - u * R.w : R.x0 + u * R.w));
      const x = side === 'back' ? R.x0 + R.w - u * R.w : R.x0 + u * R.w;
      const p = new THREE.Vector3(x, R.yTop - vv * R.h, side === 'back' ? bb.min.z : bb.max.z);
      return group.localToWorld(p);
    },
    dispose() {
      for (const c of group.children) c.geometry.dispose();
      for (const m of allMats) { if (m.userData.gray) m.userData.gray.dispose(); m.dispose(); }
      tex.dispose();
    },
  };
}

/* ---------- procedural fallbacks for articles without a legacy model ---------- */
function surf(fn, cols, rows) {
  const pos = [], uv = [], idx = [], p = new THREE.Vector3();
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { fn(i / cols, j / rows, p); pos.push(p.x, p.y, p.z); uv.push(i / cols, j / rows); }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1; idx.push(a, b, d, a, d, c); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
function tube(points, r) { return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), 64, r, 10, false); }

export function proceduralSource(kind, colorHex) {
  const root = new THREE.Group();
  const fab = new THREE.MeshStandardMaterial({ name: 'fabric', color: new THREE.Color(colorHex), roughness: 0.9 });
  const strap = new THREE.MeshStandardMaterial({ name: 'fabric', color: new THREE.Color(shade(colorHex, -0.08)), roughness: 0.9 });
  if (kind === 'apron') {
    const g = surf((u, v, o) => {
      const y = lerp(-0.5, 0.42, v);
      const hw = v < 0.6 ? lerp(0.33, 0.31, v / 0.6) : lerp(0.31, 0.135, smooth(clamp((v - 0.6) / 0.12, 0, 1)));
      const x = lerp(-hw, hw, u);
      const fold = v < 0.6 ? Math.sin(u * 22 + v * 3) * 0.006 * (1 - v) : 0;
      o.set(x, y, 0.1 * Math.cos((x / 0.36) * (Math.PI / 2)) + (v > 0.62 ? 0.012 : 0) + fold - 0.02 * v);
      return o;
    }, 80, 90);
    root.add(new THREE.Mesh(g, fab));
    root.add(new THREE.Mesh(surf((u, v, o) => o.set(lerp(-0.25, 0.25, u), lerp(-0.12, -0.02, v), 0.105 * Math.cos((lerp(-0.25, 0.25, u) / 0.36) * (Math.PI / 2)) + 0.004), 40, 4), fab)); // pocket
    root.add(new THREE.Mesh(tube([[-0.13, 0.42, 0.07], [-0.12, 0.55, 0.02], [0, 0.62, -0.06], [0.12, 0.55, 0.02], [0.13, 0.42, 0.07]], 0.009), strap));
    for (const sgn of [1, -1]) root.add(new THREE.Mesh(tube([[0.31 * sgn, 0.02, 0.03], [0.36 * sgn, 0.02, -0.06], [0.2 * sgn, 0.0, -0.13], [0.05 * sgn, -0.04, -0.12], [0.08 * sgn, -0.25, -0.1]], 0.008), strap));
  } else if (kind === 'bermuda') {
    const hip = surf((u, v, o) => { const a = u * Math.PI * 2; const y = lerp(0.04, 0.27, v); const rx = lerp(0.215, 0.2, v), rz = lerp(0.14, 0.12, v); return o.set(Math.sin(a) * rx, y, Math.cos(a) * rz); }, 96, 20);
    root.add(new THREE.Mesh(hip, fab));
    for (const sgn of [1, -1]) {
      root.add(new THREE.Mesh(surf((u, v, o) => {
        const a = u * Math.PI * 2; const y = lerp(0.07, -0.29, v); const r = lerp(0.112, 0.098, v) * (1 + Math.sin(a * 5 + v * 7) * 0.012);
        return o.set(sgn * lerp(0.1, 0.11, v) + Math.sin(a) * r, y, Math.cos(a) * r * 1.02);
      }, 64, 30), fab));
    }
    root.add(new THREE.Mesh(new THREE.TorusGeometry(1, 0.022, 10, 96).scale(0.205, 0.123, 1).rotateX(Math.PI / 2).translate(0, 0.27, 0), strap));
  }
  return root;
}
