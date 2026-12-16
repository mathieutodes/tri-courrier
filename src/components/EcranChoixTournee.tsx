import { useEffect, useState } from 'react';
import type { TourneeProposee } from '../sync/contrats';
import { choisirTournee, tourneesAChoisir, useEtatControleur } from '../sync/controleur';
import ChoixTournee from './ChoixTournee';
import LogoMarque from './LogoMarque';

function messageDe(e: unknown): string {
  if (e instanceof Error && /tournée n’existe plus/.test(e.message)) return e.message;
  return 'Connexion Internet nécessaire pour choisir votre tournée. Réessayez dans un instant.';
}

/**
 * Téléphone inscrit SANS tournée (déjà inscrit avant l'affectation, ou tournée
 * supprimée) : aucune donnée accessible avant ce choix. Les modifications en
 * attente restent sur le téléphone.
 */
export default function EcranChoixTournee() {
  const s = useEtatControleur();
  const [tournees, setTournees] = useState<TourneeProposee[] | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [essai, setEssai] = useState(0);

  useEffect(() => {
    let annule = false;
    tourneesAChoisir()
      .then((t) => {
        if (annule) return;
        setTournees(t);
        setErreur(null);
      })
      .catch((e: unknown) => {
        if (!annule) setErreur(messageDe(e));
      });
    return () => {
      annule = true;
    };
  }, [essai]);

  async function valider(id: string) {
    setBusy(true);
    setErreur(null);
    try {
      await choisirTournee(id);
      window.location.hash = '/';
    } catch (e) {
      setErreur(messageDe(e));
      setEssai((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen center-screen">
      <LogoMarque className="home-logo" />
      <h1 className="home-title">
        TRI <span className="home-title-accent">COURRIER</span>
      </h1>
      <p className="etat-app-texte">
        Ce téléphone n’a pas de tournée. Vos modifications en attente sont conservées
        {s.sync.enAttente > 0 ? ` (${s.sync.enAttente})` : ''}.
      </p>
      {tournees && tournees.length > 0 && <ChoixTournee tournees={tournees} busy={busy} onValider={(id) => id && void valider(id)} />}
      {tournees?.length === 0 && <p className="hint">Aucune tournée disponible. Contactez l’administrateur.</p>}
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      {(erreur || tournees?.length === 0) && (
        <button type="button" className="btn btn-secondary" onClick={() => setEssai((n) => n + 1)}>
          RÉESSAYER
        </button>
      )}
      <button type="button" className="link-btn" onClick={() => (window.location.hash = '/admin')}>
        Administration
      </button>
    </div>
  );
}
