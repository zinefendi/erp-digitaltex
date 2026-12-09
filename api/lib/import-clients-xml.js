'use strict';
// ---------------------------------------------------------------------------
// 0.21.39 — Lecture d'un export XML de l'ancien logiciel de gestion commerciale
// (WINDEV_TABLE, encodage ISO-8859-1). Aucune dépendance : lecture par balises.
// Le fichier est un tableau de fiches clients ; les valeurs sont bourrées
// d'espaces de remplissage et de retours à la ligne (&#13;) : on les nettoie.
// ---------------------------------------------------------------------------

const net = (v) => String(v == null ? '' : v)
  .replace(/&#13;/g, ' ').replace(/&#10;/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

// décode selon l'en-tête du fichier (ISO-8859-1 par défaut, UTF-8 si annoncé)
function decoder(buf) {
  const tete = buf.toString('latin1', 0, Math.min(buf.length, 200));
  return /encoding\s*=\s*["']utf-?8/i.test(tete) ? buf.toString('utf8') : buf.toString('latin1');
}

function champ(bloc, nom) {
  const m = bloc.match(new RegExp('<' + nom + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + nom + '>'));
  return m ? net(m[1]) : '';
}

// Le fixe peut contenir plusieurs numéros séparés par - / , ou ;
function fixes(v) {
  return net(v).split(/[-/,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 3);
}

function lireClients(buf) {
  const s = decoder(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'latin1'));
  const blocs = s.match(/<client__[^>]*>[\s\S]*?<\/client__[^>]*>/g) || [];
  const out = [];
  for (const b of blocs) {
    const nom = champ(b, 'Raison_sosial');
    if (!nom) continue;
    const pays = champ(b, 'Pays') || 'Tunisie';
    const tc = champ(b, 'Type_client').toLowerCase();
    const tva = champ(b, 'Tva');
    // Type : la valeur du logiciel est explicite (LOCAL / EXPORT) ; sinon on déduit
    // d'un taux de TVA à 0 ou d'un pays étranger.
    const estExport = tc === 'export' ? true : tc === 'local' ? false
      : (tva === '0' || (pays && pays.toLowerCase() !== 'tunisie'));
    const fx = fixes(champ(b, 'Telephone_fix'));
    const contact = champ(b, 'Contact');
    const gsm = champ(b, 'Telephone_GSM');
    out.push({
      name: nom.slice(0, 120),
      groupe: '',
      type_client: estExport ? 'export' : 'local',
      devise: estExport ? 'EUR' : 'DT',
      mf: champ(b, 'Matricle_fiscale').toUpperCase().slice(0, 40),
      rc: champ(b, 'Registre_de_commerce').slice(0, 40),
      fodec: champ(b, 'FODEC') === '0' ? 'non' : 'oui',
      contact: contact.slice(0, 120), phone: gsm.slice(0, 40),
      contact2: '', gsm2: '',
      tel1: fx[0] || '', tel2: fx[1] || '', tel3: fx[2] || '',
      fax: champ(b, 'Fax').slice(0, 40),
      email: champ(b, 'EMail').toLowerCase().slice(0, 160),
      pays: pays.slice(0, 60),
      ville: champ(b, 'Ville').slice(0, 80),
      cp: champ(b, 'CodePostal').slice(0, 20),
      address: champ(b, 'Adresse').slice(0, 300),
      liv_address: '', liv_ville: '', liv_cp: '',
      code_ancien: champ(b, 'Code_client').slice(0, 40),
      cin: champ(b, 'CIN').slice(0, 40),
      incomplet: !contact || !gsm,
    });
  }
  return out;
}

module.exports = { lireClients, decoder };
