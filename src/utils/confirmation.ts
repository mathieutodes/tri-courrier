/**
 * Confirmation transmise d'un formulaire à l'écran d'accueil (en mémoire
 * uniquement, affichée une seule fois).
 */
let enAttente: string | null = null;

export function annoncerConfirmation(message: string): void {
  enAttente = message;
}

export function lireConfirmation(): string | null {
  return enAttente;
}

export function effacerConfirmation(): void {
  enAttente = null;
}
