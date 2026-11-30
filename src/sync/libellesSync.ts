import type { EtatControleur } from './controleur';
import type { StatutSync } from './moteur';

/** Libellés de l'état de synchronisation (indicateur de l'accueil, PARAMÈTRES). */
export type Statut = StatutSync | 'acces-requis';

export const LIBELLES: Record<Statut, string> = {
  'non-relie': 'Première synchronisation',
  'en-cours': 'Synchronisation en cours',
  synchronise: 'Synchronisé',
  'en-attente': 'Modifications en attente',
  'hors-connexion': 'Hors connexion',
  erreur: 'Erreur de synchronisation',
  conflit: 'Conflit à vérifier',
  'acces-requis': 'Téléphone non inscrit',
  'confirmation-requise': 'Confirmation requise',
};

export const EXPLICATIONS: Record<Statut, string> = {
  'non-relie': 'Le téléphone va récupérer les tournées de l’équipe.',
  'en-cours': 'Échange avec le serveur en cours.',
  synchronise: 'Toutes vos modifications sont enregistrées sur le serveur.',
  'en-attente': 'Des modifications sont enregistrées sur ce téléphone et seront envoyées automatiquement.',
  'hors-connexion':
    'Pas de connexion : vous pouvez continuer à travailler, tout sera envoyé automatiquement au retour du réseau.',
  erreur: 'La dernière synchronisation a échoué. Vos données sont conservées sur ce téléphone.',
  conflit: 'Une modification a été écartée ou refusée : ses valeurs sont conservées, l’administrateur peut les consulter.',
  'acces-requis':
    'Ce téléphone n’est pas (ou plus) inscrit : demandez un lien d’inscription à l’administrateur. Vos données et modifications en attente sont conservées.',
  'confirmation-requise': 'Des suppressions importantes attendent la confirmation de l’administrateur.',
};

export function statutAffiche(e: EtatControleur): Statut {
  if (e.acces !== 'inscrit') return 'acces-requis';
  return e.sync.statut;
}
