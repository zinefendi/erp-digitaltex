# Sauvegarde chiffrée hors site — ce qui est prêt, ce qu'il vous faut

## Où on en est (09/12/2026)

La sauvegarde quotidienne (`scripts/sauvegarde.sh`, 2 h 30) sauvegarde la base, les fichiers
et le code, **sur le même disque que l'ERP**, et **sans chiffrement**. Elle protège d'une fausse
manœuvre, pas d'une panne du serveur, d'un vol ou d'un rançongiciel.

Le script `scripts/sauvegarde-hors-site.sh` est écrit et testé : il chiffre la dernière sauvegarde
de la base **et** des fichiers, puis l'envoie à l'extérieur. Il ne peut pas fonctionner sans deux
informations qui n'appartiennent qu'à vous : **une clé publique** (dont la clé privée reste chez
vous, jamais sur le serveur) et **une destination**.

Il est déjà installé sur le VPS. Tant que ces deux valeurs manquent, il se contente d'écrire
« NON CONFIGURÉ » dans `/opt/erp/journaux/sauvegarde-hors-site.log` et ne fait rien d'autre.

## 1. Créer la clé chez vous (une fois)

Sur **votre PC** (pas sur le serveur), avec Gpg4win ou GnuPG :

```
gpg --batch --quick-generate-key "Sauvegarde ERP DIGITAL-TEX <votre@email>" rsa4096 encr 0
gpg --armor --export "votre@email" > cle-sauvegarde-erp.asc
```

Gardez la clé privée + son mot de passe en lieu sûr (elle seule permet de relire les sauvegardes).
**Ne copiez jamais la clé privée sur le serveur.**

## 2. Déposer la clé publique sur le serveur

Depuis votre PC, dans le terminal Hostinger (utilisateur `digitaltex`) :

```
# collez le contenu de cle-sauvegarde-erp.asc dans ce fichier
nano /home/digitaltex/cle-sauvegarde-erp.asc
chmod 600 /home/digitaltex/cle-sauvegarde-erp.asc
```

## 3. Choisir la destination

Deux possibilités, au choix :

**a) Un autre serveur par SSH** (le plus simple si vous en avez un) : la clé publique SSH de
`digitaltex@srv2078054` doit être autorisée sur la machine de destination.
Destination à noter : `sauvegardes@autre-serveur:/srv/erp`.

**b) Un stockage en ligne** (Backblaze B2, Scaleway, S3, Drive…) : il faut `rclone` sur le serveur
et un « remote » configuré une fois :

```
sudo apt install -y rclone
rclone config          # créer un remote, ex. « erp-sauvegardes »
```

Destination à noter : `erp-sauvegardes:erp` (ou `erp-sauvegardes:/dossier`).

## 4. Renseigner le serveur (2 lignes)

```
cat > /opt/erp/.env.sauvegarde <<'FIN'
CLE_PUBLIQUE=/home/digitaltex/cle-sauvegarde-erp.asc
DESTINATION=sauvegardes@autre-serveur:/srv/erp
FIN
chmod 600 /opt/erp/.env.sauvegarde
```

## 5. Tester, puis activer

```
/opt/erp/scripts/sauvegarde-hors-site.sh        # doit finir par « TERMINÉ »
tail -5 /opt/erp/journaux/sauvegarde-hors-site.log
```

Puis décommenter la ligne dans `crontab -e` (elle est déjà écrite, en commentaire) :

```
15 3 * * * /opt/erp/scripts/sauvegarde-hors-site.sh >> /opt/erp/journaux/sauvegarde-hors-site.log 2>&1
```

## 6. Restaurer un jour (à garder)

```
gpg --decrypt erp_2026-12-09_0230.dump.gpg > erp.dump
docker exec -i erp-db pg_restore -U erp -d erp --clean --no-owner < erp.dump
```

## Ce que le script fait exactement

1. prend la dernière sauvegarde de la base (`sauvegardes/db/erp_*.dump`) et des fichiers
   (`sauvegardes/fichiers/fichiers_*.tar.gz`) ;
2. signale si elle a plus de 36 h (sans bloquer) ;
3. chiffre chaque fichier avec **la clé publique seule** (`gpg --recipient-file`), vérifie que le
   résultat est bien un message OpenPGP ;
4. envoie par `scp` (SSH) ou `rclone` selon la destination ;
5. journalise chaque étape dans `journaux/sauvegarde-hors-site.log`, et s'arrête avec un message
   clair dès qu'une étape échoue.

Le serveur ne peut donc que **chiffrer** : même compromis, il ne peut pas relire les sauvegardes.
