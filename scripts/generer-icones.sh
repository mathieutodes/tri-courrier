#!/bin/sh
# Génère les icônes PWA à partir d'une ressource graphique FOURNIE (par ex. le
# logo officiel, si son utilisation est autorisée). Le fichier n'est jamais
# retouché : il est seulement redimensionné en CONSERVANT ses proportions, puis
# centré sur un fond jaune #FFD500 (outil `sips`, inclus dans macOS).
#
# Usage : sh scripts/generer-icones.sh chemin/vers/logo-officiel.png
set -eu
SOURCE="$1"
DEST="public"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

icone() { # nom taille part(%)
  interieur=$(( $2 * $3 / 100 ))
  sips -s format png -Z "$interieur" "$SOURCE" --out "$TMP/r.png" >/dev/null
  sips --padToHeightWidth "$2" "$2" --padColor FFD500 "$TMP/r.png" --out "$DEST/$1" >/dev/null 2>&1
  echo "écrit $DEST/$1 ($2 px)"
}

icone apple-touch-icon.png 180 80
icone icon-192.png 192 80
icone icon-512.png 512 80
icone icon-512-maskable.png 512 64   # zone sûre des icônes maskable
echo "Pensez à mettre à jour LOGO_ACCUEIL dans src/marque.ts et favicon.svg si besoin."
