#!/bin/sh
# Recompile l'interface d'Uniform Studio 3D (réglages vérifiés : sortie identique octet pour octet à la v3.3.0 installée)
set -e
cd "$(dirname "$0")"
[ -d node_modules ] || npm ci --no-audit --no-fund
for p in "main.js patron-studio.js" "admin.js parametres.js" "gestion.js gestion.js"; do
  set -- $p
  npx esbuild "src/$1" --bundle --minify --target=es2020 --loader:.css=text --outfile="../desk/app/$2" --log-level=warning
done
echo COMPILATION-OK
