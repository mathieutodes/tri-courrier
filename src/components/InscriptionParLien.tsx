import { useState } from 'react';
import { inscrireAvecLienColle, useEtatControleur } from '../sync/controleur';

/**
 * Téléphone non inscrit : coller le lien d'inscription reçu de
 * l'administrateur (nécessaire sur iPhone, où l'application installée ne
 * partage pas les données de Safari).
 */
export default function InscriptionParLien() {
  const s = useEtatControleur();
  const [texte, setTexte] = useState('');
  const [busy, setBusy] = useState(false);
  if (s.mode === 'local' || s.acces === 'inscrit') return null;

  async function valider() {
    setBusy(true);
    try {
      const r = await inscrireAvecLienColle(texte);
      if (r.ok) setTexte('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field inscription-lien">
      <input
        className="input"
        aria-label="Lien d’inscription"
        placeholder="Coller ici le lien d’inscription"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={texte}
        onChange={(e) => setTexte(e.target.value)}
      />
      <button
        type="button"
        className="btn btn-primary btn-block"
        disabled={busy || texte.trim() === ''}
        onClick={() => void valider()}
      >
        INSCRIRE CE TÉLÉPHONE
      </button>
      {s.messageInscription && (
        <p className={s.messageInscription.ok ? 'hint' : 'field-error'} role="status">
          {s.messageInscription.texte}
        </p>
      )}
    </div>
  );
}
