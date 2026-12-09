'use strict';
// Lecteur OOXML volontairement restreint : aucune extraction disque ni évaluation.
const z=require('node:zlib'),{erreur}=require('./rh-registres');
const MAX=2*1024*1024,MAX_XML=16*1024*1024,HEAD=['Matricule','Date','Etat','Heures','Motif'];
const refuse=m=>{throw erreur(m);};
function archive(b){
 if(b.length>MAX)refuse('Fichier limité à 2 Mio.');
 if(b.length<22||b.readUInt32LE(0)!==0x04034b50)refuse('Fichier Excel ZIP invalide.');
 let end=-1;for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(b.readUInt32LE(i)===0x06054b50&&i+22+b.readUInt16LE(i+20)===b.length){end=i;break;}
 if(end<0)refuse('Archive ZIP invalide.');
 const count=b.readUInt16LE(end+10),start=b.readUInt32LE(end+16),size=b.readUInt32LE(end+12);
 if(b.readUInt32LE(end+4)!==0||count!==b.readUInt16LE(end+8)||!count||count>100||start+size!==end)refuse('Archive ZIP non prise en charge (100 entrées maximum).');
 const out=new Map();let p=start,total=0;
 for(let i=0;i<count;i++){
  if(p+46>end||b.readUInt32LE(p)!==0x02014b50)refuse('Répertoire ZIP invalide.');
  const flags=b.readUInt16LE(p+8),method=b.readUInt16LE(p+10),crc=b.readUInt32LE(p+16),compressed=b.readUInt32LE(p+20),raw=b.readUInt32LE(p+24),nl=b.readUInt16LE(p+28),el=b.readUInt16LE(p+30),cl=b.readUInt16LE(p+32),offset=b.readUInt32LE(p+42);
  const disk=b.readUInt16LE(p+34),next=p+46+nl+el+cl;if(next>end)refuse('Entrée ZIP tronquée.');
  const name=b.toString('utf8',p+46,p+46+nl);p=next;total+=raw;
  if(total>MAX_XML||raw>MAX_XML||compressed>MAX||flags&1||![0,8].includes(method)||disk!==0)refuse('Archive ZIP trop volumineuse ou chiffrée.');
  if(!/^[A-Za-z0-9_./\[\] -]+$/.test(name)||name.startsWith('/')||name.split('/').includes('..')||out.has(name))refuse('Chemin ZIP interdit ou dupliqué.');
  if(offset+30>start||b.readUInt32LE(offset)!==0x04034b50)refuse('Entrée ZIP invalide.');
  const localName=b.readUInt16LE(offset+26),extra=b.readUInt16LE(offset+28),data=offset+30+localName+extra;
  if(b.toString('utf8',offset+30,offset+30+localName)!==name||b.readUInt16LE(offset+8)!==method||data+compressed>start)refuse('Entrée ZIP incohérente.');
  let bytes;try{bytes=method===0?b.subarray(data,data+compressed):z.inflateRawSync(b.subarray(data,data+compressed),{maxOutputLength:Math.min(raw+1,MAX_XML)});}catch(_){refuse('Décompression ZIP refusée.');}
  if(bytes.length!==raw||z.crc32(bytes)!==crc)refuse('Contrôle ZIP invalide.');
  if(/vba|macros|externalLinks|embeddings|activeX/i.test(name))refuse('Macros, objets et liens externes interdits.');
  const s=bytes.toString('utf8');if(/\.xml$|\.rels$/i.test(name)&&/<!DOCTYPE|<!ENTITY|macroEnabled|vbaProject|TargetMode\s*=\s*["']External/i.test(s))refuse('Macros ou liens externes interdits.');
  if(!/^xl\/worksheets\/[\w.-]+\.xml$/.test(name)&&/<\s*(?:\w+:)?f(?:\s|\/?>)/i.test(s))refuse('Formules interdites, même avec résultat mémorisé.');
  out.set(name,s);
 }
 if(p!==end)refuse('Répertoire ZIP incohérent.');return out;
}
function decode(s){
 const morceaux=[];let debut=0;
 for(let i=0;i<s.length;i++){
  if(s[i]!=='&')continue;
  morceaux.push(s.slice(debut,i));let fin=i+1;
  // XML n'a que cinq entités nommées. Une référence Unicode tient en
  // huit chiffres hexadécimaux au plus : recherche bornée, jamais de
  // recherche du prochain « ; » à travers le reste du document.
  while(fin<s.length&&fin-i<=12&&s[fin]!==';'){
   if(!/[A-Za-z0-9#]/.test(s[fin]))refuse('Entité XML mal formée.');fin++;
  }
  if(s[fin]!==';'||fin-i>12)refuse('Entité XML non terminée ou trop longue.');
  const e=s.slice(i+1,fin),nommees={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};let valeur;
  if(Object.hasOwn(nommees,e))valeur=nommees[e];
  else if(/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(e)){
   const n=e[1]==='x'?parseInt(e.slice(2),16):Number(e.slice(1));
   if(!(n===9||n===10||n===13||n>=32&&n<=0xd7ff||n>=0xe000&&n<=0xfffd||n>=0x10000&&n<=0x10ffff))refuse('Entité XML interdite.');
   valeur=String.fromCodePoint(n);
  }else refuse('Entité XML interdite.');
  morceaux.push(valeur);i=fin;debut=fin+1;
 }
 morceaux.push(s.slice(debut));return morceaux.join('');
}
function xml(s){
 if(!s||s.length>MAX_XML||/<!DOCTYPE|<!ENTITY/i.test(s))refuse('XML Excel absent ou interdit.');
 const root={n:'root',a:{},c:[],t:''},stack=[root];let pos=0,nodes=0;
 // Sticky : ne pas recommencer la recherche après chaque caractère si
 // une balise/commentaire est incomplet (même famille de risque que &).
 const re=/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<[^>]*>|[^<]+/y;let m;
 while((m=re.exec(s))){if(m.index!==pos)refuse('XML mal formé.');pos=re.lastIndex;const t=m[0];if(t.startsWith('<?')||t.startsWith('<!--'))continue;
  if(t.startsWith('</')){if(stack.length===1||stack.pop().tag!==t.slice(2,-1).trim())refuse('XML non équilibré.');}
  else if(t.startsWith('<')){
   const hit=t.match(/^<([\w:.-]+)((?:\s+[\s\S]*)?)\/?>(?:)$/);if(!hit||++nodes>200000||stack.length>32)refuse('XML Excel non pris en charge.');
     const a=Object.create(null),attrs=hit[2].replace(/\/$/,'');let p=0;const ar=/\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;let am;
   while((am=ar.exec(attrs))){if(am.index!==p||Object.hasOwn(a,am[1]))refuse('Attribut XML invalide.');p=ar.lastIndex;a[am[1]]=decode(am[2]??am[3]);}if(attrs.slice(p).trim())refuse('Attribut XML invalide.');
   const node={n:hit[1].split(':').pop(),tag:hit[1],a,c:[],t:''};stack.at(-1).c.push(node);if(!t.endsWith('/>'))stack.push(node);
  }else stack.at(-1).t+=decode(t);
 }
 if(pos!==s.length||stack.length!==1||root.c.length!==1)refuse('XML incomplet.');return root.c[0];
}
const children=(n,k)=>n?.c.filter(x=>x.n===k)??[];
const child=(n,k)=>children(n,k)[0];
const texts=n=>n?n.t+n.c.map(texts).join(''):'';
function formatDate(id,code){
 if(id>=14&&id<=17||id===22)return true;
 // 18..21 et 45..47 sont des heures/durées, pas des dates civiles.
 if(id>=18&&id<=21||id>=45&&id<=47)return false;
 if(code===undefined)return false;
 let calendrier=false;
 for(let i=0;i<code.length;i++){
  const c=code[i];if(c===';')break; // section positive correspondant aux séries 2026
  if(c==='\\'||c==='_'||c==='*'){if(++i>=code.length)return false;continue;}
  if(c==='"'||c==='['){const fin=c==='"'?'"':']';while(++i<code.length&&code[i]!==fin){}if(i===code.length)return false;continue;}
  if(/[dy]/i.test(c))calendrier=true;
 }
 return calendrier;
}
function civil(v){
 if(typeof v!=='string')refuse('Date requise : vraie date Excel, AAAA-MM-JJ ou JJ/MM/AAAA.');
 let s=v.trim();const fr=s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);if(fr)s=`${fr[3]}-${fr[2]}-${fr[1]}`;
 const d=new Date(s+'T00:00:00Z');if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(+d)||d.toISOString().slice(0,10)!==s)refuse('Date inexistante ou format non reconnu.');return s;
}
function lire(b,nom,periode){
 if(!/\.xlsx$/i.test(nom))refuse('Seuls les fichiers .xlsx sont acceptés.');
 if(!/^2026-(0[1-9]|1[0-2])$/.test(periode))refuse('Mois 2026 requis.');
 const files=archive(b),wb=xml(files.get('xl/workbook.xml')),rels=xml(files.get('xl/_rels/workbook.xml.rels'));
 const sheets=children(child(wb,'sheets'),'sheet').filter(s=>s.a.name==='Presences');if(sheets.length!==1)refuse('Un onglet nommé exactement Presences est requis.');
 const rel=children(rels,'Relationship').find(r=>r.a.Id===sheets[0].a['r:id']);
 if(!rel||!rel.a.Type?.endsWith('/worksheet')||!rel.a.Target)refuse('Onglet Presences invalide.');
 const target=rel.a.Target.startsWith('/')?rel.a.Target.slice(1):'xl/'+rel.a.Target;if(!/^xl\/worksheets\/[\w.-]+\.xml$/.test(target))refuse('Chemin onglet invalide.');
 const sh=xml(files.get(target)),ss=files.has('xl/sharedStrings.xml')?children(xml(files.get('xl/sharedStrings.xml')),'si').map(texts):[];
 const styles=files.has('xl/styles.xml')?xml(files.get('xl/styles.xml')):null;
 const formats=new Map(children(child(styles,'numFmts'),'numFmt').map(f=>[+f.a.numFmtId,f.a.formatCode]));
  const dateStyles=children(child(styles,'cellXfs'),'xf').map(f=>{const id=+f.a.numFmtId;return formatDate(id,formats.get(id));});
 const date1904=child(wb,'workbookPr')?.a.date1904;const epoch=['1','true'].includes(date1904)?Date.UTC(1904,0,1):Date.UTC(1899,11,30);
 // Une formule hors feuille import n'est jamais exécutée mais reste interdite.
 for(const [name,s] of files)if(name!==target&&/^xl\/worksheets\/[\w.-]+\.xml$/.test(name)&&/<\s*(?:\w+:)?f(?:\s|\/?>)/i.test(s))refuse('Formules interdites dans les autres onglets.');
 const lignes=[],erreurs=[],seen=new Set(),rowSeen=new Set();let dataRows=0,header=false;
 for(const row of children(child(sh,'sheetData'),'row')){
  const rn=Number(row.a.r);if(!Number.isInteger(rn)||rn<1||rn>10000||rowSeen.has(rn))refuse('Numéros de ligne invalides (10000 maximum).');rowSeen.add(rn);
  const values=Array(5).fill('');let extra=false,formule=false,cols=new Set();
  for(const c of children(row,'c')){
   const ref=c.a.r?.match(/^([A-Z]+)([1-9]\d*)$/);if(!ref||+ref[2]!==rn||cols.has(ref[1]))refuse('Référence cellule invalide.');cols.add(ref[1]);
   if(child(c,'f'))formule=true;
   let v=child(c,'v')?.t??'';const type=c.a.t;
   if(type==='inlineStr')v=texts(child(c,'is'));else if(type==='s'){if(!/^\d+$/.test(v)||ss[+v]===undefined)refuse('Texte partagé invalide.');v=ss[+v];}
   else if(v!==''&&(!type||type==='n')){v=Number(v);if(!Number.isFinite(v))refuse('Nombre Excel invalide.');if(dateStyles[+c.a.s]&&ref[1]==='B'){if(!Number.isInteger(v))v='date avec heure interdite';else{const d=new Date(epoch+v*86400000);v=Number.isFinite(+d)?d.toISOString().slice(0,10):'date invalide';}}}
   else if(v!==''&&type!=='str'&&type!=='d')v={invalide:true};
   const col=ref[1].charCodeAt(0)-65;if(ref[1].length===1&&col<5)values[col]=v;else if(v!=='')extra=true;
  }
  if(rn===1){header=true;if(formule||extra||values.some((v,i)=>v!==HEAD[i]))refuse('En-têtes exacts sans formule requis : '+HEAD.join(', ')+'.');continue;}
  if(values.every(v=>v==='')&&!extra&&!formule)continue;if(++dataRows>5000)refuse('5000 lignes de données maximum.');
  try{
   if(formule)refuse('Formule interdite, même avec résultat mémorisé.');if(extra)refuse('Colonnes supplémentaires non vides interdites.');
   const [matricule,d,e,h,motif]=values;if(typeof matricule!=='string'||!matricule||matricule!==matricule.trim()||matricule.length>40)refuse('Matricule requis au format texte exact (zéros initiaux conservés).');
   const date=civil(d);if(!date.startsWith(periode+'-'))refuse('Date hors du mois sélectionné '+periode+'.');
   const etat=String(e).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();if(!['presence','absence','repos'].includes(etat))refuse('Etat : Présence, Absence ou Repos uniquement.');
   const hs=typeof h==='number'?String(h):h;if(typeof hs!=='string'||!/^\d+(?:[.,]\d{1,3})?$/.test(hs.trim()))refuse('Heures requises, trois décimales maximum.');const heures=Number(hs.trim().replace(',','.'));if(heures>24||etat!=='presence'&&heures!==0)refuse('Heures entre 0 et 24 ; zéro obligatoire hors présence.');
   if(typeof motif!=='string'||motif.trim().length<3||motif.trim().length>300)refuse('Motif obligatoire : 3 à 300 caractères.');
   const key=JSON.stringify([matricule,date]);if(seen.has(key))refuse('Doublon salarié/date dans le fichier.');seen.add(key);
   lignes.push({ligne:rn,matricule,date,etat,heures,motif:motif.trim()});
  }catch(e){if(!e.statusCode)throw e;erreurs.push({ligne:rn,message:e.message});}
 }
 if(!header)refuse('En-têtes manquants.');if(!dataRows)erreurs.push({ligne:0,message:'Le fichier est vide : remplissez Presences sans importer les exemples.'});
 return {lignes,erreurs};
}
module.exports={lire,MAX};
