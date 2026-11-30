import { useEffect, useState } from 'react';
import { countTournee } from '../db/database';
import { listerSauvegardes } from '../db/backupStore';
import { messageErreur, useEtatBase } from '../db/messages';
import {
  creerTournee,
  renommerTournee,
  supprimerTournee,
  useTourneesState,
} from '../db/tourneeStore';
import type { CompteurEnregistrements } from '../db/schema';
import { LONGUEUR_MAX_NOM_TOURNEE, type Tournee } from '../types/tournee';
import { exporterTourneeJSON } from '../services/exports';
import {
  creerCopieAvantSuppression,
  empreintesAttendues,
  useSauvegardeSession,
  verifierPrerequisSuppression,
  type PrerequisSuppression,
} from '../services/sauvegardeSession';
import { BackIcon, RouteIcon } from './icons';
import { supprimerTourneeDefinitivement } from '../sync/controleur';

interface Props {
  onBack: () => void;
}

/**
 * Suppression activée : copie de sécurité complète CONSERVÉE sur l'appareil
 * (stockage séparé, relue et vérifiée) + export de la tournée avec
 * confirmation qu'il a été enregistré, puis deux confirmations (comptes,
 * puis nom exact). Empreintes revérifiées dans la transaction de
 * suppression. Jamais pour la dernière tournée.
 */
export const SUPPRESSION_TOURNEE_DISPONIBLE = true;

interface Suppression {
  tournee: Tournee;
  /** 0 : choix ; 1-2 : « Sauvegarder et supprimer » ; 'definitif' : sans sauvegarde. */
  etape: 0 | 1 | 2 | 'definitif';
  /** Suppression définitive : case « action irréversible » cochée. */
  irreversibleConfirme?: boolean;
  compte: CompteurEnregistrements | null;
  prerequis: PrerequisSuppression | null;
  saisie: string;
  erreur: string | null;
  /** L'utilisateur confirme avoir bien enregistré le fichier exporté. */
  exportConserve: boolean;
}

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? 's' : ''}`;
}

function dateHeure(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} à ${p(d.getHours())}h${p(d.getMinutes())}`;
}

/**
 * Gérer les tournées : liste (nom, nombre de destinataires et de rues,
 * tournée active), création, renommage, état de la base et de la migration.
 * La suppression est présente mais DÉSACTIVÉE (voir constante ci-dessus) ;
 * la dernière tournée ne peut de toute façon jamais être supprimée.
 */
