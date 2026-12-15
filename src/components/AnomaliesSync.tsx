import { useEffect, useState } from 'react';
import { addPerson, getPersons, getRues, updatePerson, updateRue } from '../db/database';
import { messageErreur } from '../db/messages';
import { refreshPersons } from '../db/personStore';
import { refreshRues } from '../db/rueStore';
import { chargerTournees, renommerTournee, useTourneesState } from '../db/tourneeStore';
import type { AnomalieClassee, SituationAnomalie } from '../sync/anomalies';
import type { ConflitLocal } from '../sync/contrats';
import {
  annulerSuppressions,
  anomaliesClassees,
  appliquerSaisieEcartee,
  confirmerSuppressions,
  reessayer,
  supprimerAnomalies,
  traiterConflit,
  useEtatControleur,
} from '../sync/controleur';
import { destinataireDepuisLigne, type TableSync } from '../sync/modele';
import { BackIcon } from './icons';

interface Props {
  onBack: () => void;
}

const CHAMPS: Record<string, string> = {
  nom: 'Nom',
  prenom: 'Prénom',
  adresse: 'Adresse',
  numero_rue: 'Numéro',
  rue_id: 'Rue',
  colonne: 'Colonne',
  panneau: 'Panneau',
  logement: 'Logement',
  rfx: 'RFX',
  reexpedition: 'Réexpédition',
  reexpedition_debut: 'Début',
  reexpedition_fin: 'Fin',
  remarque: 'Remarque',
};

const CAMEL: Record<string, string> = {
  numero_rue: 'numeroRue',
  rue_id: 'rueId',
  boite_id: 'boiteId',
  reexpedition_debut: 'reexpeditionDebut',
  reexpedition_fin: 'reexpeditionFin',
};

function valeur(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (v === true) return 'oui';
  if (v === false) return 'non';
  return String(v);
}

function Valeurs({ v }: { v: unknown }) {
  if (!v || typeof v !== 'object') return null;
  const lignes = Object.entries(v as Record<string, unknown>).filter(([k]) => k in CHAMPS);
  if (lignes.length === 0) return null;
  return (
    <ul className="anomalie-valeurs">
      {lignes.map(([k, x]) => (
        <li key={k}>
          {CHAMPS[k]} : {valeur(x)}
        </li>
      ))}
    </ul>
  );
}

function genre(c: ConflitLocal): 'nom-tournee' | 'rue-invalide' | 'refus' | 'conflit' | 'supprime' | 'hors-tournee' {
  if (c.message === 'tournee-non-autorisee') return 'hors-tournee';
  if (c.type === 'meme-champ') return 'conflit';
  if (c.type === 'modification-sur-supprime') return 'supprime';
  const m = (c.message ?? '').toLowerCase();
  if (c.table === 'tournees' && /(duplicate|unique|tournees_nom)/.test(m)) return 'nom-tournee';
  if (m.startsWith('tournee-introuvable')) return 'refus';
  if (/(foreign key|rue|introuvable)/.test(m) && c.table === 'destinataires') return 'rue-invalide';
  return 'refus';
}

const TITRES = {
  'nom-tournee': 'Nom de tournée déjà utilisé',
  'rue-invalide': 'Référence de rue invalide',
  refus: 'Modification refusée par le serveur',
  conflit: 'Conflit de modification',
  supprime: 'Fiche supprimée sur un autre téléphone',
  'hors-tournee': 'Saisie d’un téléphone qui a changé de tournée',
};

const SITUATIONS: Record<SituationAnomalie, { titre: string; detail: string }> = {
  resolue: { titre: 'Résolue', detail: 'ces informations sont déjà sur le serveur.' },
  obsolete: { titre: 'Obsolète', detail: 'plus rien à récupérer.' },
  'non-synchronisee': { titre: 'Modification non synchronisée', detail: 'cette saisie n’est pas sur le serveur.' },
};

const MESSAGES: Record<string, string> = {
  'tournee-introuvable-ou-supprimee': 'tournée inconnue du serveur ou supprimée',
  'admin-requis': 'action réservée à l’administrateur',
  'supprime-definitivement': 'fiche supprimée définitivement',
  introuvable: 'fiche introuvable sur le serveur',
};

/** Anomalies affichées à la fois (la sélection porte toujours sur toutes). */
const PAR_PAGE = 50;

const pluriel = (n: number, mot = 'anomalie') => `${n} ${mot}${n > 1 ? 's' : ''}`;

const ACTIONS: Record<string, string> = { creer: 'Ajout', modifier: 'Modification', supprimer: 'Retrait' };

