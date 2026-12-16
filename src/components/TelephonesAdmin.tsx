import { useEffect, useState } from 'react';
import {
  ErreurServeur,
  type AlerteServeur,
  type AppareilServeur,
  type CodeErreurServeur,
  type RoleTelephone,
} from '../sync/contrats';
import { useTourneesState } from '../db/tourneeStore';
import {
  affecterTournee,
  alertesActivite,
  creerLienInscription,
  definirRoleTelephone,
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

function statut(a: AppareilServeur): string {
  if (a.admin) return 'Session ADMIN';
  if (a.inactif) return 'Accès expiré (inactif)';
  if (a.role === 'rouleur') return 'Actif';
  return a.tournee_nom ? 'Actif' : 'En attente de tournée';
}

const LIBELLE_ROLE: Record<RoleTelephone, string> = { facteur: 'FACTEUR', rouleur: 'ROULEUR' };

const MESSAGES: Partial<Record<CodeErreurServeur, string>> = {
  reseau: 'Serveur injoignable : vérifiez la connexion Internet, puis réessayez.',
  'admin-requis': 'Session administrateur expirée : reconnectez-vous à la page ADMIN.',
  'acces-refuse': 'Ce téléphone n’a plus accès au serveur : rouvrez une session ADMIN.',
  'session-requise': 'Session de ce téléphone expirée : rouvrez une session ADMIN.',
  'appareil-actuel': 'Vous utilisez ce téléphone : son accès ne peut pas être retiré d’ici.',
  'appareil-introuvable': 'Ce téléphone n’existe plus dans la liste du serveur.',
  'tournee-introuvable': 'Cette tournée n’existe plus sur le serveur : choisissez-en une autre.',
};

/** Message d'un refus non typé (ex. fonction absente : serveur pas encore mis à jour). */
function messageRole(e: unknown): string {
  if (e instanceof ErreurServeur && /admin_definir_role|admin_creer_invitation_role|schema cache|not find/i.test(e.message)) {
    return 'Le serveur ne connaît pas encore le rôle ROULEUR (migration 0016 à appliquer).';
  }
  return messageDe(e);
}

function messageDe(e: unknown): string {
  if (e instanceof ErreurServeur) return MESSAGES[e.code] ?? `Le serveur a refusé l’action : ${e.message}`;
  return 'Réponse du serveur illisible. Vérifiez la liste des téléphones avant de réessayer.';
}

/**
 * ADMIN · Téléphones : lien d'inscription individuel (usage unique, 15 min),
 * liste des téléphones inscrits, retrait d'un téléphone ou de tous, et
 * alertes d'activité anormale (jamais bloquantes pour les facteurs).
 */
export default function TelephonesAdmin({ onBack }: Props) {
  const sync = useEtatControleur();
  const [libelle, setLibelle] = useState('');
  const [roleInvitation, setRoleInvitation] = useState<RoleTelephone>('facteur');
  const [aChangerRole, setAChangerRole] = useState<{ appareil: AppareilServeur; role: RoleTelephone; tourneeId: string } | null>(
    null,
  );
  const [lien, setLien] = useState<Invitation | null>(null);
  const [fenetre, setFenetre] = useState(false);
  const [appareils, setAppareils] = useState<AppareilServeur[] | null>(null);
  const [alertes, setAlertes] = useState<AlerteServeur[]>([]);
  const [aRetirer, setARetirer] = useState<AppareilServeur | 'tous' | null>(null);
  const { tournees } = useTourneesState();
  const [aAffecter, setAAffecter] = useState<{ appareil: AppareilServeur; tourneeId: string } | null>(null);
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
        // Téléphones révoqués : conservés sur le serveur (protection), jamais affichés.
        setAppareils(a.filter((x) => !x.revoque));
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

  async function creer(nom: string, role: RoleTelephone) {
    setBusy(true);
    setErreur(null);
    setMessage(null);
    try {
      setLien({ ...(await creerLienInscription(nom, role)), nom, role });
      setFenetre(true);
      setLibelle('');
      charger();
    } catch (e) {
      setErreur(messageRole(e));
    } finally {
      setBusy(false);
    }
  }

  async function changerRole() {
    if (!aChangerRole) return;
    const { appareil, role, tourneeId } = aChangerRole;
    setBusy(true);
    setErreur(null);
    try {
      await definirRoleTelephone(appareil.user_id, role, role === 'facteur' ? tourneeId : null);
      setAChangerRole(null);
      setMessage(
        `« ${appareil.libelle ?? 'Téléphone sans nom'} » est maintenant ${LIBELLE_ROLE[role]}. ` +
          'Le téléphone l’appliquera à sa prochaine synchronisation.',
      );
      charger();
    } catch (e) {
      setErreur(messageRole(e));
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

  async function affecter() {
    if (!aAffecter) return;
    setBusy(true);
    setErreur(null);
    try {
      await affecterTournee(aAffecter.appareil.user_id, aAffecter.tourneeId);
      setAAffecter(null);
      setMessage('Tournée changée. Le téléphone l’appliquera à sa prochaine synchronisation.');
      charger();
    } catch (e) {
      setErreur(messageDe(e));
    } finally {
      setBusy(false);
    }
  }

  async function retirer() {
    if (!aRetirer) return;
    setBusy(true);
    setErreur(null);
    setMessage(null);
    try {
      if (aRetirer === 'tous') await revoquerTousLesAutres();
      else await revoquerAppareil(aRetirer.user_id);
      setARetirer(null);
      // Liste à jour immédiatement, puis relue sur le serveur.
      setAppareils((l) =>
        l && l.filter((a) => a.actuel || (aRetirer !== 'tous' && a.user_id !== aRetirer.user_id)),
      );
      setMessage(
        aRetirer === 'tous'
          ? 'Accès retiré à tous les autres téléphones. Leurs données seront verrouillées à leur prochaine connexion.'
          : `Accès retiré : « ${aRetirer.libelle ?? 'Téléphone sans nom'} ». Ses données seront verrouillées à sa prochaine connexion.`,
      );
      charger();
    } catch (e) {
      setErreur(messageDe(e));
      charger();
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
          <div className="mode-toggle role-choix" role="radiogroup" aria-label="Type d’accès">
            {(['facteur', 'rouleur'] as RoleTelephone[]).map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={roleInvitation === r}
                className={`mode-toggle-btn${roleInvitation === r ? ' active' : ''}`}
                onClick={() => setRoleInvitation(r)}
              >
                {LIBELLE_ROLE[r]}
              </button>
            ))}
          </div>
          <span className="hint">
            {roleInvitation === 'rouleur'
              ? 'Rouleur : toutes les tournées, mêmes fonctions qu’un facteur, aucun droit ADMIN.'
              : 'Facteur : une seule tournée, choisie lors de l’inscription.'}
          </span>
          <input
            className="input"
            aria-label="Nom du téléphone"
            placeholder="Repère (ex. Téléphone 3)"
            maxLength={60}
            value={libelle}
            onChange={(e) => setLibelle(e.target.value)}
          />
          <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void creer(libelle.trim(), roleInvitation)}>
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
          <span className="form-card-title">Téléphones inscrits{appareils ? ` (${appareils.length})` : ''}</span>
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
                    <span className="card-sub">Rôle : {LIBELLE_ROLE[a.role ?? 'facteur']}</span>
                    <span className="card-sub">
                      {a.role === 'rouleur'
                        ? 'Tournées : toutes'
                        : `Tournée : ${a.tournee_nom ?? (a.tournee_supprimee ? 'supprimée, à choisir' : 'non choisie')}`}
                    </span>
                    <span className="card-sub">Statut : {statut(a)}</span>
                    <span className="card-sub">Dernière activité : {dateHeure(a.dernier_acces)}</span>
                  </div>
                  <div className="row-actions">
                    {a.role !== 'rouleur' && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => setAAffecter({ appareil: a, tourneeId: a.tournee_nom ? (a.tournee_id ?? '') : '' })}
                      >
                        CHANGER DE TOURNÉE
                      </button>
                    )}
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        setErreur(null);
                        setAChangerRole({
                          appareil: a,
                          role: a.role === 'rouleur' ? 'facteur' : 'rouleur',
                          tourneeId: a.tournee_nom ? (a.tournee_id ?? '') : '',
                        });
                      }}
                    >
                      {a.role === 'rouleur' ? 'PASSER EN FACTEUR' : 'PASSER EN ROULEUR'}
                    </button>
                    {!a.actuel && (
                      <button type="button" className="link-btn danger" onClick={() => {
                          setErreur(null);
                          setARetirer(a);
                        }}>
                        Retirer l’accès
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn btn-danger btn-block" onClick={() => {
              setErreur(null);
              setARetirer('tous');
            }}>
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
          onRegenerer={() => void creer(lien.nom, lien.role ?? 'facteur')}
          onInscrit={charger}
          onFermer={(inscrit) => {
            setFenetre(false);
            if (inscrit) setLien(null);
            setMessage(null);
          }}
        />
      )}

      {aAffecter && (
        <div className="modal-backdrop" onClick={() => !busy && setAAffecter(null)}>
          <div className="modal" role="dialog" aria-label="Changer de tournée" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">Tournée de « {aAffecter.appareil.libelle ?? 'Téléphone sans nom'} »</p>
            <select
              className="input"
              aria-label="Nouvelle tournée"
              value={aAffecter.tourneeId}
              onChange={(e) => setAAffecter({ ...aAffecter, tourneeId: e.target.value })}
            >
              <option value="" disabled>
                Sélectionner…
              </option>
              {tournees
                .filter((t) => !sync.donneesNonEnvoyees.includes(t.id))
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nom}
                  </option>
                ))}
            </select>
            <p className="hint">
              L’accès à l’ancienne tournée cesse immédiatement sur le serveur ; ses données quittent le téléphone à sa
              prochaine connexion. Ses modifications non envoyées arrivent dans ADMIN → Anomalies.
            </p>
            {erreur && (
              <p className="field-error" role="alert">
                {erreur}
              </p>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAAffecter(null)}>
                ANNULER
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || aAffecter.tourneeId === '' || aAffecter.tourneeId === aAffecter.appareil.tournee_id}
                onClick={() => void affecter()}
              >
                CHANGER DE TOURNÉE
              </button>
            </div>
          </div>
        </div>
      )}

      {aChangerRole && (
        <div className="modal-backdrop" onClick={() => !busy && setAChangerRole(null)}>
          <div className="modal" role="dialog" aria-label="Changer de rôle" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              Passer « {aChangerRole.appareil.libelle ?? 'Téléphone sans nom'} » en {LIBELLE_ROLE[aChangerRole.role]} ?
            </p>
            {aChangerRole.role === 'rouleur' ? (
              <p className="hint">
                Il aura accès à toutes les tournées, avec les mêmes fonctions qu’un facteur et aucun droit ADMIN. Nom et
                inscription conservés : aucune réinstallation.
              </p>
            ) : (
              <>
                <select
                  className="input"
                  aria-label="Tournée du facteur"
                  value={aChangerRole.tourneeId}
                  onChange={(e) => setAChangerRole({ ...aChangerRole, tourneeId: e.target.value })}
                >
                  <option value="" disabled>
                    Choisir sa tournée…
                  </option>
                  {tournees
                    .filter((t) => !sync.donneesNonEnvoyees.includes(t.id))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.nom}
                      </option>
                    ))}
                </select>
                <p className="hint">
                  L’accès aux autres tournées cesse immédiatement sur le serveur ; leurs données quittent le téléphone à
                  sa prochaine connexion. Ses modifications non envoyées pour ces tournées arrivent dans ADMIN →
                  Anomalies. Nom et inscription conservés.
                </p>
              </>
            )}
            {erreur && (
              <p className="field-error" role="alert">
                {erreur}
              </p>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAChangerRole(null)}>
                ANNULER
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || (aChangerRole.role === 'facteur' && aChangerRole.tourneeId === '')}
                onClick={() => void changerRole()}
              >
                CONFIRMER
              </button>
            </div>
          </div>
        </div>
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
            {aRetirer !== 'tous' && aRetirer.admin && (
              <p className="hint">Attention : une session ADMIN est ouverte sur ce téléphone.</p>
            )}
            {erreur && (
              <p className="field-error" role="alert">
                {erreur}
              </p>
            )}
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
