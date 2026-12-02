import type { Panneau } from './person';

/**
 * Boîte aux lettres PHYSIQUE (contrôle par adresse). Ses occupants sont les
 * destinataires dont `boiteId` vaut son identifiant ; elle peut être vide.
 * Un destinataire sans `boiteId` forme à lui seul une boîte « implicite » :
 * aucun regroupement n'est jamais fait automatiquement.
 */
export type EtatBoite = 'a-verifier' | 'confirme' | 'modifie';

export interface Boite {
  id: string;
  tourneeId: string;
  adresse: string;
  numeroRue: number | null;
  rueId: string | null;
  panneau: Panneau | null;
  colonne: number | null;
  logement: string | null;
  etat: EtatBoite;
  /** Date (ISO) de la dernière vérification. */
  verifieLe: string | null;
  /**
   * Empreinte des occupants au moment de la vérification : si les occupants
   * ont changé depuis (sur un autre téléphone), la boîte redevient « à vérifier ».
   */
  signature: string | null;
  /** Date (ISO) du dernier contrôle COMPLET de l'adresse. */
  controleCompletLe: string | null;
  nbAjoutes: number;
  nbModifies: number;
  nbRetires: number;
}
