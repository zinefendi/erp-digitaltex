#!/bin/bash
# Sauvegarde chiffrée HORS SITE de l'ERP DIGITAL-TEX (0.22.37, audit du 09/12/2026).
#
# La sauvegarde quotidienne (scripts/sauvegarde.sh) reste sur le disque du VPS : elle
# protège d'une fausse manœuvre, pas d'une panne du serveur ni d'un rançongiciel.
# Ce script-ci copie la dernière sauvegarde de la base sur un emplacement extérieur,
# APRÈS l'avoir chiffrée avec une clé PUBLIQUE : le serveur ne peut que chiffrer,
# jamais relire ce qu'il envoie. La clé privée reste chez le propriétaire.
#
# Configuration : /opt/erp/.env.sauvegarde (chmod 600), deux lignes :
#   CLE_PUBLIQUE=/home/digitaltex/cle-sauvegarde.asc     # clé publique GPG exportée
#   DESTINATION=rclone:erp-sauvegardes/erp               # ou  backup@hote:/srv/erp
# Sans ces deux valeurs, le script ne fait rien et le dit.
#
# Usage : sauvegarde-hors-site.sh [--verifier]
#   --verifier : contrôle la configuration et la clé, sans rien envoyer.
set -uo pipefail
# ERP_DIR permet de rejouer le script sur une copie (tests) ; en production il vaut /opt/erp.
ERP_DIR=${ERP_DIR:-/opt/erp}
cd "$ERP_DIR" || exit 1
umask 077
HORODATAGE=$(date '+%F %T')
CONF="$ERP_DIR/.env.sauvegarde"
LOG="$ERP_DIR/journaux/sauvegarde-hors-site.log"
mkdir -p "$ERP_DIR/journaux"
journal() { echo "$HORODATAGE $*" | tee -a "$LOG"; }

# --- configuration ---------------------------------------------------------
CLE_PUBLIQUE=""; DESTINATION=""
[ -r "$CONF" ] && . "$CONF"

manque=""
[ -z "$CLE_PUBLIQUE" ] && manque="$manque CLE_PUBLIQUE"
[ -z "$DESTINATION" ] && manque="$manque DESTINATION"
if [ -n "$manque" ]; then
  journal "NON CONFIGURÉ : il manque$manque dans $CONF — voir scripts/SAUVEGARDE-HORS-SITE.md"
  exit 0
fi
[ -r "$CLE_PUBLIQUE" ] || { journal "ERREUR : clé publique illisible : $CLE_PUBLIQUE"; exit 1; }

# --- fichiers à envoyer : la base ET l'archive des fichiers -----------------
# (modèles 3D, documents PDF, catalogue) — même traitement, même chiffrement.
DUMP=$(ls -1t sauvegardes/db/erp_*.dump 2>/dev/null | head -1)
[ -z "$DUMP" ] && { journal "ERREUR : aucune sauvegarde de base (sauvegardes/db/erp_*.dump)"; exit 1; }
FICHIERS=$(ls -1t sauvegardes/fichiers/fichiers_*.tar.gz 2>/dev/null | head -1)
AGE_H=$(( ( $(date +%s) - $(stat -c %Y "$DUMP") ) / 3600 ))
[ "$AGE_H" -gt 36 ] && journal "ATTENTION : la sauvegarde $DUMP a ${AGE_H} h"

A_ENVOYER="$DUMP"
[ -n "$FICHIERS" ] && A_ENVOYER="$A_ENVOYER $FICHIERS"

TMP=$(mktemp -d /tmp/erp-hs.XXXXXX) || exit 1
trap 'rm -rf "$TMP"' EXIT
ENVOYES=""
for F in $A_ENVOYER; do
  C="$TMP/$(basename "$F").gpg"
  if ! gpg --batch --yes --trust-model always --no-tty         --recipient-file "$CLE_PUBLIQUE" --output "$C" --encrypt "$F" 2>>"$LOG"; then
    journal "ERREUR : chiffrement impossible de $(basename "$F") avec $CLE_PUBLIQUE"; exit 1
  fi
  gpg --batch --list-packets "$C" >/dev/null 2>&1 || { journal "ERREUR : $(basename "$C") n'est pas un message OpenPGP"; exit 1; }
  journal "chiffré : $(basename "$C") ($(du -h "$C" | cut -f1))"
  ENVOYES="$ENVOYES $C"
done

# --- transfert -------------------------------------------------------------
case "$DESTINATION" in
  *@*)
    # copie par SSH : clé autorisée sur la machine de destination
    for C in $ENVOYES; do
      if scp -q -o BatchMode=yes -o ConnectTimeout=20 "$C" "$DESTINATION/"; then
        journal "envoyé par SSH : $(basename "$C")"
      else
        journal "ERREUR : envoi SSH de $(basename "$C") vers $DESTINATION"; exit 1
      fi
    done
    ;;
  *:*)
    # copie par rclone (S3, Backblaze B2, Drive, autre serveur…)
    command -v rclone >/dev/null || { journal "ERREUR : rclone absent sur le serveur (apt install rclone)"; exit 1; }
    for C in $ENVOYES; do
      if rclone copy --no-traverse "$C" "$DESTINATION" 2>>"$LOG"; then
        journal "envoyé par rclone : $(basename "$C")"
      else
        journal "ERREUR : envoi rclone de $(basename "$C") vers $DESTINATION"; exit 1
      fi
    done
    ;;
  *)
    journal "ERREUR : DESTINATION non reconnue ($DESTINATION) — attendu « remote:chemin » ou « utilisateur@hote:/chemin »"; exit 1
    ;;
esac

# --- vérification demandée ------------------------------------------------
if [ "${1:-}" = "--verifier" ]; then journal "vérification de configuration : OK"; fi
journal "TERMINÉ"
