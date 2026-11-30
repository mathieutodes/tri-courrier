export interface Person {
  id: string;
  /**
   * Tournée de rattachement (v3). Toujours renseignée sur un objet lu depuis
   * IndexedDB. Facultative dans le type pour les objets construits par
   * l'application : à l'écriture, c'est TOUJOURS le paramètre `tourneeId`
   * explicite des fonctions de `src/db/database.ts` qui fait foi (et il doit
   * correspondre s'il est présent ici).
   */
  tourneeId?: string;
  nom: string;
  prenom: string | null;
  /**
   * Adresse complète exploitable pour l'affichage / l'export / la compatibilité
   * avec les anciennes données. Pour les entrées récentes elle est construite
   * automatiquement à partir de `numeroRue` + le nom de la rue (`rueId`).
   */
  adresse: string;
  /** Numéro de rue (entier strictement positif). `null` pour les anciennes entrées. */
  numeroRue: number | null;
  /** Référence vers une rue enregistrée. `null` pour les anciennes entrées / imports libres. */
  rueId: string | null;
  /**
   * Colonne (1 à 16). Facultative depuis l'ajout de `logement` : une fiche
   * localisée par PANNEAU + LOGEMENT n'a pas de colonne.
   * Voir `src/utils/validation.ts` pour la règle de localisation minimale.
   */
  colonne: number | null;
  panneau: number | null;
  /**
   * Numéro de logement (ex. "314", "A12"). Texte libre plutôt qu'un nombre
   * pour supporter des repères alphanumériques. Facultatif ; `null` pour
   * toutes les fiches localisées par colonne (le cas très largement majoritaire).
   */
  logement: string | null;
  /**
   * Destinataire ayant un ordre de réexpédition actif. `false` pour toutes
   * les fiches créées avant l'ajout de ce champ (voir `fromStored` dans
   * `src/db/database.ts` : lu défensivement avec `?? false`, jamais absent
   * côté application). N'intervient jamais dans la recherche/preshot —
   * uniquement affiché comme avertissement sur l'écran résultat, après
   * sélection du destinataire.
   */
  reexpedition: boolean;
  /**
   * Réexpédition programmée (V2) : dates civiles ISO `AAAA-MM-JJ`, bornes
   * INCLUSES. Facultatives et rétrocompatibles : absentes (`undefined`) sur
   * les objets antérieurs, `null` quand aucune période n'est renseignée — la
   * réexpédition est alors permanente (comportement historique). Conservées
   * après expiration, jamais effacées automatiquement. Statut calculé
   * UNIQUEMENT par `src/utils/reexpedition.ts`.
   */
  reexpeditionDebut?: string | null;
  reexpeditionFin?: string | null;
  /**
   * Note libre facultative sur le destinataire (ex. "Boîte au nom de MARTIN",
   * "BAL derrière la porte"). `null` pour toutes les fiches créées avant
   * l'ajout de ce champ (voir `fromStored` dans `src/db/database.ts` : lu
   * défensivement avec `?? null`) et pour toute remarque vidée par
   * l'utilisateur. N'intervient jamais dans la recherche/preshot — affichée
   * uniquement sur l'écran résultat, sous le panneau/colonne/logement.
   */
  remarque: string | null;
  /**
   * Boîte aux lettres partagée (contrôle par adresse). Absent ou `null` :
   * le destinataire forme sa propre boîte. Jamais attribué automatiquement.
   */
  boiteId?: string | null;
}

/** Données d'un formulaire avant validation / création de l'id. */
export interface PersonInput {
  nom: string;
  prenom: string | null;
  adresse: string;
  numeroRue: number | null;
  rueId: string | null;
  colonne: number | null;
  panneau: number | null;
  logement: string | null;
  reexpedition: boolean;
  reexpeditionDebut?: string | null;
  reexpeditionFin?: string | null;
  remarque: string | null;
  boiteId?: string | null;
}

export const MIN_COLONNE = 1;
export const MAX_COLONNE = 16;
