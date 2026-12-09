# Plan de réalisation — RH et PAIE DIGITAL-TEX

Objectif : socle intégré dans la base Gestion 0.22.3, sans reprendre la production 0.23.0 suspendue. Exécution directe demandée par l'utilisateur le 01/11/2026.

## Décisions et limites
- Profils de présentation/proratisation : 26 j × 8 h = 208 h, lundi-samedi ; 22 j × 8 h = 176 h, lundi-vendredi. Un mois complet mensualisé conserve son salaire même si le calendrier comporte 20, 21 ou 23 jours travaillables.
- Régime hebdomadaire et diviseur HS sont indépendants de ces profils : 48 h / 208 h ou 40 h / 173,333333 h ; une modification exige une justification. Les jours du calendrier ne deviennent pas artificiellement 22 ou 26 pointages.
- Migration 031 réservée au RH/PAIE ; 030 reste réservée au travail de coupe non déployé.
- Les paramètres sociaux/fiscaux sont datés. Le paramétrage initial est une proposition 2026 NON validée. Aucun bulletin définitif tant que les règles et un bulletin de référence ne sont pas attestés par un utilisateur autorisé.
- Aucun montant de prime conventionnelle incertain préchargé. Barème conventionnel à saisir avec source et date. Exonération, contrat spécial et règle non prise en charge : blocage, pas repli silencieux.
- Pas d'envoi des données RH à une IA. Droits individuels et synthèse séparés ; audit sans détail salarial en clair dans le journal général.
- Pas de commit, tag ou push sans demande explicite. Travail local, tests et livraison du document ; toute mise en production nécessite sauvegarde et contrôle.

## Fichiers / tâches
1. `api/tests/paie-moteur.test.js` puis `api/lib/paie-moteur.js` : profils, calendrier, calcul brut/net/coût, barème, assiettes distinctes, validation ; tester absence, horaire, HS, avantages, congés, année absente, arrondis.
2. `api/tests/rh-paie.test.js`, `api/migrations/031_rh_paie.sql`, `api/lib/routes-rh-paie.js` : contrats datés, dossiers confidentiels, affectations personne/poste avec pont prod.ouvriers, présences, congés et prêts, variables, bulletins figés, règles, journal, états préparatoires et PDF.
3. `web/erp-rh-paie.js`, `web/erp-coquille.js`, `web/index.html`, catalogue droits : écrans intégrés, formulaires et simulation sans écriture. Conserver l'ergonomie actuelle.
4. Tests suite complète : distinguer les 2 échecs initiaux. Vérifier droits, conflits de version, refus de validation et historique. Revue indépendante en lecture seule.
5. Document complet : périmètre livré vs prévu, modes 22/26, formules, sources, droits, parcours et recette comptable ; publication A4 pour référence documentaire.

## Risques à vérifier
1. Double retenue des absences pour un horaire : heures rémunérées explicites, pas de seconde soustraction.
2. Samedi du profil 22 jours : non travaillé, pas automatiquement une HS sans classification hebdomadaire.
3. Modification rétroactive : instantané du contrat et paramètres figé avec chaque bulletin.
4. Salaire divulgué à production/direction : routes individuelles refusées, synthèse agrégée seulement.
5. Faux coût complet : CNSS, fonds, AT, TFP et FOPROLOS détaillés ; taux AT non renseigné bloque le définitif.

## Registre d'exécution
- Sources actives récupérées via SSH ; version Docker 0.22.3. Base initiale 211/213 ; échecs PDF OF et suppression client.
- JORT 2026 n°44 : téléchargement et lecture proxy expirés ; ne pas présenter le texte intégral comme lu. Note commune 3/2025 lue. Grilles Jornata consultées mais non autorité primaire : validation requise.
- Incrément local du 01/11/2026 : moteur pur `lib/paie-moteur.js` et route `POST /api/paie/simuler` enregistrée, sans migration, écriture métier ni déploiement. Aucun salarié réel utilisé.
- 16 tests moteur + 4 tests API ajoutés ; suite complète : 233 tests, 231 réussis, mêmes 2 échecs initiaux (PDF OF, suppression client). Les refus 401/403, les entrées invalides, le refus de taux approuvés fournis par le poste et l'absence d'ajout au journal d'audit sont testés.
- Exemple 1000 DT recomputé avec Decimal indépendant : IRPP 59,432 ; CSS 4,064 ; net 839,704 selon la formule PROVISOIRE du moteur. Ce n'est pas un bulletin de référence réglementaire. Ancienne attente du test 59,431 corrigée après recomputation.
- Tous les résultats restent explicitement non définitifs, même avec règles marquées validées. Régularisation cumulée annuelle, grille textile, exonérations, proratisation entrée/sortie, plafonds et assiettes particulières restent à intégrer/valider. Le coût est marqué incomplet sans taux AT.
- À suivre : contrats et affectations datés avec migrations/droits, puis variables et écrans ; aucune de ces fonctions nouvelles n'est encore livrée. Document complet encore à produire.
- Incrément suivant du 01/11/2026, LOCAL UNIQUEMENT : migration `031_rh_paie.sql`, routes `routes-rh-paie.js`, écrans `erp-rh-paie.js` et navigation intégrée. Dossiers CIN/CNSS/RIB/famille, contrats/rémunérations datés, affectation RH principale aux postes actifs, clôtures conservées, variables mensuelles et simulation. Pas de suppression ni bulletin définitif.
- Concurrence : bail 30 minutes + version entière obligatoire, sérialisation sur personne et contrôle base des chevauchements. Historique détaillé dans `rh.historique_confidentiel` en ajout seul ; audit général limité à l'action et l'identifiant, sans identité confidentielle ni montants.
- Visibilité `salaires` exigée en plus des droits fonctionnels. Les droits éléments seuls permettent de saisir sans recevoir le dossier CIN/RIB ; réponse d'écriture limitée à la version. Lectures dossier/variables/simulation sous instantané répétable. Variables manquantes distinctes des zéros explicites. Nettoyage du dialogue RH à la sortie de session ; réponses obsolètes de mois ignorées.
- Tests au terme de cet incrément : 244 au total, 242 réussites, mêmes 2 échecs de référence PDF OF et suppression client. 11 tests d'intégration RH/paie ajoutés (31 nouveaux tests avec les 16 moteur et 4 simulation précédents). Syntaxe Node contrôlée. Relecture indépendante effectuée et garde-fous corrigés, dont le maintien des dates civiles PostgreSQL sans conversion UTC.
- Recette DOM intégrée réussie sur données exclusivement fictives : connexion, liste dossiers, identité, contrat, variables, prime, simulation affichée, sauvegarde, relecture, nettoyage déconnexion ; aucune erreur JavaScript remontée. Vérification VISUELLE NON CONFIRMÉE : navigateur Windows ouvert, puis deux appels expirés ; aucun rendu écran déclaré validé.
- Limites : affectation RH n'altère pas les tâches d'OF ni le pointage ; congés en simple saisie mensuelle sans gestion des droits acquis ; avances/prêts = retenues mensuelles sans échéancier ; déductions fiscales famille non automatiques ; pas d'import pointages, d'export déclaratif ou de bulletin PDF ; 2026 seulement ; proratisation et ventilation de plusieurs contrats dans le mois bloquées. Document RH/PAIE complet reste à produire. Aucun commit, tag, push ou déploiement.
