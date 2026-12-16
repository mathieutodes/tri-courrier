import { useState } from 'react';
import type { RoleTelephone, TourneeProposee } from '../sync/contrats';

interface Props {
  tournees: TourneeProposee[];
  busy: boolean;
  /** Rôle de l'invitation, décidé par l'ADMIN (défaut : facteur). */
  role?: RoleTelephone;
  /** `null` : rouleur, aucune tournée à choisir. */
  onValider: (tourneeId: string | null) => void;
}

/**
 * FACTEUR : « Choisissez votre tournée » (une seule, jamais présélectionnée).
 * ROULEUR : aucune tournée à choisir, simple validation.
 */
export default function ChoixTournee({ tournees, busy, role = 'facteur', onValider }: Props) {
  const [id, setId] = useState('');
  if (role === 'rouleur') {
    return (
      <div className="field">
        <span className="form-card-title">Accès ROULEUR</span>
        <span className="field-hint">
          Ce téléphone aura accès à toutes les tournées, avec les mêmes fonctions qu’un facteur. La tournée se choisit
          ensuite en haut à gauche de l’accueil.
        </span>
        <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => onValider(null)}>
          VALIDER L’INSCRIPTION
        </button>
      </div>
    );
  }
  return (
    <div className="field">
      <span className="form-card-title">Choisissez votre tournée</span>
      <select className="input" aria-label="Votre tournée" value={id} disabled={busy} onChange={(e) => setId(e.target.value)}>
        <option value="" disabled>
          Sélectionner…
        </option>
        {tournees.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nom}
          </option>
        ))}
      </select>
      <span className="field-hint">Ensuite, seul l’administrateur pourra la changer.</span>
      <button type="button" className="btn btn-primary btn-block" disabled={busy || id === ''} onClick={() => onValider(id)}>
        VALIDER MA TOURNÉE
      </button>
    </div>
  );
}