export default function TourneeManager({ onBack }: Props) {
  const { tournees, activeId } = useTourneesState();
  const base = useEtatBase();
  const [compteurs, setCompteurs] = useState<Record<string, CompteurEnregistrements>>({});
  const [nbSauvegardes, setNbSauvegardes] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [erreurCreation, setErreurCreation] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingNom, setEditingNom] = useState('');
  const [erreurRenommage, setErreurRenommage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [suppression, setSuppression] = useState<Suppression | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const versionSession = useSauvegardeSession();
  const suppressionTourneeId = suppression?.tournee.id ?? null;

  // Prérequis recalculés à l'ouverture et après chaque sauvegarde / export.
  useEffect(() => {
    if (!suppression) return;
    let annule = false;
    void Promise.all([verifierPrerequisSuppression(suppression.tournee), countTournee(suppression.tournee.id)])
      .then(([prerequis, compte]) => {
        if (!annule) setSuppression((s) => (s ? { ...s, prerequis, compte } : s));
      })
      .catch((e: unknown) => {
        if (!annule) setSuppression((s) => (s ? { ...s, erreur: messageErreur(e) } : s));
      });
    return () => {
      annule = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suppressionTourneeId, versionSession]);

  async function action(travail: () => Promise<unknown>) {
    setBusy(true);
    setSuppression((s) => (s ? { ...s, erreur: null } : s));
    try {
      await travail();
    } catch (e) {
      setSuppression((s) => (s ? { ...s, erreur: e instanceof Error ? e.message : messageErreur(e) } : s));
    } finally {
      setBusy(false);
    }
  }

  async function supprimerDefinitivement() {
    if (!suppression) return;
    const { tournee, saisie } = suppression;
    setBusy(true);
    try {
      // Vérification complète (copie relue) ; les empreintes sont ensuite
      // revérifiées DANS la transaction de suppression elle-même.
      const prerequis = await verifierPrerequisSuppression(tournee);
      const attendu = empreintesAttendues(tournee.id);
      if (!prerequis.copieOk || !prerequis.exportOk || !attendu) {
        setSuppression((s) =>
          s
            ? {
                ...s,
                etape: 1,
                prerequis,
                erreur: 'Les données ont changé depuis la copie de sécurité : refaites la copie et l’export.',
              }
            : s,
        );
        return;
      }
      const r = await supprimerTournee(tournee.id, saisie, attendu);
      setSuppression(null);
      setMessage(
        `Tournée « ${tournee.nom} » supprimée (${pluriel(r.destinataires, 'destinataire')}, ${pluriel(r.rues, 'rue')}).`,
      );
    } catch (e) {
      setSuppression((s) => (s ? { ...s, erreur: messageErreur(e) } : s));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let annule = false;
    void Promise.all(
      tournees.map(async (t) => [t.id, await countTournee(t.id)] as const),
    )
      .then((paires) => {
        if (!annule) setCompteurs(Object.fromEntries(paires));
      })
      .catch(() => {});
    return () => {
      annule = true;
    };
  }, [tournees]);

  useEffect(() => {
    void listerSauvegardes()
      .then((s) => setNbSauvegardes(s.length))
      .catch(() => setNbSauvegardes(null));
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await creerTournee(draft);
      setDraft('');
      setErreurCreation(null);
    } catch (err) {
      setErreurCreation(messageErreur(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveRename() {
    if (!editingId) return;
    setBusy(true);
    try {
      await renommerTournee(editingId, editingNom);
      setEditingId(null);
      setErreurRenommage(null);
    } catch (err) {
      setErreurRenommage(messageErreur(err));
    } finally {
      setBusy(false);
    }
  }

  const derniere = tournees.length <= 1;
  const journal = base.journal;

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Gérer les tournées</span>
      </header>

      <div className="screen-body">
        <form className="rue-add form-card card" onSubmit={(e) => void handleCreate(e)}>
          <input
            className="input"
            type="text"
            aria-label="Nom de la nouvelle tournée"
            placeholder="Nouvelle tournée (ex. Tournée 21)"
            value={draft}
            maxLength={LONGUEUR_MAX_NOM_TOURNEE}
            autoCapitalize="sentences"
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            CRÉER UNE TOURNÉE
          </button>
          {erreurCreation && <span className="field-error">{erreurCreation}</span>}
        </form>

        {message && <div className="toast">{message}</div>}

        <p className="section-label">{pluriel(tournees.length, 'tournée')}</p>

        <ul className="card-list">
          {tournees.map((t) => {
            const c = compteurs[t.id];
            const estActive = t.id === activeId;
            return (
              <li key={t.id} className="card-row" aria-current={estActive ? 'true' : undefined}>
                {editingId === t.id ? (
                  <>
                    <input
                      className="input"
                      type="text"
                      aria-label={`Nouveau nom pour ${t.nom}`}
                      value={editingNom}
                      maxLength={LONGUEUR_MAX_NOM_TOURNEE}
                      onChange={(e) => setEditingNom(e.target.value)}
                    />
                    {erreurRenommage && <span className="field-error">{erreurRenommage}</span>}
                    <div className="row-actions">
                      <button type="button" className="link-btn" onClick={() => setEditingId(null)}>
                        Annuler
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        disabled={busy}
                        onClick={() => void saveRename()}
                      >
                        Enregistrer
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="card-row-top">
                      <span className="avatar avatar-blue avatar-sm card-avatar" aria-hidden="true">
                        <RouteIcon size={16} />
                      </span>
                      <div className="card-main">
                        <span className="card-title">{t.nom}</span>
                        <span className="card-sub">
                          {c
                            ? `${pluriel(c.destinataires, 'destinataire')} · ${pluriel(c.rues, 'rue')}`
                            : 'Comptage…'}
                        </span>
                      </div>
                    </div>
                    {estActive && (
                      <span className="card-meta">
                        <span className="tournee-active-badge">TOURNÉE ACTIVE</span>
                      </span>
                    )}
                    <div className="row-actions">
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          setEditingId(t.id);
                          setEditingNom(t.nom);
                          setErreurRenommage(null);
                        }}
                      >
                        Renommer
                      </button>
                      <button
                        type="button"
                        className="link-btn danger"
                        disabled={!SUPPRESSION_TOURNEE_DISPONIBLE || derniere}
                        title={derniere ? 'La dernière tournée ne peut pas être supprimée.' : undefined}
                        onClick={() =>
                          setSuppression({
                            tournee: t,
                            etape: 0,
                            compte: null,
                            prerequis: null,
                            saisie: '',
                            erreur: null,
                            exportConserve: false,
                          })
                        }
                      >
                        Supprimer
                      </button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <p className="hint">
          {derniere
            ? 'La dernière tournée ne peut jamais être supprimée. '
            : ''}
          Supprimer une tournée exige une sauvegarde complète vérifiée et l’export de la tournée.
        </p>

        <div className="form-card card etat-base-card">
          <span className="form-card-title">État des données</span>
          <p className={`etat-base-ligne${base.phase === 'ecritures-bloquees' ? ' is-alerte' : ''}`}>
            {base.phase === 'ecritures-bloquees'
              ? 'Lecture seule : une incohérence a été détectée, les modifications sont suspendues. Vos données sont conservées.'
              : 'Données disponibles et vérifiées.'}
          </p>
          {journal && (
            <p className="etat-base-ligne">
              {journal.installationVierge
                ? `Installation neuve préparée le ${dateHeure(journal.date)}.`
                : `Mise à jour vers les tournées effectuée le ${dateHeure(journal.date)} : ${pluriel(journal.avant.destinataires, 'destinataire')} et ${pluriel(journal.avant.rues, 'rue')} avant, ${pluriel(journal.apres.destinataires, 'destinataire')} et ${pluriel(journal.apres.rues, 'rue')} après.`}
            </p>
          )}
          {nbSauvegardes !== null && (
            <p className="etat-base-ligne">
              {nbSauvegardes > 0
                ? `Copie de sécurité d’avant mise à jour conservée sur cet appareil (${nbSauvegardes}).`
                : 'Aucune copie de sécurité de mise à jour sur cet appareil.'}
            </p>
          )}
          <p className="etat-base-ligne">
            {base.stockagePersistant === true
              ? 'Stockage protégé demandé et accepté par le navigateur.'
              : 'Stockage protégé non confirmé par le navigateur.'}{' '}
            Ce n’est jamais une garantie : exportez régulièrement vos données.
          </p>
          {base.anomalies.length > 0 && (
            <div className="etat-base-liste is-alerte">
              <span className="field-label">Incohérences à résoudre ({base.anomalies.length})</span>
              <ul>
                {base.anomalies.map((a, i) => (
                  <li key={i}>{a.detail}</li>
                ))}
              </ul>
            </div>
          )}
          {base.avertissements.length > 0 && (
            <div className="etat-base-liste">
              <span className="field-label">Avertissements ({base.avertissements.length})</span>
              <ul>
                {base.avertissements.map((a, i) => (
                  <li key={i}>{a.detail}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {suppression && (
        <div className="modal-backdrop" onClick={() => !busy && setSuppression(null)}>
          <div className="modal" role="dialog" aria-label="Supprimer une tournée" onClick={(e) => e.stopPropagation()}>
            {suppression.etape === 0 ? (
              <>
                <p className="modal-text">Supprimer la tournée « {suppression.tournee.nom} » ?</p>
                <p className="hint">
                  {suppression.compte
                    ? `${pluriel(suppression.compte.destinataires, 'destinataire')} et ${pluriel(suppression.compte.rues, 'rue')}.`
                    : 'Comptage…'}
                </p>
                <div className="sync-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    onClick={() => setSuppression({ ...suppression, etape: 1, erreur: null })}
                  >
                    SAUVEGARDER ET SUPPRIMER
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-block"
                    onClick={() => setSuppression({ ...suppression, etape: 'definitif', irreversibleConfirme: false, erreur: null })}
                  >
                    SUPPRIMER DÉFINITIVEMENT
                  </button>
                  <button type="button" className="btn btn-secondary btn-block" onClick={() => setSuppression(null)}>
                    ANNULER
                  </button>
                </div>
              </>
            ) : suppression.etape === 'definitif' ? (
              <>
                <p className="modal-text">Supprimer définitivement « {suppression.tournee.nom} » ?</p>
                <p className="hint">
                  {suppression.compte
                    ? `${pluriel(suppression.compte.destinataires, 'destinataire')} et ${pluriel(suppression.compte.rues, 'rue')} seront effacés`
                    : 'Comptage… Toutes les données seront effacées'}{' '}
                  sans export, sans copie de sécurité et sans corbeille, sur ce téléphone, sur le
                  serveur et sur tous les téléphones de l’équipe. Cette action est IRRÉVERSIBLE.
                </p>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={suppression.irreversibleConfirme === true}
                    onChange={(e) => setSuppression({ ...suppression, irreversibleConfirme: e.target.checked })}
                  />
                  <span>J’ai compris que la suppression de « {suppression.tournee.nom} » est irréversible</span>
                </label>
                {suppression.erreur && (
                  <p className="field-error" role="alert">
                    {suppression.erreur}
                  </p>
                )}
                <div className="form-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setSuppression(null)}>
                    ANNULER
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy || suppression.irreversibleConfirme !== true}
                    onClick={() =>
                      void action(async () => {
                        const { tournee } = suppression;
                        await supprimerTourneeDefinitivement(tournee.id, tournee.nom);
                        setSuppression(null);
                        setMessage(`La tournée « ${tournee.nom} » a été supprimée définitivement.`);
                      })
                    }
                  >
                    SUPPRIMER DÉFINITIVEMENT
                  </button>
                </div>
              </>
            ) : suppression.etape === 1 ? (
              <>
                <p className="modal-text">Supprimer la tournée « {suppression.tournee.nom} » ?</p>
                <p className="hint">
                  {suppression.compte
                    ? `${pluriel(suppression.compte.destinataires, 'destinataire')} et ${pluriel(suppression.compte.rues, 'rue')} seront supprimés définitivement.`
                    : 'Comptage…'}{' '}
                  Les autres tournées ne sont pas concernées.
                </p>
                <p className="field-label">Avant de continuer :</p>
                <ul className="suppression-prerequis">
                  <li className={suppression.prerequis?.copieOk ? 'is-ok' : undefined}>
                    {suppression.prerequis?.copieOk ? '✓ ' : '○ '}Copie de sécurité complète conservée sur
                    cet appareil
                    {!suppression.prerequis?.copieOk && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-block"
                        disabled={busy}
                        onClick={() => void action(() => creerCopieAvantSuppression(suppression.tournee))}
                      >
                        CRÉER LA COPIE DE SÉCURITÉ
                      </button>
                    )}
                    {suppression.prerequis?.copieOk && (
                      <span className="field-hint">
                        Récupérable à tout moment dans « Sauvegarde et restauration ».
                      </span>
                    )}
                  </li>
                  <li className={suppression.prerequis?.exportOk ? 'is-ok' : undefined}>
                    {suppression.prerequis?.exportOk ? '✓ ' : '○ '}Export de « {suppression.tournee.nom} » (JSON)
                    {!suppression.prerequis?.exportOk && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-block"
                        disabled={busy}
                        onClick={() => void action(() => exporterTourneeJSON(suppression.tournee))}
                      >
                        EXPORTER CETTE TOURNÉE
                      </button>
                    )}
                    {suppression.prerequis?.exportOk && (
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={suppression.exportConserve}
                          onChange={(e) => setSuppression({ ...suppression, exportConserve: e.target.checked })}
                        />
                        <span>J’ai vérifié que le fichier exporté est bien enregistré (Fichiers › Téléchargements)</span>
                      </label>
                    )}
                  </li>
                </ul>
                {suppression.erreur && <p className="field-error">{suppression.erreur}</p>}
                <div className="form-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setSuppression(null)}>
                    ANNULER
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={
                      busy ||
                      !suppression.prerequis?.copieOk ||
                      !suppression.prerequis?.exportOk ||
                      !suppression.exportConserve
                    }
                    onClick={() => setSuppression({ ...suppression, etape: 2, saisie: '', erreur: null })}
                  >
                    CONTINUER
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="modal-text">Confirmation définitive</p>
                <p className="hint">
                  Pour supprimer définitivement la tournée, saisissez exactement son nom :{' '}
                  <strong>{suppression.tournee.nom}</strong>
                </p>
                <input
                  className="input"
                  type="text"
                  aria-label="Nom exact de la tournée à supprimer"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={suppression.saisie}
                  onChange={(e) => setSuppression({ ...suppression, saisie: e.target.value })}
                />
                {suppression.erreur && <p className="field-error">{suppression.erreur}</p>}
                <div className="form-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setSuppression(null)}>
                    ANNULER
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy || suppression.saisie !== suppression.tournee.nom}
                    onClick={() => void supprimerDefinitivement()}
                  >
                    SUPPRIMER DÉFINITIVEMENT
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
