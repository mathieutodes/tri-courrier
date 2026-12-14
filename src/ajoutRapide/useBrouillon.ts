import { useCallback, useEffect, useRef, useState } from 'react';
import { brouillonSignificatif, brouillonVide, type Brouillon } from './modele';
import { enregistrerBrouillon, lireBrouillon, supprimerBrouillon } from './stockageBrouillon';

export type EtatBrouillon =
  | { statut: 'chargement' }
  | { statut: 'reprise'; trouve: Brouillon }
  | { statut: 'pret'; brouillon: Brouillon }
  | { statut: 'erreur'; message: string };

const DELAI_SAUVEGARDE = 250;

/**
 * Brouillon de l'ajout rapide pour UNE tournée : chargé à l'ouverture
 * (reprise proposée), sauvegardé automatiquement après chaque modification
 * (champs en cours de saisie compris) et immédiatement quand l'application
 * passe en arrière-plan. Supprimé seulement après enregistrement complet ou
 * abandon explicite.
 */
export function useBrouillon(tourneeId: string) {
  const [etat, setEtat] = useState<EtatBrouillon>({ statut: 'chargement' });
  const aSauver = useRef<Brouillon | null>(null);
  const minuterie = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [erreurSauvegarde, setErreurSauvegarde] = useState(false);

  const vider = useCallback(async () => {
    if (minuterie.current) clearTimeout(minuterie.current);
    minuterie.current = null;
    const b = aSauver.current;
    aSauver.current = null;
    if (!b) return;
    try {
      await enregistrerBrouillon(b);
      setErreurSauvegarde(false);
    } catch {
      setErreurSauvegarde(true);
    }
  }, []);

  useEffect(() => {
    let actif = true;
    lireBrouillon(tourneeId)
      .then((b) => {
        if (!actif) return;
        if (b && brouillonSignificatif(b)) setEtat({ statut: 'reprise', trouve: b });
        else setEtat({ statut: 'pret', brouillon: b ?? brouillonVide(tourneeId) });
      })
      .catch(() => {
        // Brouillons illisibles (navigation privée…) : la saisie reste possible.
        if (actif) setEtat({ statut: 'pret', brouillon: brouillonVide(tourneeId) });
      });
    return () => {
      actif = false;
    };
  }, [tourneeId]);

  useEffect(() => {
    const auPremierPlanPerdu = () => {
      if (document.visibilityState === 'hidden') void vider();
    };
    const fermeture = () => void vider();
    document.addEventListener('visibilitychange', auPremierPlanPerdu);
    window.addEventListener('pagehide', fermeture);
    return () => {
      document.removeEventListener('visibilitychange', auPremierPlanPerdu);
      window.removeEventListener('pagehide', fermeture);
      void vider();
    };
  }, [vider]);

  const planifier = useCallback(
    (b: Brouillon) => {
      aSauver.current = b;
      if (minuterie.current) clearTimeout(minuterie.current);
      minuterie.current = setTimeout(() => void vider(), DELAI_SAUVEGARDE);
    },
    [vider],
  );

  /** Modification du brouillon (sauvegardée automatiquement). */
  const maj = useCallback(
    (f: (b: Brouillon) => Brouillon) => {
      setEtat((e) => {
        if (e.statut !== 'pret') return e;
        const suivant = f(e.brouillon);
        if (suivant !== e.brouillon) planifier(suivant);
        return { statut: 'pret', brouillon: suivant };
      });
    },
    [planifier],
  );

  const reprendre = useCallback(() => {
    setEtat((e) => (e.statut === 'reprise' ? { statut: 'pret', brouillon: e.trouve } : e));
  }, []);

  /** Abandon explicite (après confirmation) : nouveau brouillon vide. */
  const recommencer = useCallback(async () => {
    if (minuterie.current) clearTimeout(minuterie.current);
    aSauver.current = null;
    await supprimerBrouillon(tourneeId).catch(() => {});
    setEtat({ statut: 'pret', brouillon: brouillonVide(tourneeId) });
  }, [tourneeId]);

  /** Après enregistrement complet dans la base : brouillon supprimé. */
  const terminer = useCallback(async () => {
    if (minuterie.current) clearTimeout(minuterie.current);
    aSauver.current = null;
    await supprimerBrouillon(tourneeId);
  }, [tourneeId]);

  return { etat, maj, reprendre, recommencer, terminer, erreurSauvegarde };
}
