import { useState } from 'react';
import {
  fermerSessionAdmin,
  initialiserMotDePasseLocal,
  ouvrirSessionAdmin,
  useEtatControleur,
} from '../sync/controleur';
import { BackIcon } from './icons';

function heure(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Bandeau de la page ADMIN : fin de session et déconnexion. */
export function BandeauAdmin({ onDeconnexion }: { onDeconnexion: () => void }) {
  const s = useEtatControleur();
  return (
    <div className="bandeau-admin">
      <span className="etat-base-ligne">
        Session administrateur jusqu’à {heure(s.admin.jusqua)}
        {s.mode === 'local' ? ' (protection locale)' : ''}
      </span>
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          onDeconnexion();
          void fermerSessionAdmin().then(() => {
            window.location.hash = '/';
          });
        }}
      >
        Se déconnecter
      </button>
    </div>
  );
}

/**
 * Ouverture de la session ADMIN.
 * - Mode serveur : mot de passe vérifié PAR LE SERVEUR (session de 12 h) ; les
 *   opérations administrateur sont de toute façon contrôlées côté serveur.
 * - Mode local : mot de passe local (protection d'affichage), créé à la
 *   première ouverture sans toucher aux données.
 */
function FormulaireAdmin({ className, onAnnuler }: { className: string; onAnnuler?: () => void }) {
  const s = useEtatControleur();
  const [mdp, setMdp] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const creation = s.mode === 'local' && s.motDePasseLocalAInitialiser;

  async function valider(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErreur(null);
    try {
      const r = creation ? initialiserMotDePasseLocal(mdp, confirmation) : await ouvrirSessionAdmin(mdp);
      if (!r.ok) setErreur(r.message ?? 'Accès refusé.');
      else {
        setMdp('');
        setConfirmation('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={className} onSubmit={(e) => void valider(e)}>
      <span className="form-card-title">
        {creation ? 'Créer le mot de passe administrateur' : 'Mot de passe administrateur'}
      </span>
      <p className="etat-base-ligne">
        {creation
          ? 'Première ouverture : choisissez le mot de passe administrateur de ce téléphone. Vos données ne sont pas modifiées.'
          : s.mode === 'local'
            ? 'Protection locale de la page ADMIN de ce téléphone.'
            : 'Le mot de passe est vérifié par le serveur (connexion Internet nécessaire). Session de 12 heures.'}
      </p>
      <input
        className="input"
        type="password"
        aria-label="Mot de passe administrateur"
        autoComplete={creation ? 'new-password' : 'current-password'}
        value={mdp}
        onChange={(e) => setMdp(e.target.value)}
      />
      {creation && (
        <input
          className="input"
          type="password"
          aria-label="Confirmer le mot de passe"
          autoComplete="new-password"
          value={confirmation}
          onChange={(e) => setConfirmation(e.target.value)}
        />
      )}
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy || mdp === ''}>
        {busy ? 'VÉRIFICATION…' : creation ? 'CRÉER LE MOT DE PASSE' : 'OUVRIR LA SESSION ADMIN'}
      </button>
      {onAnnuler && (
        <button type="button" className="btn btn-secondary btn-block" onClick={onAnnuler}>
          ANNULER
        </button>
      )}
    </form>
  );
}

/** Roue dentée sans session : demandée PAR-DESSUS la liste, qui reste en place. */
export function DemandeAdmin({ onAnnuler }: { onAnnuler: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onAnnuler}>
      <div className="modal" role="dialog" aria-label="Accès aux paramètres" onClick={(e) => e.stopPropagation()}>
        <FormulaireAdmin className="form" onAnnuler={onAnnuler} />
      </div>
    </div>
  );
}

/** Page entière : téléphone verrouillé ou sans tournée (aucune liste à montrer derrière). */
export default function PorteAdmin() {
  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={() => (window.location.hash = '/')}>
          <BackIcon size={20} />
          <span>Recherche</span>
        </button>
        <span className="appbar-title">ADMIN</span>
      </header>
      <div className="screen-body">
        <FormulaireAdmin className="form-card card" />
      </div>
    </div>
  );
}
