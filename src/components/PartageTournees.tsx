import { useState } from 'react';
import { messageErreur } from '../db/messages';
import { renommerTournee, useTourneesState } from '../db/tourneeStore';
import {
  apercuPartage,
  demanderCode,
  partagerTournees,
  useEtatControleur,
  type ApercuPartage,
} from '../sync/controleur';
import { BackIcon } from './icons';

interface Props {
  onBack: () => void;
}

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? 's' : ''}`;
}

/**
 * PARTAGE EXPLICITE des tournées locales (jamais automatique) : choix,
 * aperçu (comptes, références de rue invalides, conflits de nom), puis
 * copie de sécurité locale vérifiée AVANT l'envoi.
 */
export default function PartageTournees({ onBack }: Props) {
  const sync = useEtatControleur();
  const { tournees } = useTourneesState();
  const [choix, setChoix] = useState<Set<string>>(new Set());
  const [apercu, setApercu] = useState<ApercuPartage[] | null>(null);
  const [renommage, setRenommage] = useState<Record<string, string>>({});
  const [confirmation, setConfirmation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const locales = tournees.filter((t) => sync.tourneesNonPartagees.includes(t.id));

  async function calculerApercu(ids = [...choix]) {
    setErreur(null);
    setApercu(ids.length > 0 ? await apercuPartage(ids) : null);
  }

  function basculer(id: string) {
    const s = new Set(choix);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setChoix(s);
    setApercu(null);
  }

  async function renommer(id: string) {
    setErreur(null);
    try {
      await renommerTournee(id, renommage[id] ?? '');
      await calculerApercu();
    } catch (e) {
      setErreur(messageErreur(e));
    }
  }

  async function partager() {
    setBusy(true);
    setErreur(null);
    try {
      const noms = apercu?.map((a) => `« ${a.tournee.nom} »`).join(', ') ?? '';
      await partagerTournees([...choix]);
      setConfirmation(false);
      setChoix(new Set());
      setApercu(null);
      setMessage(`Partage lancé : ${noms}. Une copie de sécurité a été enregistrée sur ce téléphone.`);
    } catch (e) {
      setConfirmation(false);
      setErreur(e instanceof Error ? e.message : messageErreur(e));
    } finally {
      setBusy(false);
    }
  }

  const bloque = !apercu || apercu.length === 0 || apercu.some((a) => a.conflitNom);

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Partager des tournées</span>
      </header>
      <div className="screen-body">
        <p className="etat-base-ligne">
          Les tournées de ce téléphone ne sont jamais envoyées automatiquement. Choisissez celles à
          partager avec l’équipe : elles deviendront consultables et modifiables par tous. Les
          autres tournées ne sont pas modifiées.
        </p>
        {message && <div className="toast">{message}</div>}
        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}

        {sync.acces !== 'autorise' ? (
          <div className="form-card card">
            <p className="etat-base-ligne">Saisissez d’abord le code commun.</p>
            <button type="button" className="btn btn-primary btn-block" onClick={demanderCode}>
              SAISIR LE CODE COMMUN
            </button>
          </div>
        ) : !sync.relie ? (
          <p className="hint">Première synchronisation en cours…</p>
        ) : locales.length === 0 ? (
          <p className="hint">Toutes les tournées de ce téléphone sont déjà partagées.</p>
        ) : (
          <>
            <div className="form-card card">
              <span className="form-card-title">Tournées locales</span>
              {locales.map((t) => (
                <label key={t.id} className="checkbox-row checkbox-row-neutral">
                  <input type="checkbox" checked={choix.has(t.id)} onChange={() => basculer(t.id)} />
                  <span>{t.nom}</span>
                </label>
              ))}
              <button
                type="button"
                className="btn btn-secondary btn-block"
                disabled={choix.size === 0}
                onClick={() => void calculerApercu()}
              >
                VOIR L’APERÇU
              </button>
            </div>

            {apercu && (
              <div className="form-card card">
                <span className="form-card-title">Aperçu</span>
                {apercu.map((a) => (
                  <div key={a.tournee.id} className="etat-base-liste">
                    <p className="etat-base-ligne">
                      <strong>{a.tournee.nom}</strong> : {pluriel(a.destinataires, 'destinataire')},{' '}
                      {pluriel(a.rues, 'rue')}
                    </p>
                    {a.referencesInvalides > 0 && (
                      <p className="etat-base-ligne">
                        {pluriel(a.referencesInvalides, 'fiche')} avec une rue introuvable : la référence
                        de rue sera retirée (l’adresse est conservée).
                      </p>
                    )}
                    {a.conflitNom && (
                      <div className="field">
                        <span className="field-error">
                          Une tournée partagée porte déjà ce nom : renommez cette tournée avant de la
                          partager.
                        </span>
                        <input
                          className="input"
                          aria-label={`Nouveau nom pour ${a.tournee.nom}`}
                          value={renommage[a.tournee.id] ?? a.tournee.nom}
                          onChange={(e) => setRenommage({ ...renommage, [a.tournee.id]: e.target.value })}
                        />
                        <button type="button" className="link-btn" onClick={() => void renommer(a.tournee.id)}>
                          Renommer
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={bloque || busy}
                  onClick={() => setConfirmation(true)}
                >
                  PARTAGER {pluriel(apercu.length, 'TOURNÉE').toUpperCase()}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {confirmation && apercu && (
        <div className="modal-backdrop" onClick={() => !busy && setConfirmation(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">Partager avec l’équipe ?</p>
            <p className="hint">
              {apercu.map((a) => `« ${a.tournee.nom} »`).join(', ')} : une copie de sécurité vérifiée
              de ce téléphone est d’abord enregistrée, puis ces tournées sont envoyées au serveur.
              Rien n’est remplacé.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmation(false)}>
                ANNULER
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void partager()}>
                PARTAGER
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
