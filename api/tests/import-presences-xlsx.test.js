'use strict';
const test=require('node:test'),A=require('node:assert/strict'),X=require('../lib/xlsx');
const fs=require('node:fs');
const H=['Matricule','Date','Etat','Heures','Motif'];
function lire(lignes,nom='presences.xlsx',periode='2026-11'){
 const I=require('../lib/import-presences-xlsx');
 return I.lire(X.classeur([{nom:'Presences',lignes:[H,...lignes]}]),nom,periode);
}
test('lecture : matricule texte, accents/casse, dates ISO/françaises et virgule',()=>{
 const x=lire([['0002','2026-11-01','PRÉSENCE','7,5','Saisie vérifiée'],['2','02/11/2026','Repos',0,'Repos prévu']]);
 A.deepEqual(x.erreurs,[]);A.equal(x.lignes[0].matricule,'0002');A.equal(x.lignes[0].heures,7.5);A.equal(x.lignes[1].date,'2026-11-02');
});
test('lecture : rejette chaque ligne invalide et conserve les numéros Excel',()=>{
 const x=lire([['2','31/11/2026','Présence',8,'Date erronée'],[2,'2026-11-01','Presence',8,'Nombre interdit'],['2','2026-12-01','Presence',8,'Hors mois'],['2','2026-11-03','Absence',1,'Heures interdites'],['2','2026-11-04','Repos',0,''],['2','2026-11-05','Presence',24.001,'Trop long']]);
 A.equal(x.erreurs.length,6);A.deepEqual(x.erreurs.map(e=>e.ligne),[2,3,4,5,6,7]);
});
test('lecture : doublons, lignes vides, fichier vide et limite lignes',()=>{
 A.ok(lire([[],['2','2026-11-01','Presence',8,'Vérifié'],['2','01/11/2026','Presence',8,'Vérifié']]).erreurs.some(e=>/doublon/i.test(e.message)));
 A.ok(lire([]).erreurs.length);
 A.throws(()=>lire(Array.from({length:5001},()=>['2','2026-11-01','Presence',8,'Vérifié'])),/5000/);
});
test('lecture : extensions et archives défectueuses refusées',()=>{
 A.throws(()=>lire([],'test.xlsm'),/xlsx/);const I=require('../lib/import-presences-xlsx');
 A.throws(()=>I.lire(Buffer.from('pas une archive'),'test.xlsx','2026-11'),/ZIP|Excel/);
 A.throws(()=>I.lire(Buffer.alloc(2*1024*1024+1),'test.xlsx','2026-11'),/2 Mio/);
});
test('modèle : feuilles attendues, lignes import vides',()=>{
 const I=require('../lib/import-presences-xlsx'),b=fs.readFileSync(require('node:path').join(__dirname,'../assets/modele-presences.xlsx'));
 const x=I.lire(b,'modele.xlsx','2026-11');A.equal(x.lignes.length,0);A.ok(x.erreurs.some(e=>/vide/i.test(e.message)));
});
const {modifier}=require('./_xlsx-fixture');
const fixture=()=>X.classeur([{nom:'Presences',lignes:[H,['0002','2026-11-01','Présence',8,'Essai fictif']]}]);
const parse=b=>require('../lib/import-presences-xlsx').lire(b,'essai.xlsx','2026-11');
test('lecture : formule avec cache signalée à sa ligne Excel, confirmation impossible',()=>{
 const b=modifier(fixture(),f=>f.set('xl/worksheets/sheet1.xml',f.get('xl/worksheets/sheet1.xml').replace('<v>8</v>','<f>4+4</f><v>8</v>')));
 const x=parse(b);A.equal(x.erreurs[0].ligne,2);A.match(x.erreurs[0].message,/formule/i);A.equal(x.lignes.length,0);
});
test('lecture : vraie date Excel et texte partagé sans perdre les zéros',()=>{
 const b=modifier(fixture(),f=>{
  f.set('xl/worksheets/sheet1.xml',f.get('xl/worksheets/sheet1.xml').replace('<c r="B2" t="inlineStr"><is><t xml:space="preserve">2026-11-01</t></is></c>','<c r="B2" s="0"><v>46327</v></c>').replace('<c r="A2" t="inlineStr"><is><t xml:space="preserve">0002</t></is></c>','<c r="A2" t="s"><v>0</v></c>'));
  f.set('xl/styles.xml',f.get('xl/styles.xml').replace('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>','<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0"/>'));
  f.set('xl/sharedStrings.xml','<sst><si><t>0002</t></si></sst>');
 });
 const x=parse(b);A.deepEqual(x.erreurs,[]);A.equal(x.lignes[0].matricule,'0002');A.equal(x.lignes[0].date,'2026-11-01');
});
test('lecture : macros renommées, liens externes, entités et archives excessives refusés',()=>{
 for(const [name,value] of [['xl/vbaProject.bin','macro'],['xl/externalLinks/link.xml','<x/>'],['xl/workbook.xml','<!DOCTYPE x [<!ENTITY evil SYSTEM "file:///no">]><workbook/>']])A.throws(()=>parse(modifier(fixture(),f=>f.set(name,value))),/interdit/);
 const count=modifier(fixture(),f=>{for(let i=0;i<101;i++)f.set(`extra${i}.xml`,'<x/>');});A.throws(()=>parse(count),/100/);
 const bomb=Buffer.from(fixture());let p=bomb.readUInt32LE(bomb.length-6);bomb.writeUInt32LE(20*1024*1024,p+24);A.throws(()=>parse(bomb),/volumineuse/);
});
test('XML strict : rejette 10k, 40k et 80k esperluettes sans point-virgule',()=>{
 for(const taille of [10000,40000,80000]){
  const b=modifier(fixture(),f=>f.set('xl/workbook.xml',f.get('xl/workbook.xml').replace('<sheets>','&'.repeat(taille)+'<sheets>')));
  A.throws(()=>parse(b),/entité XML/i,`${taille} esperluettes doivent être refusées`);
 }
});
test('XML strict : entités nommées et numériques valides, malformées refusées en texte et attribut',()=>{
 const valide=modifier(fixture(),f=>f.set('xl/worksheets/sheet1.xml',f.get('xl/worksheets/sheet1.xml').replace('Essai fictif','Essai &amp; &lt; &gt; &quot; &apos; &#233; &#xE9;')));
 A.equal(parse(valide).lignes[0].motif,'Essai & < > " \' é é');
 for(const entite of ['&','&amp','&inconnue;','&&amp;','&#0;','&#xD800;','&#x110000;','&#1;','&'+'a'.repeat(80000)]){
  for(const attribut of [false,true]){
   const b=modifier(fixture(),f=>f.set('xl/workbook.xml',f.get('xl/workbook.xml').replace('<sheets>',attribut?`<sheets invalide="${entite}">`:`${entite}<sheets>`)));
   A.throws(()=>parse(b),/entité XML/i);
  }
 }
});
test('XML : balises et attributs malformés ne sont pas sautés par une recherche globale',()=>{
 for(const invalide of ['<'.repeat(80000),' '.repeat(80000)+'=invalide']){
  const b=modifier(fixture(),f=>f.set('xl/workbook.xml',f.get('xl/workbook.xml').replace('<sheets>',`<sheets ${invalide}>`)));
  A.throws(()=>parse(b),/XML/i);
 }
});
function dateNumerique(id,code,serial=46327,systeme1904=false){
 return modifier(fixture(),f=>{
  f.set('xl/worksheets/sheet1.xml',f.get('xl/worksheets/sheet1.xml').replace('<c r="B2" t="inlineStr"><is><t xml:space="preserve">2026-11-01</t></is></c>',`<c r="B2" s="0"><v>${serial}</v></c>`));
  let styles=f.get('xl/styles.xml').replace('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',`<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0"/>`);
  if(code!==undefined)styles=styles.replace('<fonts ',`<numFmts count="1"><numFmt numFmtId="${id}" formatCode="${code.replace(/&/g,'&amp;').replace(/"/g,'&quot;')}"/></numFmts><fonts `);
  f.set('xl/styles.xml',styles);
  if(systeme1904)f.set('xl/workbook.xml',f.get('xl/workbook.xml').replace('<sheets>','<workbookPr date1904="1"/><sheets>'));
 });
}
test('dates : formats horaires seuls intégrés ou personnalisés ne deviennent jamais une date',()=>{
 for(const id of [18,19,20,21,45,46,47]){const x=parse(dateNumerique(id));A.equal(x.lignes.length,0,`format ${id}`);A.equal(x.erreurs[0].ligne,2);}
 for(const code of ['hh:mm','hh:mm:ss','[h]:mm:ss','mm:ss.0','h:mm AM/PM','"day" hh:mm','hh:mm\\d','hh:mm;yyyy-mm-dd']){
  const x=parse(dateNumerique(164,code));A.equal(x.lignes.length,0,code);A.equal(x.erreurs[0].ligne,2);
 }
});
test('dates : systèmes 1900/1904, format personnalisé et cellule ISO conservés',()=>{
 for(const b of [dateNumerique(14),dateNumerique(22),dateNumerique(164,'yyyy-mm-dd'),dateNumerique(164,'dd/mm/yyyy hh:mm'),dateNumerique(14,undefined,44865,true)]){
  const x=parse(b);A.deepEqual(x.erreurs,[]);A.equal(x.lignes[0].date,'2026-11-01');
 }
 const iso=modifier(fixture(),f=>f.set('xl/worksheets/sheet1.xml',f.get('xl/worksheets/sheet1.xml').replace('<c r="B2" t="inlineStr"><is><t xml:space="preserve">2026-11-01</t></is></c>','<c r="B2" t="d"><v>2026-11-01</v></c>')));
 A.equal(parse(iso).lignes[0].date,'2026-11-01');
});
