import { useEffect, useMemo, useState } from 'react';
import { BackIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon } from '../components/icons';
import { lireToutesLesBoites, lireToutesLesColonnesPlan } from '../db/boiteStore';
import { getPersons } from '../db/database';
import { messageErreur } from '../db/messages';
import { newId } from '../db/schema';
import { useTourneeActive, useTourneesState } from '../db/tourneeStore';
import type { PlanColonne } from '../plan/modele';
import {
  annulerFusionDoublon,
  fusionnerDoublons,
  historiqueFusions,
  useEtatControleur,
  type FusionAffichee,
  type FusionDoublon,
  type ResultatFusionDoublon,
} from '../sync/controleur';
import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import { normalizeText } from '../utils/normalizeText';
import { formatCivilDateFr, formatReexpeditionPeriode, getReexpeditionStatus, todayCivilDate } from '../utils/reexpedition';
import { detecterDoublons, LIBELLES_RAISONS, type GroupeDoublons } from './detection';
import {
  apercuFusion,
  DECISIONS_VIDES,
  LIBELLES_CHAMPS,
  LIBRE,
  libelleBoite,
  libellePosition,
  MAX_REMARQUE,
  positionDansPlan,
  type Apercu,
  type ChampFusion,
  type CleChamp,
  type ContexteFusion,
  type Decisions,
} from './fusion';

/**
 * GÉRER LES DOUBLONS (ADMIN uniquement ; droit revérifié par le serveur).
 * Détection et consultation sur la base de ce téléphone ; fusion par une
 * opération serveur transactionnelle (tournée partagée) après un aperçu
 * complet. Aucune fusion automatique des doublons POTENTIELS.
 */

type Filtre = 'tous' | 'exact' | 'potentiel';
const PAGE = 40;
const ACTIVE = 'active';
const TOUTES = 'toutes';

const LIBELLES_GROUPES_SYNC: Record<string, string> = {
  nom: 'nom',
  prenom: 'prénom',
  adresse: 'adresse',
  localisation: 'emplacement (panneau, colonne, logement)',
  rfx: 'RFX',
  reexpedition: 'réexpédition',
  remarque: 'remarque',
  boite: 'boîte',
};

interface Donnees {
  persons: Person[];
  boites: Boite[];
  plans: PlanColonne[];
}

interface CompteRendu {
  fusionnes: number;
  conservees: number;
  retirees: number;
  ignores: number;
  modifies: number;
  erreurs: string[];
  synchronise: boolean;
  local: boolean;
}

const nomComplet = (p: { nom: string; prenom: string | null }) => `${p.nom}${p.prenom ? ` ${p.prenom}` : ''}`;
const dateHeure = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const pluriel = (n: number, mot: string, pl = `${mot}s`) => `${n} ${n > 1 ? pl : mot}`;

function titreGroupe(g: GroupeDoublons): string {
  const noms: string[] = [];
  for (const p of g.fiches) {
    const n = nomComplet(p);
    if (!noms.some((x) => normalizeText(x) === normalizeText(n))) noms.push(n);
  }
  return noms.join(' / ');
}

