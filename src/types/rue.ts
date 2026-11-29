export interface Rue {
  id: string;
  nom: string;
  /** Tournée de rattachement (v3) — même règle que `Person.tourneeId`. */
  tourneeId?: string;
}
