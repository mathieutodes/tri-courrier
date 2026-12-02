import { useEffect, useState } from 'react';
import type { AlerteServeur, AppareilServeur } from '../sync/contrats';
import {
  alertesActivite,
  creerLienInscription,
  listerAppareils,
  revoquerAppareil,
  revoquerTousLesAutres,
  useEtatControleur,
} from '../sync/controleur';
import { BackIcon } from './icons';
import InvitationCreee, { type Invitation } from './InvitationCreee';

interface Props {
  onBack: () => void;
}

function dateHeure(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} à ${p(d.getHours())}h${p(d.getMinutes())}`;
}

function messageDe(e: unknown): string {
  if (e instanceof Error && e.message === 'admin-requis') return 'Session administrateur expirée : reconnectez-vous.';
  if (e instanceof Error && /reseau|injoignable/i.test(e.message)) return 'Connexion Internet nécessaire.';
  return 'Action impossible pour le moment. Réessayez.';
}

/**
 * ADMIN · Téléphones : lien d'inscription individuel (usage unique, 15 min),
 * liste des téléphones inscrits, retrait d'un téléphone ou de tous, et
 * alertes d'activité anormale (jamais bloquantes pour les facteurs).
 */
export default function TelephonesAdmin({ onBack }: Props) {
  const sync = useEtatControleur();
  const [libelle, setLibelle] = useState('');
  const [lien, setLien] = useState<Invitation | null>(null);
  const [fenetre, setFenetre] = useState(false);
  const [appareils, setAppareils] = useState<AppareilServeur[] | null>(null);
  const [alertes, setAlertes] = useState<AlerteServeur[]>([]);
  const [aRetirer, setARetirer] = useState<AppareilServeur | 'tous' | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Incrémentée pour relire la liste après une action.
  const [version, setVersion] = useState(0);
  const charger = () => setVersion((v) => v + 1);

  useEffect(() => {
    if (sync.mode === 'local') return;
    let annule = false;
    Promise.all([listerAppareils(), alertesActivite()])
      .then(([a, al]) => {
        if (annule) return;
        setAppareils(a);
        setAlertes(al);
      })
      .catch((e: unknown) => {
        if (!annule) setErreur(messageDe(e));
      });
    return () => {
      annule = true;
    };
  }, [sync.mode, version]);

  if (sync.mode === 'local') {
    return (
      <div className="screen">
        <header className="appbar">
          <button type="button" className="appbar-back" onClick={onBack}>
            <BackIcon size={20} />
            <span>Retour</span>
          </button>
          <span className="appbar-title">Téléphones</span>
        </header>
        <div className="screen-body">
          <p className="hint">
            Aucun serveur n’est configuré : les données restent sur ce téléphone. L’inscription des
            téléphones sera disponible une fois la synchronisation configurée.
          </p>
        </div>
      </div>
    );
  }

  async function creer(nom: string) {
    setBusy(true);
    setErreur(null);
    setMessage(null);
    try {
      // État des inscriptions AVANT l'invitation : sert à détecter la nouvelle.
      const avant = Object.fromEntries((await listerAppareils()).map((a) => [a.user_id, a.autorise_le]));
      setLien({ ...(await creerLienInscription(nom)), nom, avant });
      setFenetre(true);
      setLibelle('');
      charger();
    } catch (e) {
      setErreur(messageDe(e));
    } finally {
      setBusy(false);
    }
  }

  async function copier() {
    if (!lien) return;
    try {
      await navigator.clipboard.writeText(lien.lien);
      setMessage('Lien copié.');
    } catch {
      setMessage('Copie impossible : sélectionnez le lien et copiez-le manuellement.');
    }
  }

  async function partager() {
    if (!lien) return;
    try {
      await navigator.share({ title: 'Inscription Tri Courrier', url: lien.lien });
    } catch {
      // partage annulé
    }
  }

  async function retirer() {
    if (!aRetirer) return;
    setBusy(true);
    setErreur(null);
    try {
      if (aRetirer === 'tous') await revoquerTousLesAutres();
      else await revoquerAppareil(aRetirer.user_id);
      setARetirer(null);
      setMessage('Accès retiré. Les données déjà présentes sur ce téléphone y sont verrouillées.');
      charger();
    } catch (e) {
      setErreur(messageDe(e));
    } finally {
      setBusy(false);
    }
  }

  const partageDisponible = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Téléphones</span>
      </header>
      <div className="screen-body">
        {message && <div className="toast">{message}</div>}
        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}

        {alertes.length > 0 && (
          <div className="form-card card" role="alert">
            <span className="form-card-title">Alertes d’activité</span>
            {alertes.map((a) => (
              <p key={a.user_id} className="etat-base-ligne is-alerte">
                {a.libelle ?? 'Téléphone sans nom'} : {a.nombre} modifications en moins de deux heures.
                Vérifiez qu’il s’agit d’un travail normal (sinon, retirez son accès).
              </p>
            ))}
          </div>
        )}

        <div className="form-card card">
          <span className="form-card-title">Inscrire un téléphone</span>
          <p className="etat-base-ligne">
            Créez un lien individuel, valable 15 minutes et utilisable une seule fois, puis ouvrez-le
            sur le téléphone du facteur. Aucun identifiant ni mot de passe à saisir.
          </p>
          <input
            className="input"
            aria-label="Nom du téléphone"
            placeholder="Repère (ex. Téléphone 3)"
            maxLength={60}
            value={libelle}
            onChange={(e) => setLibelle(e.target.value)}
          />
          <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void creer(libelle.trim())}>
            CRÉER UN LIEN D’INSCRIPTION
          </button>
          {lien && (
            <div className="field">
              <input
                className="input"
                aria-label="Lien d’inscription"
                readOnly
                value={lien.lien}
                onFocus={(e) => e.target.select()}
              />
              <span className="hint">Valable jusqu’à {dateHeure(lien.expire_le)}, une seule fois.</span>
              <div className="db-tools">
                <button type="button" className="btn btn-secondary" onClick={() => void copier()}>
                  COPIER
                </button>
                {partageDisponible && (
                  <button type="button" className="btn btn-secondary" onClick={() => void partager()}>
                    PARTAGER
                  </button>
                )}
                <button type="button" className="btn btn-secondary" onClick={() => setFenetre(true)}>
                  QR CODE
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="form-card card">
          <span className="form-card-title">Téléphones inscrits</span>
          {appareils === null ? (
            <p className="hint">Chargement…</p>
          ) : (
            <ul className="card-list">
              {appareils.map((a) => (
                <li key={a.user_id} className="card-row">
                  <div className="card-main">
                    <span className="card-title">
                      {a.libelle ?? 'Téléphone sans nom'}
                      {a.actuel ? ' (ce téléphone)' : ''}
                    </span>
                    <span className="card-sub">
                      {a.revoque ? 'Accès retiré' : `Dernier accès : ${dateHeure(a.dernier_acces)}`}
                      {a.admin ? ' · session ADMIN' : ''}
                    </span>
                  </div>
                  {!a.revoque && !a.actuel && (
                    <div className="row-actions">
                      <button type="button" className="link-btn danger" onClick={() => setARetirer(a)}>
                        Retirer l’accès
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn btn-danger btn-block" onClick={() => setARetirer('tous')}>
            RETIRER L’ACCÈS À TOUS LES AUTRES TÉLÉPHONES
          </button>
        </div>
      </div>

      {lien && fenetre && (
        <InvitationCreee
          key={lien.lien}
          invitation={lien}
          busy={busy}
          erreur={erreur}
          message={message}
          onCopier={() => void copier()}
          onPartager={partageDisponible ? () => void partager() : undefined}
          onRegenerer={() => void creer(lien.nom)}
          onInscrit={charger}
          onFermer={(inscrit) => {
            setFenetre(false);
            if (inscrit) setLien(null);
            setMessage(null);
          }}
        />
      )}

      {aRetirer && (
        <div className="modal-backdrop" onClick={() => !busy && setARetirer(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              {aRetirer === 'tous'
                ? 'Retirer l’accès à tous les autres téléphones ?'
                : `Retirer l’accès de « ${aRetirer.libelle ?? 'Téléphone sans nom'} » ?`}
            </p>
            <p className="hint">
              Les données synchronisées y seront verrouillées (rien n’est supprimé). Une nouvelle
              inscription par lien sera nécessaire.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setARetirer(null)}>
                ANNULER
              </button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void retirer()}>
                RETIRER L’ACCÈS
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
