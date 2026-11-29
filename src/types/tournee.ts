/**
 * Tournée : périmètre de données totalement indépendant (destinataires,
 * rues, panneaux/colonnes, remarques, réexpéditions). Identifiant UUID
 * stable, généré sur l'appareil (création possible hors connexion, et
 * compatible avec une future table Supabase `tournees`).
 */
export interface Tournee {
  id: string;
  /** Nom libre, unique (comparaison normalisée : casse/accents ignorés). */
  nom: string;
  /** Date de création ISO 8601. */
  creeLe: string;
}

/** Nom de la tournée créée par la migration v3 (renommable). */
export const NOM_TOURNEE_INITIALE = 'Tournée principale';

export const LONGUEUR_MAX_NOM_TOURNEE = 60;