/** Saisie hors tournée : l'opération complète est conservée dans l'anomalie. */
function valeursEcartees(v: unknown): unknown {
  return v && typeof v === 'object' && 'op_id' in v ? operationEcartee(v).valeurs : v;
}

function operationEcartee(v: unknown): { action: string; valeurs: unknown } {
  const op = (v ?? {}) as { type?: string; valeurs?: unknown; apres?: unknown };
  return { action: ACTIONS[op.type ?? ''] ?? 'Saisie', valeurs: op.valeurs ?? op.apres };
}

async function rafraichirEcrans() {
  await chargerTournees().catch(() => {});
  await Promise.all([refreshPersons().catch(() => {}), refreshRues().catch(() => {})]);
}

/**
 * Anomalies de synchronisation : rien n'est jamais perdu silencieusement,
 * chaque valeur écartée ou refusée est consultable et peut être rétablie.
 */
export default function AnomaliesSync({ onBack }: Props) {
  const sync = useEtatControleur();
  const { tournees } = useTourneesState();
  const [conflits, setConflits] = useState<AnomalieClassee[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [affichees, setAffichees] = useState(PAR_PAGE);
  /** Anomalies dont la suppression attend une confirmation. */
  const [aSupprimer, setASupprimer] = useState<AnomalieClassee[] | null>(null);

  async function recharger() {
    setConflits(await anomaliesClassees());
  }

  useEffect(() => {
    let annule = false;
    void anomaliesClassees().then((c) => {
      if (!annule) setConflits(c);
    });
    return () => {
      annule = true;
    };
  }, [sync.sync.conflitsNonLus]);

  async function action(travail: () => Promise<unknown>, succes: string) {
    setBusy(true);
    setMessage(null);
    try {
      await travail();
      await rafraichirEcrans();
      setMessage(succes);
    } catch (e) {
      setMessage(e instanceof Error && !('code' in e) ? e.message : messageErreur(e));
    } finally {
      setBusy(false);
      await recharger();
    }
  }

  const nomTournee = (id: string | null) => tournees.find((t) => t.id === id)?.nom ?? 'tournée non visible';

  async function retablir(c: ConflitLocal) {
    const v = (c.valeurEcartee ?? {}) as Record<string, unknown>;
    const t = c.tourneeId ?? '';
    if (c.table === 'destinataires') {
      const p = (await getPersons(t)).find((x) => x.id === c.enregistrementId);
      if (!p) throw new Error('Cette fiche n’existe plus sur ce téléphone.');
      const patch: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) patch[CAMEL[k] ?? k] = x;
      await updatePerson(t, { ...p, ...patch });
    } else if (c.table === 'tournees' && typeof v.nom === 'string') {
      await renommerTournee(c.enregistrementId, v.nom);
    } else if (c.table === 'rues' && typeof v.nom === 'string') {
      const r = (await getRues(t)).find((x) => x.id === c.enregistrementId);
      if (!r) throw new Error('Cette rue n’existe plus sur ce téléphone.');
      await updateRue(t, { ...r, nom: v.nom });
    }
    await traiterConflit(c.id);
  }

  async function recreer(c: ConflitLocal) {
    const t = c.tourneeId ?? '';
    if (!tournees.some((x) => x.id === t)) throw new Error('La tournée de cette fiche n’existe plus.');
    const { id: _id, tourneeId: _t, ...input } = destinataireDepuisLigne({ ...(c.valeurEcartee as object), id: 'x', tournee_id: t });
    const rues = new Set((await getRues(t)).map((r) => r.id));
    await addPerson(t, { ...input, rueId: input.rueId && rues.has(input.rueId) ? input.rueId : null });
    await traiterConflit(c.id);
  }

  async function retirerRue(c: ConflitLocal) {
    const t = c.tourneeId ?? '';
    const p = (await getPersons(t)).find((x) => x.id === c.enregistrementId);
    if (!p) throw new Error('Cette fiche n’existe plus sur ce téléphone.');
    await updatePerson(t, { ...p, rueId: null });
    await traiterConflit(c.id);
  }

  const aTraiter = (conflits ?? []).filter((c) => !c.traite).reverse();
  const traites = (conflits ?? []).filter((c) => c.traite).reverse();
  const confirmations = Object.entries(sync.sync.confirmations);
  const selectionnees = aTraiter.filter((c) => selection.has(c.id));
  const toutSelectionne = aTraiter.length > 0 && selectionnees.length === aTraiter.length;
  const compter = (liste: AnomalieClassee[], s: SituationAnomalie) => liste.filter((c) => c.situation === s).length;
  const nonSynchronisees = (liste: AnomalieClassee[]) => liste.filter((c) => !c.traite && c.situation === 'non-synchronisee');

  function basculer(id: string) {
    const s = new Set(selection);
    if (!s.delete(id)) s.add(id);
    setSelection(s);
  }

  async function supprimer(liste: AnomalieClassee[]) {
    setASupprimer(null);
    await action(async () => {
      await supprimerAnomalies(liste.map((c) => c.id));
      setSelection(new Set());
    }, liste.length > 1 ? `${liste.length} anomalies supprimées.` : 'Anomalie supprimée.');
  }

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Anomalies de synchronisation</span>
      </header>
      <div className="screen-body">
        {message && <div className="toast">{message}</div>}

        {confirmations.map(([t, n]) => (
          <div key={t} className="form-card card">
            <span className="form-card-title">Suppressions à confirmer</span>
            <p className="etat-base-ligne">
              {n} suppression{n > 1 ? 's' : ''} dans « {nomTournee(t)} » attendent votre confirmation
              avant d’être envoyées. Une copie de sécurité est enregistrée avant l’envoi.
            </p>
            <button
              type="button"
              className="btn btn-danger btn-block"
              disabled={busy}
              onClick={() => void action(() => confirmerSuppressions(t), 'Suppressions confirmées.')}
            >
              CONFIRMER LES SUPPRESSIONS
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-block"
              disabled={busy}
              onClick={() => void action(() => annulerSuppressions(t), 'Suppressions annulées : les fiches sont rétablies.')}
            >
              ANNULER ET RÉTABLIR LES FICHES
            </button>
          </div>
        ))}

        {conflits === null && <p className="hint">Chargement…</p>}
        {conflits !== null && aTraiter.length === 0 && confirmations.length === 0 && (
          <p className="hint">Aucune anomalie à traiter.</p>
        )}

        {aTraiter.length + traites.length > 0 && (
          <div className="form-card card">
            <span className="form-card-title">{pluriel(aTraiter.length)} à traiter</span>
            {aTraiter.length > 0 && (
              <p className="etat-base-ligne">
                Résolues : {compter(aTraiter, 'resolue')} · Obsolètes : {compter(aTraiter, 'obsolete')} · Non
                synchronisées : {compter(aTraiter, 'non-synchronisee')}
              </p>
            )}
            <div className="sync-actions">
              {aTraiter.length > 0 && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={busy}
                    onClick={() => setSelection(new Set(toutSelectionne ? [] : aTraiter.map((c) => c.id)))}
                  >
                    {toutSelectionne ? 'TOUT DÉSÉLECTIONNER' : 'TOUT SÉLECTIONNER'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-block"
                    disabled={busy || selectionnees.length === 0}
                    onClick={() => setASupprimer(selectionnees)}
                  >
                    SUPPRIMER LA SÉLECTION{selectionnees.length > 0 ? ` (${selectionnees.length})` : ''}
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn btn-danger btn-block"
                disabled={busy}
                onClick={() => setASupprimer([...aTraiter, ...traites])}
              >
                VIDER LES ANOMALIES
              </button>
            </div>
          </div>
        )}

        {aTraiter.slice(0, affichees).map((c) => {
          const g = genre(c);
          const table = c.table as TableSync;
          return (
            <div key={c.id} className="form-card card">
              <label className="checkbox-row checkbox-row-neutral">
                <input
                  type="checkbox"
                  checked={selection.has(c.id)}
                  disabled={busy}
                  onChange={() => basculer(c.id)}
                />
                <span>
                  {SITUATIONS[c.situation].titre} : {SITUATIONS[c.situation].detail}
                </span>
              </label>
              <span className="form-card-title">{TITRES[g]}</span>
              <p className="etat-base-ligne">
                {c.table === 'destinataires' ? 'Fiche' : c.table === 'rues' ? 'Rue' : c.table === 'boites' ? 'Boîte' : c.table === 'plan_colonnes' ? 'Plan des boîtes' : 'Tournée'} · « {nomTournee(c.tourneeId)} »
                {g === 'hors-tournee'
                  ? ` · ${operationEcartee(c.valeurEcartee).action} non appliqué(e), à vérifier.`
                  : c.message
                    ? ` · ${MESSAGES[c.message] ?? c.message}`
                    : ''}
              </p>
              {g === 'conflit' ? (
                <>
                  <p className="etat-base-ligne">Valeur retenue :</p>
                  <Valeurs v={c.valeurRetenue} />
                  <p className="etat-base-ligne">Valeur écartée (conservée ici) :</p>
                  <Valeurs v={c.valeurEcartee} />
                </>
              ) : g === 'hors-tournee' ? (
                <Valeurs v={operationEcartee(c.valeurEcartee).valeurs} />
              ) : (
                <Valeurs v={valeursEcartees(c.valeurEcartee)} />
              )}
              <div className="row-actions">
                {g === 'nom-tournee' && (
                  <>
                    <button type="button" className="link-btn" onClick={() => (window.location.hash = '/database/tournees')}>
                      Renommer
                    </button>
                    <button type="button" className="link-btn" disabled={busy} onClick={() => void action(async () => { await reessayer(table, c.enregistrementId); await traiterConflit(c.id); }, 'Nouvel essai lancé.')}>
                      Réessayer
                    </button>
                  </>
                )}
                {g === 'rue-invalide' && (
                  <button type="button" className="link-btn" disabled={busy} onClick={() => void action(() => retirerRue(c), 'Référence de rue retirée : la fiche sera renvoyée.')}>
                    Retirer la rue
                  </button>
                )}
                {g === 'hors-tournee' && (
                  <button type="button" className="link-btn" disabled={busy} onClick={() => void action(() => appliquerSaisieEcartee(c.id), 'Saisie appliquée.')}>
                    Appliquer
                  </button>
                )}
                {g === 'refus' && (
                  <button type="button" className="link-btn" disabled={busy} onClick={() => void action(async () => { await reessayer(table, c.enregistrementId); await traiterConflit(c.id); }, 'Nouvel essai lancé.')}>
                    Réessayer
                  </button>
                )}
                {g === 'conflit' && (
                  <button type="button" className="link-btn" disabled={busy} onClick={() => void action(() => retablir(c), 'Valeur rétablie : elle sera synchronisée.')}>
                    Rétablir la valeur écartée
                  </button>
                )}
                {g === 'supprime' && c.table === 'destinataires' && (
                  <button type="button" className="link-btn" disabled={busy} onClick={() => void action(() => recreer(c), 'Fiche recréée.')}>
                    Recréer la fiche
                  </button>
                )}
                <button type="button" className="link-btn" disabled={busy} onClick={() => void action(() => traiterConflit(c.id), 'Anomalie classée.')}>
                  {g === 'conflit' ? 'Garder' : 'Classer'}
                </button>
              </div>
            </div>
          );
        })}

        {aTraiter.length > affichees && (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setAffichees(affichees + PAR_PAGE)}>
            AFFICHER PLUS ({aTraiter.length - affichees})
          </button>
        )}

        {traites.length > 0 && (
          <details className="etat-app-details">
            <summary>Historique ({traites.length})</summary>
            <ul className="anomalie-valeurs">
              {traites.map((c) => (
                <li key={c.id}>
                  {new Date(c.le).toLocaleString('fr-FR')} · {TITRES[genre(c)]} · « {nomTournee(c.tourneeId)} »
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {aSupprimer && (
        <div className="modal-backdrop" onClick={() => setASupprimer(null)}>
          <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">Supprimer {pluriel(aSupprimer.length)} ?</p>
            {nonSynchronisees(aSupprimer).length > 0 ? (
              <p className="hint" role="alert">
                <strong>
                  ATTENTION : {nonSynchronisees(aSupprimer).length} {nonSynchronisees(aSupprimer).length > 1 ? 'contiennent' : 'contient'} une
                  modification non synchronisée.
                </strong>{' '}
                Les valeurs conservées dans ces anomalies seront définitivement perdues.
              </p>
            ) : (
              <p className="hint">Aucune ne contient de modification non synchronisée.</p>
            )}
            <p className="hint">
              Seul l’historique des anomalies est supprimé, sur le serveur et sur tous les téléphones. Aucun
              destinataire, rue, boîte aux lettres ou tournée n’est modifié.
            </p>
            <div className="sync-actions">
              {nonSynchronisees(aSupprimer).length > 0 && nonSynchronisees(aSupprimer).length < aSupprimer.length && (
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  onClick={() => {
                    const gardees = new Set(nonSynchronisees(aSupprimer));
                    void supprimer(aSupprimer.filter((c) => !gardees.has(c)));
                  }}
                >
                  GARDER LES NON SYNCHRONISÉES
                </button>
              )}
              <button type="button" className="btn btn-danger btn-block" onClick={() => void supprimer(aSupprimer)}>
                SUPPRIMER {aSupprimer.length > 1 ? `LES ${aSupprimer.length}` : ''}
              </button>
              <button type="button" className="btn btn-secondary btn-block" onClick={() => setASupprimer(null)}>
                ANNULER
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
