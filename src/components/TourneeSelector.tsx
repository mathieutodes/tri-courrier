import { useState } from 'react';
import { changerTournee, useTourneesState } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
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
 */
export default function TourneeSelector({ onAvantChangement, onErreur }: Props) {
  const { tournees, activeId } = useTourneesState();
  const [enCours, setEnCours] = useState(false);
  const active = tournees.find((t) => t.id === activeId);
  if (!active) return null;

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
            {t.nom}
          </option>
        ))}
      </select>
    </label>
  );
}