export default function GestionDoublons({ onBack }: { onBack: () => void }) {
  const { tournees } = useTourneesState();
  const active = useTourneeActive();
  const sync = useEtatControleur();
  const [portee, setPortee] = useState<string>(ACTIVE);
  const [version, setVersion] = useState(0);
  const [donnees, setDonnees] = useState<Donnees | null>(null);
  const [erreurChargement, setErreurChargement] = useState<string | null>(null);
  const [filtre, setFiltre] = useState<Filtre>('tous');
  const [recherche, setRecherche] = useState('');
  const [decisions, setDecisions] = useState<Record<string, Decisions>>({});
  const [ouverts, setOuverts] = useState<Set<string>>(new Set());
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [affiches, setAffiches] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [progres, setProgres] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [aConfirmer, setAConfirmer] = useState<{ groupes: GroupeDoublons[]; manuels: number } | null>(null);
  const [compteRendu, setCompteRendu] = useState<CompteRendu | null>(null);
  const [historique, setHistorique] = useState<FusionAffichee[] | null>(null);
  const [erreurHistorique, setErreurHistorique] = useState<string | null>(null);
  const [annulation, setAnnulation] = useState<{ f: FusionAffichee; groupes: string[] } | null>(null);
  const today = todayCivilDate();

  const idsTournees = useMemo(
    () => (portee === TOUTES ? tournees.map((t) => t.id) : portee === ACTIVE ? (active ? [active.id] : []) : [portee]),
    [portee, tournees, active],
  );
  const cleTournees = idsTournees.join(',');
  const nomTournee = (id: string) => tournees.find((t) => t.id === id)?.nom ?? 'Tournée';

  useEffect(() => {
    let annule = false;
    void (async () => {
      try {
        const ids = cleTournees ? cleTournees.split(',') : [];
        const [persons, boites, plans] = await Promise.all([
          Promise.all(ids.map((id) => getPersons(id))).then((l) => l.flat()),
          lireToutesLesBoites(),
          lireToutesLesColonnesPlan(),
        ]);
        if (!annule) {
          setDonnees({ persons, boites, plans });
          setErreurChargement(null);
        }
      } catch (e) {
        if (!annule) setErreurChargement(messageErreur(e));
      }
    })();
    return () => {
      annule = true;
    };
  }, [cleTournees, version]);

  useEffect(() => {
    let annule = false;
    historiqueFusions(portee === TOUTES ? null : (idsTournees[0] ?? null))
      .then((h) => {
        if (!annule) {
          setHistorique(h);
          setErreurHistorique(null);
        }
      })
      .catch((e: unknown) => {
        if (!annule) setErreurHistorique(e instanceof Error ? e.message : String(e));
      });
    return () => {
      annule = true;
    };
  }, [portee, idsTournees, version]);

  const groupes = useMemo(() => (donnees ? detecterDoublons(donnees.persons) : []), [donnees]);
  const contextes = useMemo(() => {
    const m = new Map<string, ContexteFusion>();
    if (!donnees) return m;
    for (const id of new Set(groupes.map((g) => g.tourneeId))) {
      m.set(id, {
        boites: donnees.boites.filter((b) => b.tourneeId === id),
        plans: donnees.plans.filter((l) => l.tourneeId === id),
        occupants: donnees.persons.filter((p) => p.tourneeId === id),
        today,
      });
    }
    return m;
  }, [donnees, groupes, today]);
  const apercus = useMemo(() => {
    const m = new Map<string, Apercu>();
    for (const g of groupes) m.set(g.id, apercuFusion(g, decisions[g.id] ?? DECISIONS_VIDES, contextes.get(g.tourneeId) as ContexteFusion));
    return m;
  }, [groupes, decisions, contextes]);

  const exacts = groupes.filter((g) => g.type === 'exact');
  const potentiels = groupes.filter((g) => g.type === 'potentiel');
  const redondantes = groupes.reduce((n, g) => n + g.fiches.length - 1, 0);
  const q = normalizeText(recherche);
  const visibles = groupes.filter(
    (g) =>
      (filtre === 'tous' || g.type === filtre) &&
      (q === '' || g.fiches.some((p) => normalizeText(`${p.nom} ${p.prenom ?? ''} ${p.adresse}`).includes(q))),
  );
  const automatiques = groupes.filter((g) => apercus.get(g.id)?.automatique);
  const selectionnes = groupes.filter((g) => selection.has(g.id));

  function decider(id: string, f: (d: Decisions) => Decisions) {
    setDecisions((x) => ({ ...x, [id]: f(x[id] ?? DECISIONS_VIDES) }));
  }

  function preparer(g: GroupeDoublons, a: Apercu): FusionDoublon {
    const incluses = new Set(a.fiches.map((p) => p.id));
    return {
      id: newId(),
      tourneeId: g.tourneeId,
      conserve: a.conserve as string,
      retires: a.retires,
      // Fiches telles qu'enregistrées (comparées par le serveur à l'aperçu).
      fiches: g.fiches.filter((p) => incluses.has(p.id)),
      finale: a.finale as Person,
    };
  }

  async function executer(liste: GroupeDoublons[], ignores: number) {
    setBusy(true);
    setMessage(null);
    setProgres(null);
    try {
      const fusions = liste.map((g) => preparer(g, apercus.get(g.id) as Apercu));
      const { resultats, synchronise } = await fusionnerDoublons(fusions, (n, total) => setProgres(`${n} / ${total}`));
      const parId = new Map<string, ResultatFusionDoublon>(resultats.map((r) => [r.id, r]));
      const reussies = fusions.filter((f) => ['applique', 'deja-applique'].includes(parId.get(f.id)?.statut ?? ''));
      const modifies = fusions.filter((f) => parId.get(f.id)?.statut === 'modifie').length;
      const erreurs = resultats.filter((r) => r.statut === 'erreur' || r.statut === 'introuvable').map((r) => r.message ?? 'Fiche introuvable (déjà fusionnée ou supprimée).');
      setCompteRendu({
        fusionnes: reussies.length,
        conservees: reussies.length,
        retirees: reussies.reduce((n, f) => n + f.retires.length, 0),
        ignores: ignores + liste.length - reussies.length,
        modifies,
        erreurs,
        synchronise,
        local: sync.mode === 'local',
      });
      const faits = new Set(liste.map((g) => g.id));
      setSelection((s) => new Set([...s].filter((id) => !faits.has(id))));
      setDecisions((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !faits.has(id) || modifies > 0)));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : messageErreur(e));
    } finally {
      setBusy(false);
      setProgres(null);
      setAConfirmer(null);
      setVersion((v) => v + 1);
    }
  }

  async function annuler(f: FusionAffichee, conserverRecentes: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const r = await annulerFusionDoublon(f, conserverRecentes);
      if (r.statut === 'modifie-depuis') setAnnulation({ f, groupes: r.groupes });
      else if (r.statut === 'impossible') setMessage(r.raison);
      else {
        setAnnulation(null);
        setMessage(
          r.groupesConserves.length
            ? `Fusion annulée. Modifications postérieures conservées : ${r.groupesConserves.map((g) => LIBELLES_GROUPES_SYNC[g] ?? g).join(', ')}.`
            : 'Fusion annulée : les fiches d’origine sont rétablies.',
        );
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : messageErreur(e));
    } finally {
      setBusy(false);
      setVersion((v) => v + 1);
    }
  }

  const etatSync = (c: CompteRendu) =>
    c.local
      ? 'Données de cet appareil (mode local).'
      : c.synchronise
        ? 'Synchronisé : les autres téléphones recevront la fiche finale à leur prochaine synchronisation.'
        : 'Fusion enregistrée sur le serveur ; ce téléphone se mettra à jour à la prochaine synchronisation.';

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Paramètres</span>
        </button>
        <span className="appbar-title">Gérer les doublons</span>
      </header>
      <div className="screen-body doublons">
        {message && (
          <div className="toast" role="status">
            {message}
          </div>
        )}

        <div className="form-card card">
          <label className="field">
            <span className="field-label">Tournée analysée</span>
            <select className="input" value={portee} disabled={busy} onChange={(e) => { setPortee(e.target.value); setSelection(new Set()); setAffiches(PAGE); }}>
              <option value={ACTIVE}>Tournée actuelle{active ? ` (${active.nom})` : ''}</option>
              {tournees.filter((t) => t.id !== active?.id).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.nom}
                </option>
              ))}
              {tournees.length > 1 && <option value={TOUTES}>Toutes les tournées</option>}
            </select>
          </label>
          <div className="doublons-stats" aria-live="polite">
            <div><strong>{donnees ? exacts.length : '…'}</strong><span>groupes exacts</span></div>
            <div><strong>{donnees ? potentiels.length : '…'}</strong><span>groupes potentiels</span></div>
            <div><strong>{donnees ? redondantes : '…'}</strong><span>fiches redondantes</span></div>
          </div>
          <p className="hint">
            Fiches comparées uniquement dans une même tournée et à une même adresse. Jamais de fusion entre tournées.
            {sync.mode !== 'local' && ' La fusion se fait sur le serveur (connexion Internet nécessaire).'}
          </p>
        </div>

        {erreurChargement && <p className="field-error" role="alert">{erreurChargement}</p>}

        <div className="plan-bascule doublons-filtre" role="tablist" aria-label="Type de doublons">
          {(['tous', 'exact', 'potentiel'] as Filtre[]).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filtre === f} className={filtre === f ? 'is-actif' : ''} onClick={() => { setFiltre(f); setAffiches(PAGE); }}>
              {f === 'tous' ? 'TOUS' : f === 'exact' ? 'EXACTS' : 'POTENTIELS'}
            </button>
          ))}
        </div>
        <div className="search-field doublons-recherche">
          <span className="search-field-icon"><SearchIcon size={18} /></span>
          <input className="search-input" type="search" placeholder="Nom ou adresse" value={recherche} onChange={(e) => { setRecherche(e.target.value); setAffiches(PAGE); }} aria-label="Rechercher un nom ou une adresse" />
        </div>

        {groupes.length > 0 && (
          <div className="form-card card">
            <span className="form-card-title">Fusion en masse</span>
            <p className="etat-base-ligne">
              {pluriel(selectionnes.length, 'groupe sélectionné', 'groupes sélectionnés')} · {pluriel(automatiques.length, 'groupe exact', 'groupes exacts')} sans conflit.
              Seuls les doublons EXACTS sans conflit sont fusionnés en masse ; les autres demandent une validation individuelle.
            </p>
            <div className="doublons-masse">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setSelection(new Set([...selection, ...visibles.map((g) => g.id)]))}>TOUT SÉLECTIONNER</button>
              <button type="button" className="btn btn-secondary" disabled={busy || selection.size === 0} onClick={() => setSelection(new Set())}>TOUT DÉSÉLECTIONNER</button>
              <button type="button" className="btn btn-secondary btn-block" disabled={busy || automatiques.length === 0} onClick={() => setSelection(new Set(automatiques.map((g) => g.id)))}>
                SÉLECTIONNER LES EXACTS SANS CONFLIT ({automatiques.length})
              </button>
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={busy || selectionnes.length === 0}
                onClick={() => {
                  const ok = selectionnes.filter((g) => apercus.get(g.id)?.automatique);
                  setAConfirmer({ groupes: ok, manuels: selectionnes.length - ok.length });
                }}
              >
                FUSIONNER LA SÉLECTION{selectionnes.length ? ` (${selectionnes.length})` : ''}
              </button>
            </div>
            {progres && <p className="etat-base-ligne" role="status">Fusion en cours : {progres}</p>}
          </div>
        )}

        {!donnees && !erreurChargement && <p className="hint">Analyse en cours…</p>}
        {donnees && groupes.length === 0 && <p className="empty-note">Aucun doublon détecté.</p>}
        {donnees && groupes.length > 0 && visibles.length === 0 && <p className="empty-note">Aucun groupe ne correspond.</p>}

        {visibles.slice(0, affiches).map((g) => (
          <CarteGroupe
            key={g.id}
            groupe={g}
            apercu={apercus.get(g.id) as Apercu}
            decisions={decisions[g.id] ?? DECISIONS_VIDES}
            ctx={contextes.get(g.tourneeId) as ContexteFusion}
            tournee={portee === TOUTES ? nomTournee(g.tourneeId) : null}
            ouvert={ouverts.has(g.id)}
            selectionne={selection.has(g.id)}
            busy={busy}
            today={today}
            onBasculer={() => setOuverts((s) => { const n = new Set(s); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })}
            onSelection={() => setSelection((s) => { const n = new Set(s); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })}
            onDecider={(f) => decider(g.id, f)}
            onFusionner={() => void executer([g], 0)}
          />
        ))}
        {visibles.length > affiches && (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setAffiches((n) => n + PAGE)}>
            AFFICHER LES {Math.min(PAGE, visibles.length - affiches)} GROUPES SUIVANTS ({visibles.length - affiches} restants)
          </button>
        )}

        <div className="form-card card">
          <span className="form-card-title">Fusions récentes (30 jours)</span>
          {erreurHistorique && <p className="etat-base-ligne is-alerte">{erreurHistorique}</p>}
          {historique === null && !erreurHistorique && <p className="hint">Chargement…</p>}
          {historique?.length === 0 && <p className="hint">Aucune fusion récente.</p>}
          {historique?.map((h) => (
            <div key={h.id} className="doublons-historique">
              <div>
                <strong>{h.conservee ? nomComplet(h.conservee) : 'Fiche conservée'}</strong>
                <span className="etat-base-ligne">
                  {dateHeure(h.le)} · {pluriel(h.originaux.length, 'fiche réunie', 'fiches réunies')}
                  {portee === TOUTES ? ` · ${nomTournee(h.tourneeId)}` : ''}
                  {h.annuleeLe ? ` · annulée le ${dateHeure(h.annuleeLe)}` : ''}
                </span>
                <span className="etat-base-ligne">Fiches d’origine : {h.originaux.map((o) => nomComplet(o)).join(' · ')}</span>
              </div>
              {h.annulable && (
                <button type="button" className="link-btn danger" disabled={busy} onClick={() => void annuler(h, false)}>
                  Annuler la fusion
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {aConfirmer && (
        <div className="modal-backdrop" onClick={() => !busy && setAConfirmer(null)}>
          <div className="modal" role="dialog" aria-label="Fusion en masse" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text"><strong>Fusionner la sélection ?</strong></p>
            <ul className="doublons-resume">
              <li>{pluriel(aConfirmer.groupes.length, 'groupe concerné', 'groupes concernés')}</li>
              <li>{pluriel(aConfirmer.groupes.length, 'fiche finale conservée', 'fiches finales conservées')}</li>
              <li>{pluriel(aConfirmer.groupes.reduce((n, g) => n + (apercus.get(g.id)?.retires.length ?? 0), 0), 'fiche redondante retirée', 'fiches redondantes retirées')} (corbeille, annulation possible 30 jours)</li>
              <li>{pluriel(aConfirmer.manuels, 'groupe nécessitant', 'groupes nécessitant')} une intervention manuelle (non fusionnés)</li>
            </ul>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAConfirmer(null)}>ANNULER</button>
              <button type="button" className="btn btn-primary" disabled={busy || aConfirmer.groupes.length === 0} onClick={() => void executer(aConfirmer.groupes, aConfirmer.manuels)}>
                {busy ? `FUSION… ${progres ?? ''}` : 'FUSIONNER'}
              </button>
            </div>
          </div>
        </div>
      )}

      {compteRendu && (
        <div className="modal-backdrop" onClick={() => setCompteRendu(null)}>
          <div className="modal" role="dialog" aria-label="Compte rendu de fusion" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text"><strong>Compte rendu de fusion</strong></p>
            <ul className="doublons-resume">
              <li>{pluriel(compteRendu.fusionnes, 'groupe fusionné', 'groupes fusionnés')}</li>
              <li>{pluriel(compteRendu.conservees, 'fiche conservée', 'fiches conservées')}</li>
              <li>{pluriel(compteRendu.retirees, 'fiche redondante retirée', 'fiches redondantes retirées')}</li>
              <li>{pluriel(compteRendu.ignores, 'groupe ignoré', 'groupes ignorés')}</li>
              <li>{pluriel(groupes.filter((g) => !apercus.get(g.id)?.automatique).length, 'groupe', 'groupes')} restant à traiter individuellement</li>
              {compteRendu.modifies > 0 && (
                <li className="is-alerte">
                  {pluriel(compteRendu.modifies, 'groupe modifié', 'groupes modifiés')} depuis l’aperçu : non fusionné{compteRendu.modifies > 1 ? 's' : ''}, aperçu actualisé à valider de nouveau.
                </li>
              )}
              {compteRendu.erreurs.map((e, i) => <li key={i} className="is-alerte">{e}</li>)}
              <li>{etatSync(compteRendu)}</li>
            </ul>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={() => setCompteRendu(null)}>FERMER</button>
            </div>
          </div>
        </div>
      )}

      {annulation && (
        <div className="modal-backdrop" onClick={() => !busy && setAnnulation(null)}>
          <div className="modal" role="dialog" aria-label="Annulation de fusion" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              Depuis la fusion, la fiche conservée a été modifiée ({annulation.groupes.map((g) => LIBELLES_GROUPES_SYNC[g] ?? g).join(', ')}).
              Ces modifications seront CONSERVÉES telles quelles ; le reste reprend son état d’origine et les fiches retirées sont rétablies.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAnnulation(null)}>RETOUR</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void annuler(annulation.f, true)}>ANNULER LA FUSION</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- groupe

interface PropsCarte {
  groupe: GroupeDoublons;
  apercu: Apercu;
  decisions: Decisions;
  ctx: ContexteFusion;
  tournee: string | null;
  ouvert: boolean;
  selectionne: boolean;
  busy: boolean;
  today: string;
  onBasculer: () => void;
  onSelection: () => void;
  onDecider: (f: (d: Decisions) => Decisions) => void;
  onFusionner: () => void;
}

function CarteGroupe({ groupe: g, apercu: a, decisions: d, ctx, tournee, ouvert, selectionne, busy, today, onBasculer, onSelection, onDecider, onFusionner }: PropsCarte) {
  const [confirmer, setConfirmer] = useState(false);
  const conflits = a.champs.filter((c) => c.options.length > 1 || d.choix[c.champ] === LIBRE);
  return (
    <div className={`form-card card doublons-groupe${ouvert ? ' is-ouvert' : ''}`}>
      <div className="doublons-entete">
        <input type="checkbox" checked={selectionne} disabled={busy} onChange={onSelection} aria-label={`Sélectionner ${titreGroupe(g)}`} />
        <button type="button" className="doublons-titre" onClick={onBasculer} aria-expanded={ouvert}>
          <span className="doublons-nom">{titreGroupe(g)} <span className="doublons-nb">×{g.fiches.length}</span></span>
          <span className="etat-base-ligne">{g.adresse}{tournee ? ` · ${tournee}` : ''}</span>
          <span className="doublons-puces">
            <span className={`doublons-puce is-${g.type}`}>{g.type === 'exact' ? 'Exact' : 'Potentiel'}</span>
            {g.type === 'potentiel' && g.raisons.map((r) => <span key={r} className="doublons-puce">{LIBELLES_RAISONS[r]}</span>)}
            {a.automatique ? <span className="doublons-puce is-ok">Sans conflit</span> : <span className="doublons-puce is-alerte">À valider</span>}
          </span>
        </button>
        <span className="doublons-chevron" aria-hidden="true">{ouvert ? <ChevronDownIcon size={18} /> : <ChevronRightIcon size={18} />}</span>
      </div>

      {ouvert && (
        <>
          <span className="form-card-title">Fiches d’origine</span>
          <div className="doublons-fiches">
            {g.fiches.map((p) => (
              <FicheOrigine
                key={p.id}
                p={p}
                ctx={ctx}
                today={today}
                conservee={a.conserve === p.id}
                exclue={d.exclues.includes(p.id)}
                potentiel={g.type === 'potentiel'}
                onExclure={() => onDecider((x) => ({ ...x, exclues: x.exclues.includes(p.id) ? x.exclues.filter((i) => i !== p.id) : [...x.exclues, p.id] }))}
              />
            ))}
          </div>

          {conflits.length > 0 && <span className="form-card-title">Conflits à trancher</span>}
          {conflits.map((c) => (
            <ChoixChamp key={c.champ} c={c} d={d} onDecider={onDecider} />
          ))}

          <span className="form-card-title">Fiche finale (aperçu)</span>
          <FicheFinale a={a} ctx={ctx} today={today} />
          <label className="field">
            <span className="field-label">Remarque finale (modifiable)</span>
            <textarea
              className="input"
              rows={Math.min(6, Math.max(2, (d.remarque ?? a.remarqueProposee ?? '').split('\n').length))}
              value={d.remarque ?? a.remarqueProposee ?? ''}
              onChange={(e) => {
                const v = e.target.value;
                onDecider((x) => ({ ...x, remarque: v }));
              }}
            />
            <span className={`hint${(d.remarque ?? a.remarqueProposee ?? '').length > MAX_REMARQUE ? ' is-alerte' : ''}`}>
              {(d.remarque ?? a.remarqueProposee ?? '').length} / {MAX_REMARQUE} caractères
            </span>
          </label>

          {a.erreurs.map((e) => <p key={e} className="field-error" role="alert">{e}</p>)}
          {a.aTrancher.length > 0 && (
            <p className="etat-base-ligne is-alerte">À trancher : {a.aTrancher.map((c) => LIBELLES_CHAMPS[c]).join(', ')}.</p>
          )}
          {g.type === 'potentiel' && (
            <p className="hint">Doublon POTENTIEL : vérifiez qu’il s’agit bien de la même personne. Écartez les fiches d’une autre personne.</p>
          )}
          {!confirmer ? (
            <button type="button" className="btn btn-primary btn-block" disabled={busy || !a.finale} onClick={() => setConfirmer(true)}>
              FUSIONNER LES FICHES
            </button>
          ) : (
            <div className="doublons-confirmation" role="group" aria-label="Confirmer la fusion">
              <p className="etat-base-ligne">
                {pluriel(a.fiches.length, 'fiche', 'fiches')} → 1 fiche conservée ; {pluriel(a.retires.length, 'fiche retirée', 'fiches retirées')} (corbeille, annulation possible pendant 30 jours).
              </p>
              <div className="form-actions">
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmer(false)}>ANNULER</button>
                <button type="button" className="btn btn-primary" disabled={busy || !a.finale} onClick={() => { setConfirmer(false); onFusionner(); }}>
                  CONFIRMER LA FUSION
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function lignesFiche(p: Person, ctx: ContexteFusion, today: string): [string, string][] {
  const statut = getReexpeditionStatus(p, today);
  const boite = p.boiteId ? ctx.boites.find((b) => b.id === p.boiteId) : undefined;
  const pos = positionDansPlan(p, ctx.plans);
  const etat = boite ? (boite.etat === 'a-verifier' ? 'à vérifier' : boite.etat === 'confirme' ? 'confirmée' : 'modifiée') : null;
  return [
    ['Nom', p.nom],
    ['Prénom', p.prenom ?? '—'],
    ['Adresse', p.adresse],
    ['Panneau', p.panneau !== null ? String(p.panneau) : '—'],
    ['Colonne', p.colonne !== null ? String(p.colonne) : '—'],
    ['Logement', p.logement ?? '—'],
    ['RFX', p.rfx ? 'Activé' : 'Non'],
    ['Réexpédition', statut === 'aucune' ? 'Non' : statut === 'permanente' ? 'Oui, sans date' : statut === 'expiree' ? 'Expirée' : statut === 'a_venir' ? 'À venir' : 'En cours'],
    ['Dates', formatReexpeditionPeriode(p.reexpeditionDebut, p.reexpeditionFin) ?? '—'],
    ['Remarque', p.remarque ?? '—'],
    ['Boîte physique', p.boiteId ? libelleBoite(boite, ctx.occupants.filter((x) => x.boiteId === p.boiteId).length) : 'Boîte individuelle'],
    ['Plan', pos ? libellePosition(pos).replace(/^Plan : /, '') : 'Non positionnée'],
    ['Vérification', boite ? `Boîte ${etat}${boite.verifieLe ? ` le ${formatCivilDateFr(boite.verifieLe.slice(0, 10))}` : ''}` : '—'],
  ];
}

function FicheOrigine({ p, ctx, today, conservee, exclue, potentiel, onExclure }: { p: Person; ctx: ContexteFusion; today: string; conservee: boolean; exclue: boolean; potentiel: boolean; onExclure: () => void }) {
  return (
    <div className={`doublons-fiche${exclue ? ' is-exclue' : ''}${conservee ? ' is-conservee' : ''}`}>
      <div className="doublons-fiche-tete">
        <strong>{nomComplet(p)}</strong>
        {conservee && <span className="doublons-puce is-ok">Fiche conservée</span>}
        {exclue && <span className="doublons-puce">Écartée</span>}
      </div>
      <dl className="doublons-champs">
        {lignesFiche(p, ctx, today).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {potentiel && (
        <label className="checkbox-row checkbox-row-neutral">
          <input type="checkbox" checked={!exclue} onChange={onExclure} />
          <span>Inclure dans la fusion</span>
        </label>
      )}
    </div>
  );
}

function FicheFinale({ a, ctx, today }: { a: Apercu; ctx: ContexteFusion; today: string }) {
  if (!a.finale) {
    return <p className="etat-base-ligne">Aperçu complet dès que les conflits sont tranchés.</p>;
  }
  const marque: Record<string, CleChamp | 'rfx' | 'remarque'> = {
    Nom: 'identite',
    Prénom: 'identite',
    Adresse: 'adresse',
    Panneau: 'panneau',
    Colonne: 'colonne',
    Logement: 'logement',
    RFX: 'rfx',
    Réexpédition: 'reexpedition',
    Dates: 'reexpedition',
    Remarque: 'remarque',
    'Boîte physique': 'boite',
  };
  return (
    <dl className="doublons-champs doublons-finale">
      {lignesFiche(a.finale, ctx, today)
        .filter(([k]) => k !== 'Vérification')
        .map(([k, v]) => (
          <div key={k} className={a.recuperes.includes(marque[k]) ? 'is-recupere' : ''}>
            <dt>{k}</dt>
            <dd>
              {v}
              {a.recuperes.includes(marque[k]) && <span className="doublons-puce is-recupere">récupéré</span>}
            </dd>
          </div>
        ))}
    </dl>
  );
}

function ChoixChamp({ c, d, onDecider }: { c: ChampFusion; d: Decisions; onDecider: (f: (d: Decisions) => Decisions) => void }) {
  const choix = d.choix[c.champ] ?? c.auto;
  const choisir = (v: string) => onDecider((x) => ({ ...x, choix: { ...x.choix, [c.champ]: v } }));
  const libre = (k: keyof Decisions['libre'], v: string) => onDecider((x) => ({ ...x, libre: { ...x.libre, [k]: v } }));
  const nom = `choix-${c.champ}-${c.options.map((o) => o.cle).join('')}`;
  return (
    <fieldset className={`doublons-choix${choix === null ? ' is-a-trancher' : ''}`}>
      <legend>{LIBELLES_CHAMPS[c.champ]}</legend>
      {c.message && <p className="etat-base-ligne is-alerte">{c.message}</p>}
      {c.options.map((o) => (
        <label key={o.cle} className="checkbox-row checkbox-row-neutral">
          <input type="radio" name={nom} checked={choix === o.cle} onChange={() => choisir(o.cle)} />
          <span>
            {o.libelle} <span className="hint">({pluriel(o.sources.length, 'fiche', 'fiches')})</span>
          </span>
        </label>
      ))}
      {c.libre && (
        <label className="checkbox-row checkbox-row-neutral">
          <input type="radio" name={nom} checked={choix === LIBRE} onChange={() => choisir(LIBRE)} />
          <span>Autre valeur…</span>
        </label>
      )}
      {choix === LIBRE && c.champ === 'identite' && (
        <div className="doublons-libre">
          <input className="input" placeholder="NOM" aria-label="Nom final" value={d.libre.nom ?? ''} onChange={(e) => libre('nom', e.target.value)} />
          <input className="input" placeholder="Prénom" aria-label="Prénom final" value={d.libre.prenom ?? ''} onChange={(e) => libre('prenom', e.target.value)} />
        </div>
      )}
      {choix === LIBRE && (c.champ === 'panneau' || c.champ === 'colonne' || c.champ === 'logement') && (
        <div className="doublons-libre">
          <input className="input" aria-label={`${LIBELLES_CHAMPS[c.champ]} final`} placeholder={c.champ === 'colonne' ? '1 à 16 (vide : aucune)' : 'Vide : aucun'} value={d.libre[c.champ] ?? ''} onChange={(e) => libre(c.champ as 'panneau', e.target.value)} />
        </div>
      )}
      {choix === LIBRE && c.champ === 'reexpedition' && (
        <div className="doublons-libre">
          <input className="input" aria-label="Début de réexpédition" placeholder="Début JJ/MM/AAAA" value={d.libre.debut ?? ''} onChange={(e) => libre('debut', e.target.value)} />
          <input className="input" aria-label="Fin de réexpédition" placeholder="Fin JJ/MM/AAAA" value={d.libre.fin ?? ''} onChange={(e) => libre('fin', e.target.value)} />
          <span className="hint">Deux dates vides : réexpédition sans date.</span>
        </div>
      )}
    </fieldset>
  );
}
