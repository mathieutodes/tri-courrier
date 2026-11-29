/**
 * Déclencheurs AUTOMATIQUES de la synchronisation. Safari iOS suspend une
 * application en arrière-plan : on ne dépend donc JAMAIS d'une tâche de fond,
 * on synchronise dès que l'application est visible et utilisée :
 *  - au démarrage ;
 *  - au retour au premier plan (`visibilitychange`, `pageshow`, `focus`) ;
 *  - au retour de la connexion (`online`) ;
 *  - peu après une modification locale (rafales regroupées) ;
 *  - à intervalle régulier tant que l'application reste ouverte et visible.
 */

export interface Synchronisable {
  synchroniser(): Promise<void>;
  signalerModificationLocale(): void;
}

export interface OptionsPlanificateur {
  /** Abonnement aux écritures locales (stores de l'application). */
  abonnerModifications: (ecouteur: () => void) => () => void;
  fenetre?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  document?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  intervalleMs?: number;
  delaiApresModificationMs?: number;
}

export function demarrerPlanificateur(moteur: Synchronisable, options: OptionsPlanificateur): () => void {
  const fenetre = options.fenetre ?? window;
  const doc = options.document ?? document;
  const intervalleMs = options.intervalleMs ?? 60_000;
  const delai = options.delaiApresModificationMs ?? 1_500;
  let minuterieModif: ReturnType<typeof setTimeout> | null = null;

  const lancer = () => {
    void moteur.synchroniser();
  };
  const siVisible = () => {
    if (doc.visibilityState === 'visible') lancer();
  };
  const apresModification = () => {
    moteur.signalerModificationLocale();
    if (minuterieModif) clearTimeout(minuterieModif);
    minuterieModif = setTimeout(() => {
      minuterieModif = null;
      lancer();
    }, delai);
  };

  doc.addEventListener('visibilitychange', siVisible);
  fenetre.addEventListener('pageshow', lancer);
  fenetre.addEventListener('focus', lancer);
  fenetre.addEventListener('online', lancer);
  const desabonner = options.abonnerModifications(apresModification);
  const intervalle = setInterval(siVisible, intervalleMs);
  lancer(); // démarrage

  return () => {
    doc.removeEventListener('visibilitychange', siVisible);
    fenetre.removeEventListener('pageshow', lancer);
    fenetre.removeEventListener('focus', lancer);
    fenetre.removeEventListener('online', lancer);
    desabonner();
    clearInterval(intervalle);
    if (minuterieModif) clearTimeout(minuterieModif);
  };
}
