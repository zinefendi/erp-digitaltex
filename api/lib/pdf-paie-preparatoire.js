'use strict';
// PDF d'un instantané conservé : aucun recalcul ni lecture du dossier courant.
const {PDFDocument,rgb}=require('pdf-lib');
const {polices}=require('./pdf-fiches');
async function generer(b){
 const doc=await PDFDocument.create(),fonts=await polices(doc),s=b.instantane,r=s.resultat;
 doc.setTitle('BULLETIN PRÉPARATOIRE — '+r.periode);doc.setSubject('Non valable pour paiement ou déclaration');
 let page,y;
 function nouvelle(){page=doc.addPage([595.28,841.89]);y=795;page.drawText('BULLETIN PRÉPARATOIRE',{x:40,y,size:18,font:fonts.g,color:rgb(.65,.1,.1)});y-=25;page.drawText('NON VALABLE POUR PAIEMENT OU DÉCLARATION',{x:40,y,size:10,font:fonts.g});y-=30;page.drawText('Préparatoire uniquement • Révision '+b.revision,{x:40,y:25,size:9,font:fonts.r});}
 function ligne(t,gras=false){
  const texte=String(t).replace(/[\u0000-\u001f\u007f]/g,' ');let courant='';
  // Couper aussi les mots longs ; aucune chaîne saisie ne déborde hors de la page.
  for(const ch of texte){if(fonts.r.widthOfTextAtSize(courant+ch,10)>510){dessiner(courant,gras);courant='';}courant+=ch;}dessiner(courant,gras);
 }
 function dessiner(t,g){if(!page||y<65)nouvelle();page.drawText(t,{x:40,y,size:10,font:g?fonts.g:fonts.r});y-=17;}
 nouvelle();ligne('Période : '+r.periode+' • Révision : '+b.revision+' • Identifiant : '+b.id,true);
 ligne('Salarié : '+s.salarie.matricule+' — '+s.salarie.prenom+' '+s.salarie.nom);
 ligne('Créé le : '+new Date(b.cree_le).toISOString()+' • Source fiche v'+b.version_source);
 ligne('Contrat : '+s.contrat.type+' • '+s.contrat.mode+' • profil '+s.contrat.profil);
 ligne('Effet : '+s.contrat.debut+' → '+(s.contrat.fin||'sans fin')+' • Base contractuelle : '+Number(s.contrat.salaire).toFixed(3)+' DT');
 ligne('Moteur : '+s.moteur+' • API '+s.version_api);ligne('Règles NON VALIDÉES : '+s.regles.source);
 ligne('Montants indicatifs en DT',true);
 for(const [cle,label] of [['base','Base rémunérée'],['hs','Heures supplémentaires'],['brut','Brut'],['assiette_cnss','Assiette sociale'],['cnss','Cotisation salariale'],['fonds','Fonds salarié'],['irpp','IRPP indicatif'],['css','CSS indicative'],['nature','Avantages en nature'],['avances','Avances retenues'],['prets','Prêts retenus'],['net','Net indicatif'],['charges','Charges patronales partielles'],['cout','Coût patronal partiel']])ligne(label+' : '+Number(r[cle]).toFixed(3),cle==='net');
 ligne('Variables enregistrées (sans import automatique de pointage)',true);
 for(const [cle,val] of Object.entries(s.variables)){if(cle==='rubriques'){for(const l of val)ligne(l.libelle+' : '+Number(l.montant).toFixed(3)+' DT • cotisable '+l.cotisable+' • imposable '+l.imposable+' • nature '+l.nature);}else ligne(cle+' : '+String(val));}
 ligne('Contrôles bloquants conservés',true);for(const t of r.blocages)ligne('• '+t);if(s.note)ligne('Note : '+s.note);
 ligne('Aucune validation comptable, aucun virement et aucune déclaration produits.',true);
 return doc.save();
}
module.exports={generer};
