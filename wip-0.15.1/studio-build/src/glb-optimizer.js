// v2.4.1 — Optimiseur de modèles 3D, exécuté dans le navigateur de l'administrateur (aucune installation serveur).
// Même recette que l'essai validé : soudure, simplification légère (erreur max 0,04 %), quantification,
// compression meshopt, textures en WebP ≤ 1024 px. Le rendu reste identique à l'œil ; le fichier est 5 à 10× plus léger.
import { WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, quantize, meshopt, resample, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier, MeshoptDecoder } from 'meshoptimizer';

async function canvasEncode(img, mime, size) {
  // redimensionne et encode une texture via le navigateur (WebP), sans bibliothèque externe
  const blob = new Blob([img], { type: mime || 'image/png' });
  const bm = await createImageBitmap(blob);
  const k = Math.min(1, size / Math.max(bm.width, bm.height));
  const w = Math.max(1, Math.round(bm.width * k)), h = Math.max(1, Math.round(bm.height * k));
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  c.getContext('2d').drawImage(bm, 0, 0, w, h);
  const out = c.convertToBlob ? await c.convertToBlob({ type: 'image/webp', quality: 0.88 }) : await new Promise((r) => c.toBlob(r, 'image/webp', 0.88));
  if (!out || out.type !== 'image/webp') return null; // navigateur sans WebP : on garde l'original
  return new Uint8Array(await out.arrayBuffer());
}

export async function optimizeGLB(buf, onStep = () => {}) {
  await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready, MeshoptDecoder.ready]);
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  onStep('Lecture du modèle…');
  const doc = await io.readBinary(new Uint8Array(buf));
  onStep('Nettoyage et soudure…');
  await doc.transform(dedup(), prune(), resample(), weld());
  onStep('Simplification légère…');
  await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: 0.5, error: 0.0004 }));
  onStep('Textures (WebP, 1024 px)…');
  for (const t of doc.getRoot().listTextures()) {
    const img = t.getImage(); if (!img) continue;
    try { const out = await canvasEncode(img, t.getMimeType(), 1024); if (out && out.length < img.length) { t.setImage(out).setMimeType('image/webp'); if (t.getURI()) t.setURI(t.getURI().replace(/\.(png|jpe?g)$/i, '.webp')); } } catch (e) { /* texture laissée telle quelle */ }
  }
  if (doc.getRoot().listTextures().some((t) => t.getMimeType() === 'image/webp')) doc.createExtension(ALL_EXTENSIONS.find((E) => E.EXTENSION_NAME === 'EXT_texture_webp')).setRequired(true);
  onStep('Compression…');
  await doc.transform(quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await doc.transform(prune());
  return io.writeBinary(doc);
}
