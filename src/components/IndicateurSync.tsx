import { useState } from 'react';
import { synchroniserMaintenant, useEtatControleur, type EtatControleur } from '../sync/controleur';
import type { StatutSync } from '../sync/moteur';
import { SyncIcon } from './icons';

type Statut = StatutSync | 'acces-requis';

const LIBELLES: Record<Statut, string> = {
  'non-relie': 'Première synchronisation',
  'en-cours': 'Synchronisation en cours',
  synchronise: 'Synchronisé',
  'en-attente': 'Modifications en attente',
  'hors-connexion': 'Hors connexion',
  erreur: 'Erreur de synchronisation',
  conflit: 'Conflit à vérifier',
  'acces-requis': 'Téléphone non inscrit',
  'confirmation-requise': 'Confirmation requise',
};

const EXPLICATIONS: Record<Statut, string> = {
  'non-relie': 'Le téléphone va récupérer les tournées de l’équipe.',
  'en-cours': 'Échange avec le serveur en cours.',
  synchronise: 'Toutes vos modifications sont enregistrées sur le serveur.',
  'en-attente': 'Des modifications sont enregistrées sur ce téléphone et seront envoyées automatiquement.',
  'hors-connexion':
    'Pas de connexion : vous pouvez continuer à travailler, tout sera envoyé automatiquement au retour du réseau.',
  erreur: 'La dernière synchronisation a échoué. Vos données sont conservées sur ce téléphone.',
  conflit: 'Une modification a été écartée ou refusée : ses valeurs sont conservées, l’administrateur peut les consulter.',
  'acces-requis':
    'Ce téléphone n’est pas (ou plus) inscrit : demandez un lien d’inscription à l’administrateur. Vos données et modifications en attente sont conservées.',
  'confirmation-requise': 'Des suppressions importantes attendent la confirmation de l’administrateur.',
};

function statutAffiche(e: EtatControleur): Statut {
  if (e.acces !== 'inscrit') return 'acces-requis';
  return e.sync.statut;
}

function tonalite(s: Statut): string {
  if (s === 'synchronise' || s === 'en-cours' || s === 'non-relie') return 'ok';
  if (s === 'hors-connexion') return 'neutre';
  if (s === 'en-attente') return 'attente';
  return 'alerte';
}

function dateHeure(iso: string | null): string {
  if (!iso) return 'jamais';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} à ${p(d.getHours())}h${p(d.getMinutes())}`;
}

/**
 * Indicateur DISCRET de synchronisation (accueil, à côté du bouton ADMIN).
 * Absent en mode local. Un appui ouvre le détail : état, dernière
 * synchronisation, modifications en attente et synchronisation manuelle.
 * Aucune saisie pour les facteurs ; les anomalies se traitent dans ADMIN.
 */
export default function IndicateurSync() {
  const e = useEtatControleur();
  const [ouvert, setOuvert] = useState(false);
  const [busy, setBusy] = useState(false);
  if (e.mode === 'local' || !e.pret) return null;

  const statut = statutAffiche(e);
  const anomalies = e.sync.conflitsNonLus + Object.keys(e.sync.confirmations).length;

  async function synchroniser() {
    setBusy(true);
    try {
      await synchroniserMaintenant();
    } finally {
      setBusy(false);
    }
  }

  function aller(hash: string) {
    setOuvert(false);
    window.location.hash = hash;
  }

  return (
    <>
      <button
        type="button"
        className={`icon-btn indicateur-sync is-${tonalite(statut)}${statut === 'en-cours' ? ' is-anime' : ''}`}
        aria-label={`Synchronisation : ${LIBELLES[statut]}`}
        onClick={() => setOuvert(true)}
      >
        <SyncIcon size={18} />
        <span className="indicateur-sync-point" aria-hidden="true" />
      </button>

      {ouvert && (
        <div className="modal-backdrop" onClick={() => setOuvert(false)}>
          <div className="modal" role="dialog" aria-label="Synchronisation" onClick={(x) => x.stopPropagation()}>
            <p className="modal-text">{LIBELLES[statut]}</p>
            <p className="hint">{EXPLICATIONS[statut]}</p>
            <p className="etat-base-ligne">Dernière synchronisation : {dateHeure(e.sync.derniereSynchro)}</p>
            {e.sync.enAttente > 0 && (
              <p className="etat-base-ligne">
                {e.sync.enAttente} modification{e.sync.enAttente > 1 ? 's' : ''} en attente d’envoi.
              </p>
            )}
            {statut === 'erreur' && e.sync.erreur && <p className="hint">Détail : {e.sync.erreur}</p>}
            <div className="sync-actions">
              {e.acces === 'inscrit' && (
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={busy || statut === 'en-cours'}
                  onClick={() => void synchroniser()}
                >
                  SYNCHRONISER MAINTENANT
                </button>
              )}
              {anomalies > 0 && (
                <button type="button" className="btn btn-secondary btn-block" onClick={() => aller('/admin/anomalies')}>
                  ANOMALIES (ADMIN) ({anomalies})
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-block" onClick={() => setOuvert(false)}>
                FERMER
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
