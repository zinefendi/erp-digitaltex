
/* 0.22.24 - Fenetres Windows pour les boites de dialogue internes du Studio
   (Nouveau modele 3D, Nouvelle sous-categorie, Nouvelle taille, confirmations...).
   Deplacer, reduire, agrandir, fermer + memorisation de la geometrie.
   S'applique a tout #dlg du document (Studio, Parametres, Produits finis, Gestion). */
(function () {
  'use strict';
  var MEM = 'studio.dlg.v1';
  var G = {};
  try { G = JSON.parse(localStorage.getItem(MEM) || '{}') || {}; } catch (e) { G = {}; }
  function memo() { try { localStorage.setItem(MEM, JSON.stringify(G)); } catch (e) { /* plein */ } }

  var CSS = [
    'body.gf-dlg-ouvert{overflow:hidden}',
    '#dlg.gf-mod{position:fixed;inset:0;background:rgba(16,28,40,.42);display:block;padding:0;z-index:2147483000}',
    '#dlg.gf-mod .dlg-b{position:fixed;margin:0;border-radius:12px;box-shadow:0 26px 70px rgba(6,14,24,.45);',
    'max-height:none;overflow:auto;will-change:left,top,width,height;padding-top:0}',
    '#dlg.gf-mod .dlg-b.gf-anim{transition:left .15s ease,top .15s ease,width .15s ease,height .15s ease}',
    '.gf-tb{position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:8px;margin:0 -22px 12px;',
    'padding:0 6px 0 14px;height:36px;background:linear-gradient(#2b4e6d,#1f3b54);color:#eaf2f9;',
    'border-radius:12px 12px 0 0;font:600 12.5px/1 system-ui,"Segoe UI",sans-serif;cursor:grab;user-select:none}',
    '.gf-tb:active{cursor:grabbing}',
    '.gf-tb .gf-tn{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.gf-tb button{width:32px;height:25px;border:0;border-radius:5px;background:transparent;color:#eaf2f9;',
    'font:400 14px/1 system-ui,sans-serif;cursor:pointer}',
    '.gf-tb button:hover{background:rgba(255,255,255,.16)}',
    '.gf-tb button.gf-x:hover{background:#d0463a}',
    '.gf-rz{position:absolute;right:2px;bottom:2px;width:18px;height:18px;cursor:nwse-resize;z-index:7}',
    '.gf-rz::after{content:"";position:absolute;right:5px;bottom:5px;width:9px;height:9px;',
    'border-right:2px solid #9fb2c4;border-bottom:2px solid #9fb2c4}'
  ].join('\n');
  var st = document.createElement('style');
  st.textContent = CSS;
  document.head.appendChild(st);

  var dernier = null;

  function boite() {
    var d = document.getElementById('dlg');
    if (!d) return null;
    var b = d.querySelector('.dlg-b');
    return b ? { fond: d, corps: b } : null;
  }
  function titreDe(c) {
    var h = c.corps.querySelector('h3');
    return h ? h.textContent.trim().slice(0, 60) : 'Fenetre';
  }

  function poser(c) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var k = titreDe(c), m = G[k];
    if (!m) {
      var w = Math.min(c.corps.offsetWidth || 560, vw - 40);
      var h = Math.min(c.corps.offsetHeight || 420, vh - 80);
      m = { x: Math.round((vw - w) / 2), y: Math.max(24, Math.round((vh - h) / 3)), w: w, h: h, max: false, min: false };
    }
    appliquer(c, m);
    c.corps.dataset.gfKey = k;
  }

  function appliquer(c, m) {
    var vw = window.innerWidth, vh = window.innerHeight;
    c.corps.dataset.gfMax = m.max ? '1' : '';
    c.corps.dataset.gfMin = m.min ? '1' : '';
    if (m.min) {
      c.corps.style.left = m.x + 'px'; c.corps.style.top = m.y + 'px';
      c.corps.style.width = Math.max(320, m.w) + 'px';
      c.corps.style.height = '37px';
      c.corps.style.overflow = 'hidden';
      return;
    }
    c.corps.style.overflow = 'auto';
    if (m.max) {
      c.corps.style.left = '8px'; c.corps.style.top = '8px';
      c.corps.style.width = (vw - 16) + 'px';
      c.corps.style.height = (vh - 16) + 'px';
      return;
    }
    var w = Math.max(340, Math.min(vw - 16, m.w));
    var h = Math.max(200, Math.min(vh - 16, m.h));
    var x = Math.max(-w + 120, Math.min(vw - 120, m.x));
    var y = Math.max(0, Math.min(vh - 60, m.y));
    c.corps.style.left = x + 'px'; c.corps.style.top = y + 'px';
    c.corps.style.width = w + 'px'; c.corps.style.height = h + 'px';
  }

  function enregistrer(c) {
    var k = c.corps.dataset.gfKey; if (!k) return;
    var b = c.corps.getBoundingClientRect();
    G[k] = { x: parseInt(c.corps.style.left, 10) || 0, y: parseInt(c.corps.style.top, 10) || 0,
      w: Math.round(b.width), h: c.corps.dataset.gfMin ? (G[k] ? G[k].h : 420) : Math.round(b.height),
      max: c.corps.dataset.gfMax === '1', min: c.corps.dataset.gfMin === '1' };
    memo();
  }

  function habiller(c) {
    if (c.corps.querySelector('.gf-tb')) return;
    c.fond.classList.add('gf-mod');
    document.body.classList.add('gf-dlg-ouvert');

    var tb = document.createElement('div');
    tb.className = 'gf-tb';
    tb.innerHTML = '<span class="gf-tn"></span>' +
      '<button type="button" data-gf="min" title="Reduire">\u2013</button>' +
      '<button type="button" data-gf="max" title="Agrandir / restaurer">\u25A1</button>' +
      '<button type="button" class="gf-x" data-gf="x" title="Fermer">\u2715</button>';
    tb.querySelector('.gf-tn').textContent = titreDe(c);
    c.corps.insertBefore(tb, c.corps.firstChild);

    var rz = document.createElement('i');
    rz.className = 'gf-rz';
    c.corps.appendChild(rz);

    poser(c);

    var g = null;
    tb.addEventListener('pointerdown', function (ev) {
      if (ev.target.closest('button')) return;
      if (c.corps.dataset.gfMax === '1' || c.corps.dataset.gfMin === '1') return;
      var r = c.corps.getBoundingClientRect();
      g = { dx: ev.clientX - r.left, dy: ev.clientY - r.top };
      tb.setPointerCapture(ev.pointerId);
      c.corps.classList.remove('gf-anim');
    });
    tb.addEventListener('pointermove', function (ev) {
      if (!g) return;
      c.corps.style.left = Math.max(-60, ev.clientX - g.dx) + 'px';
      c.corps.style.top = Math.max(0, ev.clientY - g.dy) + 'px';
    });
    ['pointerup', 'pointercancel'].forEach(function (t) {
      tb.addEventListener(t, function () { if (!g) return; g = null; c.corps.classList.add('gf-anim'); enregistrer(c); });
    });
    tb.addEventListener('dblclick', function (ev) {
      if (ev.target.closest('button')) return;
      basculerMax(c);
    });

    var r2 = null;
    rz.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      if (c.corps.dataset.gfMax === '1') return;
      var r = c.corps.getBoundingClientRect();
      r2 = { x: ev.clientX, y: ev.clientY, w: r.width, h: r.height };
      rz.setPointerCapture(ev.pointerId);
      c.corps.classList.remove('gf-anim');
    });
    rz.addEventListener('pointermove', function (ev) {
      if (!r2) return;
      c.corps.style.width = Math.max(340, r2.w + ev.clientX - r2.x) + 'px';
      c.corps.style.height = Math.max(200, r2.h + ev.clientY - r2.y) + 'px';
    });
    ['pointerup', 'pointercancel'].forEach(function (t) {
      rz.addEventListener(t, function () { if (!r2) return; r2 = null; c.corps.classList.add('gf-anim'); enregistrer(c); });
    });

    tb.querySelector('[data-gf="x"]').addEventListener('click', function () { fermer(c); });
    tb.querySelector('[data-gf="max"]').addEventListener('click', function () { basculerMax(c); });
    tb.querySelector('[data-gf="min"]').addEventListener('click', function () { basculerMin(c); });
  }

  function memoireCourante(c) {
    var k = c.corps.dataset.gfKey || titreDe(c);
    if (!G[k]) enregistrer(c);
    return G[k] || { x: 40, y: 40, w: 560, h: 420, max: false, min: false };
  }

  function basculerMax(c) {
    var m = memoireCourante(c);
    if (c.corps.dataset.gfMin === '1') { m.min = false; }
    m.max = !m.max;
    appliquer(c, m); enregistrer(c);
  }

  function basculerMin(c) {
    var m = memoireCourante(c);
    m.min = !m.min;
    if (m.min) m.max = false;
    appliquer(c, m); enregistrer(c);
    if (m.min && c.corps.dataset.gfKey) enregistrer(c);
  }

  function fermer(c) {
    var cible = null;
    var btns = c.corps.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].textContent || '').toLowerCase();
      if (/annul|fermer|retour|^non$|non, /.test(t)) { cible = btns[i]; break; }
    }
    if (cible) cible.click();
    else { c.fond.remove(); nettoyer(); }
  }

  function nettoyer() {
    var d = document.getElementById('dlg');
    if (d) d.classList.remove('gf-mod');
    document.body.classList.remove('gf-dlg-ouvert');
    dernier = null;
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var c = boite();
    if (!c) return;
    if (document.body.classList.contains('gf-dlg-ouvert')) { e.stopPropagation(); fermer(c); }
  }, true);

  new MutationObserver(function () {
    var c = boite();
    if (c && c !== dernier) { dernier = c; setTimeout(function () { habiller(c); }, 30); }
    if (!c) nettoyer();
  }).observe(document.documentElement, { childList: true, subtree: true });

  setInterval(function () {
    var c = boite();
    var d = document.getElementById('dlg');
    if (c && !c.corps.querySelector('.gf-tb')) habiller(c);
    if ((!c || (d && d.hidden)) && document.body.classList.contains('gf-dlg-ouvert')) nettoyer();
  }, 700);

  var c0 = boite(); if (c0) { dernier = c0; habiller(c0); }
})();
