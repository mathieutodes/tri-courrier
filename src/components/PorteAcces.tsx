import type { ReactNode } from 'react';
import { useTourneesState } from '../db/tourneeStore';
import { reporterAcces, useEtatControleur } from '../sync/controleur';
import AccesCommun from './AccesCommun';

/**
 * Porte d'accès commun. N'intervient JAMAIS en mode local (aucune
 * configuration) : l'application s'affiche exactement comme avant.
 * Code non validé ou révoqué :
 *  - s'il reste des tournées locales visibles, l'utilisateur peut continuer
 *    avec elles (les tournées partagées restent verrouillées) ;
 *  - sinon (tout est partagé), l'écran du code est le seul accès.
 */
export default function PorteAcces({ children }: { children: ReactNode }) {
  const sync = useEtatControleur();
  const tournees = useTourneesState();
  if (sync.mode === 'local' || !sync.pret || sync.acces === 'autorise') return <>{children}</>;
  const toutVerrouille = tournees.statut === 'verrouille';
  if (!toutVerrouille && sync.reporte) return <>{children}</>;
  return (
    <AccesCommun
      revoque={sync.acces === 'revoque'}
      onContinuer={toutVerrouille ? undefined : reporterAcces}
    />
  );
}
