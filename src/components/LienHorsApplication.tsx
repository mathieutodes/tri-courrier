import { useState } from 'react';
import { useEtatControleur } from '../sync/controleur';

/**
 * Lien d'inscription ouvert dans Safari (iPhone) : il n'est pas utilisé ici.
 * Explique comment installer l'application puis y coller le lien.
 */
export default function LienHorsApplication() {
  const s = useEtatControleur();
  const [copie, setCopie] = useState(false);
  if (!s.lienHorsApplication) return null;
  const lien = s.lienHorsApplication;

  async function copier() {
    try {
      await navigator.clipboard.writeText(lien);
      setCopie(true);
    } catch {
      setCopie(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Installer Tri Courrier">
        <p className="modal-text">Installer Tri Courrier</p>
        <ol className="hint">
          <li>Touchez « COPIER LE LIEN » ci-dessous.</li>
          <li>Touchez le bouton Partager de Safari, puis « Sur l’écran d’accueil ».</li>
          <li>Ouvrez Tri Courrier depuis son icône, touchez l’indicateur en haut à droite et collez le lien.</li>
        </ol>
        <input className="input" aria-label="Lien d’inscription" readOnly value={lien} onFocus={(e) => e.target.select()} />
        <div className="sync-actions">
          <button type="button" className="btn btn-primary btn-block" onClick={() => void copier()}>
            {copie ? 'LIEN COPIÉ' : 'COPIER LE LIEN'}
          </button>
        </div>
      </div>
    </div>
  );
}
