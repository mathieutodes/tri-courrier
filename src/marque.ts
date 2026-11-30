/**
 * Marque affichée dans l'application (accueil, écrans d'état).
 *
 * Par défaut : pictogramme NEUTRE et original (enveloppe noire sur tuile
 * jaune), utilisable sans aucune autorisation.
 *
 * Pour les essais privés avec le logo officiel (si son utilisation est
 * autorisée) : déposer la ressource officielle, SANS la retoucher, dans
 * `public/marque/` (par ex. `logo-officiel.png`) et remplacer le chemin
 * ci-dessous. Le logo est affiché en `object-fit: contain` : proportions
 * d'origine conservées, jamais déformé. Les icônes de la PWA se régénèrent
 * avec `scripts/generer-icones.sh` (voir docs/IDENTITE-VISUELLE.md).
 */
export const LOGO_ACCUEIL = 'marque/logo-neutre.svg';
