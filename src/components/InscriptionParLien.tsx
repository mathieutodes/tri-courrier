import { useState } from 'react';
import { inscrireAvecLienColle, preparerInscription, useEtatControleur, type InscriptionProposee } from '../sync/controleur';
import ChoixTournee from './ChoixTournee';

/**
 * Téléphone non inscrit : coller le lien d'inscription reçu de
 * l'administrateur (nécessaire sur iPhone, où l'application installée ne
 * partage pas les données de Safari).
 */
export default function InscriptionParLien() {
  const s = useEtatControleur();
  const [texte, setTexte] = useState('');
  const [busy, setBusy] = useState(false);
  const [tournees, setTournees] = useState<InscriptionProposee | null>(null);
  if (s.mode === 'local' || s.acces === 'inscrit') return null;

  async function preparer() {
    setBusy(true);
    try {
      setTournees(await preparerInscription(texte));
    } finally {
      setBusy(false);
    }
  }

  async function valider(tourneeId: string | null) {
    setBusy(true);
    try {
      const r = await inscrireAvecLienColle(texte, tourneeId);
      setTournees(null);
      if (r.ok) {
        setTexte('');
        window.location.hash = '/';
      }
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
        onChange={(e) => {
          setTexte(e.target.value);
          setTournees(null);
        }}
      />
      {tournees ? (
        <ChoixTournee tournees={tournees.tournees} role={tournees.role} busy={busy} onValider={(id) => void valider(id)} />
      ) : (
      <button
        type="button"
        className="btn btn-primary btn-block"
        disabled={busy || texte.trim() === ''}
        onClick={() => void preparer()}
      >
        INSCRIRE CE TÉLÉPHONE
      </button>
      )}
      {s.messageInscription && (
        <p className={s.messageInscription.ok ? 'hint' : 'field-error'} role="status">
          {s.messageInscription.texte}
        </p>
      )}
    </div>
  );
}
