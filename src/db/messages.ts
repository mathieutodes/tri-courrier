import { useSyncExternalStore } from 'react';
import { getEtatBase, subscribeEtatBase, type EtatBase } from './connection';
import { isDataLayerError } from './errors';

/** Hook : état de la base (ouverture, sauvegarde, migration, blocage…). */
export function useEtatBase(): EtatBase {
  return useSyncExternalStore(subscribeEtatBase, getEtatBase, getEtatBase);
}

/**
 * Message compréhensible par un utilisateur non technique pour une erreur
 * d'opération. Ne conseille JAMAIS de supprimer l'application, de vider le
 * cache ou d'effacer des données.
 */
export function messageErreur(e: unknown): string {
  if (isDataLayerError(e)) {
    switch (e.code) {
      case 'ecritures-bloquees':
        return 'Modification impossible pour le moment : une incohérence a été détectée dans les données. Vos données sont conservées. Détails dans « Gérer les tournées ».';
      case 'tournee-changee':
        return 'La tournée active a changé entre-temps : rien n’a été enregistré. Vérifiez la tournée puis recommencez.';
      case 'hors-tournee':
        return 'Cet élément appartient à une autre tournée : rien n’a été modifié.';
      case 'relation-inter-tournees':
        return 'Cette rue appartient à une autre tournée : choisissez une rue de la tournée active.';
      case 'rue-introuvable':
        return 'Cette rue n’existe plus. Choisissez une autre rue.';
      case 'destinataire-introuvable':
        return 'Ce destinataire n’existe plus.';
      case 'tournee-introuvable':
        return 'Cette tournée n’existe plus.';
      case 'nom-tournee-invalide':
      case 'nom-tournee-existant':
      case 'derniere-tournee':
      case 'confirmation-invalide':
      case 'restauration-refusee':
      case 'donnees-modifiees':
        return e.message;
      default:
        return 'L’opération n’a pas pu aboutir. Vos données n’ont pas été modifiées. Réessayez dans un instant.';
    }
  }
  return 'L’opération n’a pas pu aboutir. Réessayez dans un instant.';
}
