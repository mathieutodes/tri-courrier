import { useState } from 'react';
import type { TourneeProposee } from '../sync/contrats';

interface Props {
  tournees: TourneeProposee[];
  busy: boolean;
  onValider: (tourneeId: string) => void;
}

/** « Choisissez votre tournée » : une seule, jamais présélectionnée. */
export default function ChoixTournee({ tournees, busy, onValider }: Props) {
  const [id, setId] = useState('');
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
