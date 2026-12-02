import { useEffect, useState } from 'react';
import { addPerson, getPersons, getRues, updatePerson, updateRue } from '../db/database';
import { messageErreur } from '../db/messages';
import { refreshPersons } from '../db/personStore';
import { refreshRues } from '../db/rueStore';
import { chargerTournees, renommerTournee, useTourneesState } from '../db/tourneeStore';
import type { ConflitLocal } from '../sync/contrats';
import {
  annulerSuppressions,
  appliquerSaisieEcartee,
  confirmerSuppressions,
  historiqueConflits,
  reessayer,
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

const ACTIONS: Record<string, string> = { creer: 'Ajout', modifier: 'Modification', supprimer: 'Retrait' };

/** Saisie hors tournée : l'opération complète est conservée dans l'anomalie. */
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
  const [conflits, setConflits] = useState<ConflitLocal[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function recharger() {
    setConflits(await historiqueConflits());
  }

  useEffect(() => {
    let annule = false;
    void historiqueConflits().then((c) => {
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

        {aTraiter.map((c) => {
          const g = genre(c);
          const table = c.table as TableSync;
          return (
            <div key={c.id} className="form-card card">
              <span className="form-card-title">{TITRES[g]}</span>
              <p className="etat-base-ligne">
                {c.table === 'destinataires' ? 'Fiche' : c.table === 'rues' ? 'Rue' : c.table === 'boites' ? 'Boîte' : 'Tournée'} · « {nomTournee(c.tourneeId)} »
                {g === 'hors-tournee'
                  ? ` · ${operationEcartee(c.valeurEcartee).action} non appliqué(e), à vérifier.`
                  : c.message
                    ? ` · ${c.message}`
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
                <Valeurs v={c.valeurEcartee} />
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
    </div>
  );
}
