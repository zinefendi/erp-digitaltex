/* DIGITAL-TEX — listes déroulantes longues : on tape, la liste se filtre.
   Version web 0.22.17 — 08/12/2026.

   DIFFÉRENCE ESSENTIELLE avec la version 0.22.11 à 0.22.13 (qui n'a jamais
   fonctionné sur le poste) : ici on n'intercepte AUCUN clic. On ne se bat donc
   plus contre la liste native du navigateur.

   Principe :
   - le <select> d'origine RESTE dans la page, avec son identifiant, son nom et
     sa valeur : le programme de l'ERP continue de lire et d'écrire `.value`
     exactement comme avant ;
   - devant lui, on place un vrai champ de saisie + une liste de suggestions
     (datalist) construite à partir de SES options ;
   - le <select> est rendu invisible (mais toujours présent et fonctionnel) ;
   - quand on tape, on retrouve l'option correspondante et on la sélectionne
     dans le <select>, puis on émet « input » et « change » — les écrans
     réagissent exactement comme avec la liste native.

   Seules les listes LONGUES sont converties (12 options et plus) : les petites
   listes (type, statut, devise…) gardent leur liste native, plus rapide.

   Sécurité : ajouter ?rs=non à l'adresse désactive tout le module.
   Si l'installation d'une liste échoue, on la remet exactement en état.
*/
(function () {
  'use strict';

  var VERSION = '0.22.17';
  var SEUIL = 12;                 /* nombre d'options à partir duquel on convertit */
  var MAX_OPTIONS = 6000;         /* garde-fou pour les listes démesurées */

  if (window.RechercheSelect && window.RechercheSelect.version === VERSION) return;

  /* interrupteur de secours : /?rs=non */
  if (/[?&]rs=non(&|$)/.test(location.search)) {
    window.RechercheSelect = { version: VERSION, desactive: true, equiper: function () { }, liste: function () { return []; } };
    return;
  }

  var N = 0;
  var minuteur = null;

  var CSS = [
    '.rs-champ{font:inherit;color:inherit;background:var(--panel,#fffdfa);border:1px solid var(--rule,#ddd3c7);',
    'border-radius:8px;padding:6px 8px;min-height:32px;width:100%;box-sizing:border-box;display:block;',
    'text-overflow:ellipsis}',
    '.rs-champ:focus{outline:2px solid var(--brand,#29669d);outline-offset:1px;border-color:var(--brand,#29669d)}',
    '.rs-champ:disabled{opacity:.55;cursor:not-allowed}',
    '.rs-champ.rs-erreur{border-color:#b3261e;background:#fff6f5}',
    'select.rs-cache{position:absolute!important;opacity:0!important;pointer-events:none!important;',
    'width:1px!important;height:1px!important;min-width:0!important;margin:0!important;padding:0!important;',
    'border:0!important;overflow:hidden!important;clip-path:inset(50%)!important;z-index:-1!important}'
  ].join('');

  function css() {
    if (document.getElementById('rs-css')) return;
    var s = document.createElement('style');
    s.id = 'rs-css';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function txt(o) {
    return String((o && o.textContent) || '').replace(/\s+/g, ' ').trim();
  }

  function norm(v) {
    return String(v == null ? '' : v).toLowerCase().normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  }

  /* ---------- lecture des options du <select> ---------- */
  function liste(sel) {
    var out = [], vus = {}, dup = {}, i, o, t, e;
    for (i = 0; i < sel.options.length; i++) {
      o = sel.options[i];
      if (o.disabled) continue;
      t = txt(o) || o.label || '';
      e = { o: o, i: i, texte: t, valeur: o.value || '' };
      e.k = norm(t);
      if (e.k) { if (vus[e.k]) dup[e.k] = true; vus[e.k] = true; }
      out.push(e);
    }
    for (i = 0; i < out.length; i++) {
      e = out[i];
      /* deux clients du même nom : on ajoute le code pour les distinguer */
      e.disp = (e.k && dup[e.k]) ? (e.texte + (e.valeur ? ' · ' + e.valeur : ' · ' + (e.i + 1))) : e.texte;
      if (!e.disp) e.disp = e.valeur;
    }
    return out;
  }

  /* ---------- recherche de l'option qui correspond à la saisie ---------- */
  function chercher(l, v) {
    var q = norm(v), i;
    if (!q) return null;
    for (i = 0; i < l.length; i++) if (norm(l[i].disp) === q) return l[i];
    for (i = 0; i < l.length; i++) if (l[i].k === q) return l[i];
    for (i = 0; i < l.length; i++) if (norm(l[i].valeur) === q) return l[i];
    for (i = 0; i < l.length; i++) if (l[i].k && l[i].k.indexOf(q) === 0) return l[i];
    for (i = 0; i < l.length; i++) if (l[i].k && l[i].k.indexOf(q) > 0) return l[i];
    return null;
  }

  function appliquer(sel, e) {
    if (!e || !e.o) return false;
    if (sel.selectedIndex === e.i) return false;
    sel.selectedIndex = e.i;
    try { sel.dispatchEvent(new Event('input', { bubbles: true })); } catch (x) { }
    try { sel.dispatchEvent(new Event('change', { bubbles: true })); } catch (x) { }
    return true;
  }

  /* ---------- construction du champ de saisie ---------- */
  function installer(sel) {
    var rec = null;
    try {
      var id = sel.id || '';
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      inp.className = 'rs-champ' + (sel.className ? ' ' + String(sel.className).replace(/\brs-cache\b/g, '').trim() : '');
      inp.id = id ? id + '-saisie' : ('rs-saisie-' + (++N));
      var did = 'rs-dl-' + (++N);

      var dl = document.createElement('datalist');
      dl.id = did;
      inp.setAttribute('list', did);

      var al = sel.getAttribute('aria-label') || sel.getAttribute('title') || '';
      if (al) inp.setAttribute('aria-label', al);
      inp.title = 'Tapez les premi\u00e8res lettres pour filtrer la liste';
      if (sel.getAttribute('style')) inp.setAttribute('style', sel.getAttribute('style'));
      if (sel.getAttribute('placeholder')) inp.setAttribute('placeholder', sel.getAttribute('placeholder'));
      if (sel.disabled) inp.disabled = true;

      /* un « required » sur un select invisible bloquerait l'envoi sans
         pouvoir se laisser corriger : on le déplace sur le champ visible. */
      if (sel.hasAttribute('required')) {
        inp.required = true;
        sel.removeAttribute('required');
        sel.setAttribute('data-rs-requis', '1');
      }

      sel.parentNode.insertBefore(inp, sel);
      sel.parentNode.insertBefore(dl, sel.nextSibling);

      /* les <label for="..."> doivent pointer sur le champ visible */
      if (id) {
        var labs = document.getElementsByTagName('label'), k;
        for (k = 0; k < labs.length; k++) {
          if (labs[k].getAttribute('for') === id) { labs[k].setAttribute('for', inp.id); }
        }
      }

      rec = { sel: sel, inp: inp, dl: dl, sig: '', saisie: 0 };
      sel.__rsRec = rec;
      brancher(rec);
      remplir(rec, true);

      /* on masque le select en DERNIER : si quelque chose a échoué avant,
         il reste visible et utilisable */
      sel.classList.add('rs-cache');
      sel.setAttribute('data-rs', '1');
      return rec;
    } catch (err) {
      /* remise en état : aucune liste ne doit rester sans champ */
      try {
        if (rec) {
          if (rec.inp && rec.inp.parentNode) rec.inp.parentNode.removeChild(rec.inp);
          if (rec.dl && rec.dl.parentNode) rec.dl.parentNode.removeChild(rec.dl);
          sel.__rsRec = null;
        }
        sel.classList.remove('rs-cache');
        sel.removeAttribute('data-rs');
      } catch (x) { }
      return null;
    }
  }

  function brancher(rec) {
    var sel = rec.sel, inp = rec.inp;

    inp.addEventListener('input', function () {
      var e = chercher(liste(sel), inp.value);
      rec.saisie = 1;
      if (e) appliquer(sel, e);
      rec.saisie = 0;
      if (e || !norm(inp.value)) inp.classList.remove('rs-erreur');
      else inp.classList.add('rs-erreur');
    });

    inp.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        var e = chercher(liste(sel), inp.value);
        rec.saisie = 1;
        if (e) appliquer(sel, e);
        rec.saisie = 0;
        inp.classList.remove('rs-erreur');
        if (e || norm(inp.value)) { ev.preventDefault(); ev.stopPropagation(); }
        return;
      }
      if (ev.key === 'Escape') {
        var o = sel.options[sel.selectedIndex];
        inp.value = o ? txt(o) : '';
        inp.classList.remove('rs-erreur');
        ev.stopPropagation();
      }
    });

    /* fin de saisie : on valide si la saisie correspond, sinon on revient
       à la valeur réellement enregistrée (jamais d'état incohérent) */
    function terminer() {
      var e = chercher(liste(sel), inp.value);
      rec.saisie = 1;
      if (e) appliquer(sel, e);
      rec.saisie = 0;
      var o = sel.options[sel.selectedIndex];
      inp.value = o ? txt(o) : '';
      inp.classList.remove('rs-erreur');
    }
    inp.addEventListener('change', terminer);
    inp.addEventListener('blur', function () { if (document.contains(sel)) terminer(); });

    /* la liste a changé par le programme : on recale le texte */
    sel.addEventListener('change', function () {
      if (rec.saisie) return;
      if (document.activeElement !== inp) {
        var o = sel.options[sel.selectedIndex];
        inp.value = o ? txt(o) : '';
      }
      remplir(rec, false);
    });

    /* atteint au clavier (tabulation) : on passe la main au champ visible */
    sel.addEventListener('focus', function () {
      if (document.activeElement === sel) { try { inp.focus(); } catch (x) { } }
    });
  }

  /* ---------- (re)construction de la liste de suggestions ---------- */
  function signature(sel) {
    var parts = [sel.options.length], i;
    for (i = 0; i < sel.options.length; i++) parts.push(sel.options[i].textContent);
    return parts.join('\u0001');
  }

  function remplir(rec, force) {
    var sel = rec.sel, dl = rec.dl, inp = rec.inp;
    var s = signature(sel);
    if (force || s !== rec.sig) {
      rec.sig = s;
      var l = liste(sel), frag = document.createDocumentFragment(), i, e, op;
      var max = Math.min(l.length, MAX_OPTIONS);
      for (i = 0; i < max; i++) {
        e = l[i];
        if (!e.disp) continue;
        op = document.createElement('option');
        op.value = e.disp;
        if (e.valeur && norm(e.valeur) !== norm(e.disp)) op.label = e.valeur;
        frag.appendChild(op);
      }
      dl.textContent = '';
      dl.appendChild(frag);
    }
    if (document.activeElement !== inp) {
      var o = sel.options[sel.selectedIndex];
      var t = o ? txt(o) : '';
      if (inp.value !== t) inp.value = t;
    }
    if (!!sel.disabled !== !!inp.disabled) inp.disabled = !!sel.disabled;
  }

  /* ---------- balayage de la page ---------- */
  function utilisable(sel) {
    if (sel.multiple || sel.size > 1) return false;
    if (sel.hasAttribute('hidden')) return false;
    if (sel.style && sel.style.display === 'none') return false;
    if (sel.classList.contains('rs-cache')) return false;
    return true;
  }

  function balayer() {
    minuteur = null;
    var sels, i, sel, rec;
    try { sels = document.querySelectorAll('select'); } catch (x) { return; }
    for (i = 0; i < sels.length; i++) {
      sel = sels[i];
      rec = sel.__rsRec;
      if (rec) { if (document.contains(sel)) { remplir(rec, false); } continue; }
      if (!utilisable(sel)) continue;
      if (sel.options.length < SEUIL) continue;
      if (!sel.parentNode) continue;
      installer(sel);
    }
  }

  function planifier() {
    if (minuteur) return;
    minuteur = setTimeout(balayer, 80);
  }

  /* recale le texte quand le programme change la valeur sans événement */
  function synchroniser() {
    var recs, i, sel, rec, o, t;
    try { recs = document.querySelectorAll('select[data-rs]'); } catch (x) { return; }
    for (i = 0; i < recs.length; i++) {
      sel = recs[i];
      rec = sel.__rsRec;
      if (!rec) continue;
      if (document.activeElement !== rec.inp) {
        o = sel.options[sel.selectedIndex];
        t = o ? txt(o) : '';
        if (rec.inp.value !== t) rec.inp.value = t;
      }
      if (rec.sel.options.length !== (rec.n || -1)) {
        rec.n = rec.sel.options.length;
        remplir(rec, false);
      }
    }
  }

  function demarrer() {
    css();
    balayer();
    if (window.MutationObserver) {
      try {
        new MutationObserver(planifier).observe(document.documentElement,
          { childList: true, subtree: true, characterData: true });
      } catch (x) { }
    }
    setInterval(synchroniser, 900);
  }

  window.RechercheSelect = {
    version: VERSION,
    equiper: balayer,
    ouvrir: function (sel) {
      var rec = sel && sel.__rsRec;
      if (rec) { try { rec.inp.focus(); rec.inp.select(); } catch (x) { } return; }
    },
    liste: function (sel) { return sel && sel.options ? liste(sel) : []; },
    ouvert: function () { return false; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', demarrer, { once: true });
  } else {
    demarrer();
  }
})();
