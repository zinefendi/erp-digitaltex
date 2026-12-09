### 0.22.18 / 0.22.19 / 0.22.35-0.22.37 — audit du 09/12 corrigé (09/12/2026)
- SECURITE : les 21 routes `/api/qualite/*` exigent une session + les droits `etat.qualite` (lire/creer/modifier/valider). Avant : accessibles sans cookie. Migration 034 (module 13, fonction etat.qualite, direction), 035 (schémas créés à la main : qualite, reprise.*, pin_maj_le/par, rebuts) — une base reconstruite == la production, 0 écart vérifié.
- FLUIDITE : gzip (chargement initial 1,07 Mo -> 181 Ko, -83 %), cache immutable des fichiers `?v=` et des polices, `docs-dt.js` (446 Ko) chargé à la demande, noyau de 44 Ko sorti dans `web/erp-noyau.js`.
- PROPRETE : copies mortes de `api/` (web, studio-src, erp-desk, dev, telechargements) archivées puis retirées ; dépôt git repris sur l'état courant (commit 7ff00ce, tag `api-0.22.35`), CI du VPS réparée (studio-src monté).
- VPS : conteneur orphelin `erp-fournisseurs-20261116-db` et son volume supprimés, 11 Go libérés (cache Docker, volumes, images <= 0.21.40). `/api/sante` ne renvoie plus que l'état (ni version d'API ni PostgreSQL).
- EN-TETES : CSP report-only, Permissions-Policy, COOP.
- RESTE (propriétaire) : destination + clé publique de la sauvegarde chiffrée hors site (`scripts/SAUVEGARDE-HORS-SITE.md`), commandes ufw/fail2ban (`scripts/DURCISSEMENT-SERVEUR.md`), bascule de la CSP en mode bloquant après vérification des écrans.

### 0.22.17 — fiches en brouillon (08/12/2026)
- Lot 1/4 du chantier « Studio 3D en fenetre + fiches multiples ». Base STUDIO : table studio.fiches_brouillon, 4 routes, promotion prevue pour la validation de commande. Tests studio-brouillons 9/9, migration 003 appliquee au demarrage, /api/sante 0.22.17 ok.
- Reste : lot 2 bandeau des fiches + autosave, lot 3 promotion a la validation, lot 4 fenetre et tiroir « Creer ce modele 3D ».
- Sauvegarde avant lot : sauvegardes/code/avant-02217-20261208-200850.
