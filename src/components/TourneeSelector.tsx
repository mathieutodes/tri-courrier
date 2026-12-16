import { useState } from 'react';
import { changerTournee, useTourneesState } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import { estTelechargee, useEtatControleur } from '../sync/controleur';
import { ChevronDownIcon } from './icons';

interface Props {
  /** Appelé AVANT le changement (ex. vider la recherche en cours). */
  onAvantChangement?: () => void;
  onErreur?: (message: string) => void;
}

/**
 * Sélecteur de tournée de l'accueil (en haut à gauche).
 *
 * Pastille affichant le nom de la tournée active ; un `<select>` NATIF
 * transparent la recouvre : toucher ouvre la roue de sélection iOS.
 * Le choix est mémorisé sur l'appareil (voir tourneeStore).
 * Téléphone de facteur : simple affichage de SA tournée. ROULEUR et ADMIN :
 * toutes les tournées ; celles pas encore téléchargées sont signalées.
 */
export default function TourneeSelector({ onAvantChangement, onErreur }: Props) {
  const { tournees, activeId } = useTourneesState();
  const sync = useEtatControleur();
  const { tourneeFixe } = sync;
  const [enCours, setEnCours] = useState(false);
  const active = tournees.find((t) => t.id === activeId);
  if (!active) return null;
  if (tourneeFixe) {
    return (
      <span className="tournee-selector is-fixe" aria-label={`Votre tournée : ${active.nom}`} role="note">
        <span className="tournee-selector-label">
          <span className="tournee-selector-name">{active.nom}</span>
        </span>
      </span>
    );
  }

  async function choisir(id: string) {
    if (id === activeId) return;
    onAvantChangement?.();
    setEnCours(true);
    try {
      await changerTournee(id);
    } catch (e) {
      onErreur?.(messageErreur(e));
    } finally {
      setEnCours(false);
    }
  }

  return (
    <label className={`tournee-selector${enCours ? ' is-busy' : ''}`}>
      <span className="tournee-selector-label" aria-hidden="true">
        <span className="tournee-selector-name">{active.nom}</span>
        <ChevronDownIcon size={14} />
      </span>
      <select
        className="tournee-selector-native"
        aria-label={`Tournée active : ${active.nom}. Changer de tournée`}
        value={active.id}
        onChange={(e) => void choisir(e.target.value)}
      >
        {tournees.map((t) => (
          <option key={t.id} value={t.id}>
            {estTelechargee(sync, t.id) ? t.nom : `${t.nom} (pas encore téléchargée)`}
          </option>
        ))}
      </select>
    </label>
  );
}
