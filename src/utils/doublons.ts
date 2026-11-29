import { normalizeText } from './normalizeText';

/**
 * Clé de détection des doublons à l'import : même NOM + PRÉNOM + ADRESSE
 * (comparaison normalisée : casse, accents, espaces). Utilisée à l'aperçu ET
 * revérifiée dans la transaction d'import (données changées entre-temps).
 */
export function cleDoublon(nom: string, prenom: string | null | undefined, adresse: string): string {
  return [normalizeText(nom), normalizeText(prenom), normalizeText(adresse)].join('|');
}
