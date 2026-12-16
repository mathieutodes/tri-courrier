import { useState } from 'react';
import {
  fermerInvitationRecue,
  inscrireAvecLienColle,
  preparerInscription,
  useEtatControleur,
  type InscriptionProposee,
} from '../sync/controleur';
import ChoixTournee from './ChoixTournee';
import { estApplicationInstallee, plateforme } from '../utils/plateforme';

/**
 * Lien d'invitation ouvert sur ce téléphone. L'ouvrir ne l'utilise JAMAIS :
 *  - application installée : bouton de validation explicite ;
 *  - navigateur : installation expliquée selon le téléphone, puis validation
 *    dans l'application (lien à coller ; sur Android, il y est aussi proposé).
 * iPhone : jamais d'inscription dans le navigateur, dont les données ne sont
 * pas partagées avec l'application installée.
 */
export default function InvitationRecue() {
  const s = useEtatControleur();
  const [copie, setCopie] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choix, setChoix] = useState<{ lien: string; tournees: InscriptionProposee } | null>(null);
  if (!s.lienRecu) return null;
  const lien = s.lienRecu;
  const systeme = plateforme();
  const installee = estApplicationInstallee();
  const guideIphone = systeme === 'ios' && !installee;
  const inscrit = s.acces === 'inscrit' && !guideIphone;
  // Liste obtenue pour CE lien seulement.
  const tournees = !inscrit && !guideIphone && choix?.lien === lien ? choix.tournees : null;
  const guide = !installee && !inscrit && !tournees;

  async function copier() {
    try {
      await navigator.clipboard.writeText(lien);
      setCopie(true);
    } catch {
      setCopie(false);
    }
  }

  async function preparer() {
    setBusy(true);
    try {
      const t = await preparerInscription(lien);
      setChoix(t && { lien, tournees: t });
    } finally {
      setBusy(false);
    }
  }

  async function inscrire(tourneeId: string | null) {
    setBusy(true);
    try {
      const r = await inscrireAvecLienColle(lien, tourneeId);
      setChoix(null);
      if (r.ok) {
        fermerInvitationRecue(true);
        window.location.hash = '/';
      }
    } finally {
      setBusy(false);
    }
  }

  const titre = guide ? 'Installer Tri Courrier' : 'Inscription de ce téléphone';
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label={titre}>
        <p className="modal-text">{titre}</p>
        {inscrit && !s.messageInscription?.ok && (
          <p className="hint">Ce téléphone est déjà inscrit. L’invitation n’a pas été utilisée.</p>
        )}
        {!inscrit && installee && !tournees && (
          <p className="hint">Touchez le bouton ci-dessous pour inscrire ce téléphone. L’invitation ne sert qu’une fois.</p>
        )}
        {guide && (
          <>
            {systeme === 'ios' && (
              <ol className="hint">
                <li>Touchez « COPIER LE LIEN » ci-dessous.</li>
                <li>Touchez le bouton Partager du navigateur, puis « Sur l’écran d’accueil ».</li>
                <li>Ouvrez Tri Courrier depuis son icône, touchez l’indicateur en haut à droite et collez le lien.</li>
              </ol>
            )}
            {systeme === 'android' && (
              <ol className="hint">
                <li>Touchez « COPIER LE LIEN » ci-dessous.</li>
                <li>Touchez le menu ⋮ du navigateur, puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».</li>
                <li>
                  Ouvrez Tri Courrier depuis son icône et touchez « INSCRIRE CE TÉLÉPHONE ». Si ce n’est pas proposé,
                  touchez l’indicateur en haut à droite et collez le lien.
                </li>
              </ol>
            )}
            {systeme === 'autre' && (
              <p className="hint">
                Ouvrez ce lien sur le téléphone à inscrire, ou installez l’application depuis le menu du navigateur
                puis collez-y le lien.
              </p>
            )}
            <input
              className="input"
              aria-label="Lien d’inscription"
              readOnly
              value={lien}
              onFocus={(e) => e.target.select()}
            />
          </>
        )}
        {tournees && (
          <ChoixTournee
            tournees={tournees.tournees}
            role={tournees.role}
            busy={busy}
            onValider={(id) => void inscrire(id)}
          />
        )}
        {s.messageInscription && !guideIphone && (
          <p className={s.messageInscription.ok ? 'hint' : 'field-error'} role="status">
            {s.messageInscription.texte}
          </p>
        )}
        <div className="sync-actions">
          {guide && (
            <button type="button" className="btn btn-primary btn-block" onClick={() => void copier()}>
              {copie ? 'LIEN COPIÉ' : 'COPIER LE LIEN'}
            </button>
          )}
          {!inscrit && !guideIphone && !tournees && (
            <button
              type="button"
              className={`btn ${installee ? 'btn-primary' : 'btn-secondary'} btn-block`}
              disabled={busy}
              onClick={() => void preparer()}
            >
              {installee ? 'INSCRIRE CE TÉLÉPHONE' : 'INSCRIRE SANS INSTALLER'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-block"
            disabled={busy}
            onClick={() => fermerInvitationRecue(installee || inscrit)}
          >
            FERMER
          </button>
        </div>
      </div>
    </div>
  );
}
