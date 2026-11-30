import { useState } from 'react';
import { validerCode } from '../sync/controleur';

interface Props {
  /** Le code a été renouvelé : message spécifique. */
  revoque: boolean;
  /** Des tournées locales restent utilisables : « Continuer sans synchronisation ». */
  onContinuer?: () => void;
}

/**
 * Écran d'ACCÈS COMMUN : uniquement le code de l'équipe. Aucun nom, aucun
 * e-mail, aucun identifiant ; la session anonyme est créée automatiquement
 * et mémorisée par le téléphone.
 */
export default function AccesCommun({ revoque, onContinuer }: Props) {
  const [code, setCode] = useState('');
  const [afficher, setAfficher] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function valider(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErreur(null);
    try {
      const r = await validerCode(code);
      if (!r.ok) setErreur(r.message ?? 'Code refusé.');
      else setCode('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen center-screen acces-commun">
      <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" className="home-logo" />
      <h1 className="home-title">TRI COURRIER</h1>
      <p className="etat-app-texte">
        {revoque
          ? 'Le code commun a été renouvelé. Saisissez le nouveau code pour accéder aux tournées partagées. Vos données et vos modifications en attente sont conservées.'
          : 'Saisissez le code commun de l’équipe pour accéder aux tournées partagées.'}
      </p>
      <form className="search-form acces-commun-form" onSubmit={(e) => void valider(e)}>
        <div className="search-field">
          <input
            className="search-input"
            type={afficher ? 'text' : 'password'}
            aria-label="Code commun"
            placeholder="Code commun"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <button type="button" className="link-btn" onClick={() => setAfficher((a) => !a)}>
          {afficher ? 'Masquer le code' : 'Afficher le code'}
        </button>
        <button type="submit" className="btn btn-primary btn-lg" disabled={busy || code.trim() === ''}>
          {busy ? 'VÉRIFICATION…' : 'VALIDER'}
        </button>
      </form>
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      {onContinuer && (
        <button type="button" className="link-btn" onClick={onContinuer}>
          Continuer sans synchronisation (tournées de ce téléphone uniquement)
        </button>
      )}
    </div>
  );
}
