/**
 * Erreurs de la couche de données. Le `code` est stable (testable, et
 * exploitable plus tard par l'interface pour un message adapté).
 */
export type DataErrorCode =
  | 'tournee-invalide'
  | 'tournee-introuvable'
  | 'hors-tournee'
  | 'relation-inter-tournees'
  | 'rue-introuvable'
  | 'destinataire-introuvable'
  | 'nom-tournee-invalide'
  | 'nom-tournee-existant'
  | 'derniere-tournee'
  | 'confirmation-invalide'
  | 'aucune-tournee'
  | 'ecritures-bloquees'
  | 'sauvegarde-echec'
  | 'migration-echec'
  | 'base-indisponible'
  | 'tournee-changee'
  | 'restauration-refusee'
  | 'donnees-modifiees';

export class DataLayerError extends Error {
  readonly code: DataErrorCode;

  constructor(code: DataErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DataLayerError';
    this.code = code;
  }
}

export function isDataLayerError(e: unknown, code?: DataErrorCode): e is DataLayerError {
  return e instanceof DataLayerError && (code === undefined || e.code === code);
}
