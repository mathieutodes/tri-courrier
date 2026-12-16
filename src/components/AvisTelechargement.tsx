import { estTelechargee, useEtatControleur } from '../sync/controleur';

interface Props {
  tourneeId: string | null | undefined;
  nom?: string;
  className?: string;
}

/**
 * Tournée PAS ENCORE TÉLÉCHARGÉE (rouleur, première synchronisation…) :
 * jamais présentée comme une tournée vide. Rien n'est affiché sinon.
 */
export default function AvisTelechargement({ tourneeId, nom, className = 'empty-note' }: Props) {
  const s = useEtatControleur();
  if (estTelechargee(s, tourneeId)) return null;
  const hors = s.sync.statut === 'hors-connexion';
  const designation = nom ? `La tournée « ${nom} »` : 'Cette tournée';
  return (
    <p className={`${className} avis-telechargement`} role="status">
      {hors
        ? `${designation} n’est pas encore téléchargée sur ce téléphone : connectez-vous à Internet pour la recevoir.`
        : `${designation} est en cours de téléchargement : la liste n’est pas encore complète.`}
    </p>
  );
}
