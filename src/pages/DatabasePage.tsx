import { useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../App';
import {
  arePersonsLoaded,
  bulkAddPersonsSynced,
  deleteAllPersonsSynced,
  deletePersonSynced,
  ensurePersonsLoaded,
  refreshPersons,
  usePersonsState,
} from '../db/personStore';
import { useTourneeActive, useTourneesState } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import TourneeManager from '../components/TourneeManager';
import EnvoiDonneesTelephone from '../components/EnvoiDonneesTelephone';
import AnomaliesSync from '../components/AnomaliesSync';
import TelephonesAdmin from '../components/TelephonesAdmin';
import { BandeauAdmin, DemandeAdmin } from '../components/PorteAdmin';
import TourneeSelector from '../components/TourneeSelector';
import { estTelechargee, synchroniserMaintenant, useEtatControleur } from '../sync/controleur';
import { LIBELLES, statutAffiche } from '../sync/libellesSync';
import {
  addRueSynced,
  areRuesLoaded,
  deleteRueSynced,
  ensureRuesLoaded,
  refreshRues,
  updateRueSynced,
  useRues,
} from '../db/rueStore';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import { normalizeText } from '../utils/normalizeText';
import { buildAddressOptions, filterPersonsByAddresses } from '../utils/addressFilter';
import { exporterTourneeCSV, exporterTourneeJSON } from '../services/exports';
import ImportView, { FORMATS_IMPORT } from '../components/ImportView';
import SearchResultView from '../components/SearchResultView';
import SauvegardeRestauration from '../components/SauvegardeRestauration';
import FormulaireDestinataire from '../components/FormulaireDestinataire';
import RueManager from '../components/RueManager';
import GestionDoublons from '../doublons/GestionDoublons';
import AddressFilterModal from '../components/AddressFilterModal';
import {
  ArchiveIcon,
  BackIcon,
  ChevronRightIcon,
  ExportIcon,
  FilterIcon,
  GearIcon,
  ImportIcon,
  LockIcon,
  PersonIcon,
  PhoneIcon,
  PlusIcon,
  RouteIcon,
  SearchIcon,
  SendIcon,
  StreetIcon,
  SyncIcon,
  TrashIcon,
  WarningIcon,
} from '../components/icons';
import { DEMO_PERSONS } from '../services/demoData';
import { isReexpeditionActive } from '../utils/reexpedition';
import { useToday } from '../utils/useToday';

/**
 * v3 : chaque vue qui prépare une écriture MÉMORISE sa tournée à
 * l'ouverture (`tourneeId`). L'écriture est faite pour CETTE tournée et
 * refusée (sans rien perdre de la saisie) si la tournée active a changé.
 */
type View =
  | { kind: 'list' }
  // Réglages ADMIN (outils, équipe, zone de danger, session) : page dédiée,
  // la liste (tournée, recherche, filtres) est conservée au retour.
  | { kind: 'parametres' }
  | { kind: 'add'; tourneeId: string }
  | { kind: 'edit'; tourneeId: string; person: Person; autoFocusRemarque?: boolean }
  | { kind: 'rues' }
  | { kind: 'tournees' }
  | { kind: 'envoi' }
  | { kind: 'anomalies' }
  | { kind: 'telephones' }
  | { kind: 'fiche'; tourneeId: string; person: Person }
  | { kind: 'sauvegarde' }
  | { kind: 'doublons' }
  // L'import choisit lui-même sa tournée de destination (voir ImportView).
  | { kind: 'import'; fichiers: File[] };

interface LigneReglageProps {
  icone: React.ReactNode;
  libelle: string;
  detail?: string;
  /** Texte d'action affiché à la place du chevron (ex. « Synchroniser »). */
  action?: string;
  danger?: boolean;
  desactive?: boolean;
  onClick: () => void;
}

/** Ligne de réglage façon iOS : pictogramme, libellé, détail, chevron. */
function LigneReglage({ icone, libelle, detail, action, danger, desactive, onClick }: LigneReglageProps) {
  return (
    <button
      type="button"
      className={`reglages-ligne${danger ? ' is-danger' : ''}`}
      onClick={onClick}
      disabled={desactive}
    >
      <span className="reglages-icone" aria-hidden="true">
        {icone}
      </span>
      <span className="reglages-libelle">{libelle}</span>
      {detail && <span className="reglages-detail">{detail}</span>}
      {action ? (
        <span className="reglages-action">{action}</span>
      ) : (
        <span className="reglages-chevron" aria-hidden="true">
          <ChevronRightIcon size={16} />
        </span>
      )}
    </button>
  );
}

function fullName(p: Person): string {
  return p.prenom ? `${p.nom} ${p.prenom}` : p.nom;
}

interface Props {
  /**
   * ID d'un destinataire à ouvrir DIRECTEMENT en mode modification (venant du
   * bouton « APPORTER UNE PRÉCISION » de l'écran résultat) — voir `App.tsx`.
   * `null`/`undefined` : ouverture normale sur la liste.
   */
  editPersonId?: string | null;
  openAdd?: boolean;
  /** Ouvre directement « Gérer les tournées » (bandeau lecture seule). */
  openTournees?: boolean;
  /** Ouverture directe d'une vue ADMIN (indicateur de l'accueil, adresse). */
  ouvrirVue?: 'parametres' | 'tournees' | 'anomalies' | 'telephones' | 'envoi';
}

export default function DatabasePage({
  editPersonId = null,
  openAdd = false,
  openTournees = false,
  ouvrirVue,
}: Props) {
  const sync = useEtatControleur();
  const anomaliesSync = sync.sync.conflitsNonLus + Object.keys(sync.sync.confirmations).length;
  const personsState = usePersonsState();
  const tourneeActive = useTourneeActive();
  const { tournees } = useTourneesState();
  const tid = tourneeActive?.id ?? '';
  const nomTournee = tourneeActive?.nom ?? '';
  // Jamais les destinataires d'une autre tournée : seulement si le cache
  // correspond bien à la tournée active affichée.
  const admin = sync.admin.actif;
  // Téléphone de facteur : SA tournée, et rien tant qu'elle n'est pas établie
  // (fin de session ADMIN, éventuellement hors connexion).
  const facteurRelie = sync.mode !== 'local' && sync.acces === 'inscrit' && sync.relie && !admin;
  // ROULEUR : toutes les tournées (périmètre décidé par le serveur).
  const perimetreSur =
    !sync.perimetreEnCours && (!facteurRelie || sync.rouleur || (sync.tourneeFixe !== null && sync.tourneeFixe === tid));
  const telechargee = estTelechargee(sync, tid);
  const pret = perimetreSur && personsState.statut === 'pret' && personsState.tourneeId === tid;
  const persons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const rues = useRues();
  const [toDelete, setToDelete] = useState<Person | null>(null);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteAllConfirmed, setDeleteAllConfirmed] = useState(false);
  const [vueDemandee, setView] = useState<View>(
    openAdd
      ? { kind: 'add', tourneeId: tid }
      : openTournees
        ? { kind: 'tournees' }
        : ouvrirVue
          ? { kind: ouvrirVue }
          : { kind: 'list' },
  );
  const vueFacteur =
    vueDemandee.kind === 'list' || vueDemandee.kind === 'add' || vueDemandee.kind === 'edit' || vueDemandee.kind === 'fiche';
  // Toute autre vue est réservée à l'ADMIN : sans session, la liste reste
  // affichée et le mot de passe est demandé par-dessus.
  const sessionRequise = !vueFacteur && !admin;
  // Session terminée : aucune confirmation de suppression ne survit.
  if (!admin && (deleteAllOpen || toDelete)) {
    setDeleteAllOpen(false);
    setDeleteAllConfirmed(false);
    setToDelete(null);
  }
  if (!perimetreSur && vueFacteur && vueDemandee.kind !== 'list') setView({ kind: 'list' });
  const view: View = sessionRequise || (vueFacteur && !perimetreSur) ? { kind: 'list' } : vueDemandee;

  // Lien « Voir les détails » (bandeau lecture seule) vers #/database/tournees
  // alors que cette page est DÉJÀ affichée : le composant n'est pas recréé,
  // l'état initial ci-dessus ne suffit pas. On réagit donc au passage de
  // `openTournees` à vrai (ajustement d'état pendant le rendu, motif
  // recommandé par React), puis on consomme le lien pour qu'un nouveau clic
  // change à nouveau l'adresse.
  const lien = openTournees ? 'tournees' : (ouvrirVue ?? null);
  const [lienPrecedent, setLienPrecedent] = useState(lien);
  if (lien !== lienPrecedent) {
    setLienPrecedent(lien);
    if (lien) setView({ kind: lien });
  }
  useEffect(() => {
    if (lien) navigate('database');
  }, [lien]);
  // Évite de ré-imposer la vue « Modifier » si l'utilisateur revient ensuite
  // volontairement sur la liste (Retour) : un ID donné n'est consommé qu'UNE
  // SEULE fois.
  const appliedEditPersonId = useRef<string | null>(null);
  const [adminQuery, setAdminQuery] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [deleteAllBusy, setDeleteAllBusy] = useState(false);
  const [addressFilterOpen, setAddressFilterOpen] = useState(false);
  const [selectedAddresses, setSelectedAddresses] = useState<Set<string>>(new Set());
  // Badge RÉEXPÉDITION de la liste : mêmes règles que l'écran résultat (V2).
  const today = useToday();
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ensurePersonsLoaded();
    ensureRuesLoaded();
    void refreshPersons();
    void refreshRues();
  }, []);

  // Ouverture directe de la fiche « Modifier » pour `editPersonId` (bouton
  // « APPORTER UNE PRÉCISION »). On attend que le premier chargement depuis
  // IndexedDB soit terminé — pour LES DEUX stores, personnes ET RUES — avant
  // de faire quoi que ce soit.
  //
  // Pourquoi les rues aussi : si on ouvrait `PersonForm` alors que le store
  // des rues n'a pas encore fini son premier chargement (`rues` encore `[]`
  // à ce moment précis), `PersonForm` résout son état initial UNE SEULE FOIS
  // au montage (`useState(() => toRawForm(initial, rues))`) — avec cette
  // liste de rues vide, `toRawForm` ne peut jamais retrouver `person.rueId`
  // dedans et initialise le select sur « — Choisir une rue — » (rueId '').
  // La vraie liste arrive bien plus tard, mais l'état du formulaire ne se
  // corrige pas tout seul : la rue semble alors avoir disparu, alors que la
  // donnée en base est parfaitement intacte. Comme les deux stores sont des
  // caches en mémoire déjà chauds dès qu'ils ont servi une fois dans la
  // session, ce n'est PAS systématique — d'où un bug intermittent, qui ne
  // se produit que si aucune page n'a encore déclenché le chargement des
  // rues (ex. arrivée directe recherche -> résultat -> APPORTER UNE
  // PRÉCISION, sans être jamais passé par la Base de données).
  //
  // Une fois l'ID appliqué une fois, on ne le réévalue plus (voir
  // `appliedEditPersonId`) : l'utilisateur reste libre de revenir ensuite
  // sur la liste sans être renvoyé de force sur cette fiche.
  useEffect(() => {
    if (!editPersonId) return;
    if (appliedEditPersonId.current === editPersonId) return;
    if (!arePersonsLoaded() || !areRuesLoaded()) return;
    appliedEditPersonId.current = editPersonId;
    const person = persons.find((p) => p.id === editPersonId);
    if (person) {
      setView({ kind: 'edit', tourneeId: tid, person, autoFocusRemarque: true });
    }
    // Consomme le lien profond : l'URL redevient `#/base`, pour qu'un
    // rechargement ultérieur ne rouvre pas cette fiche indéfiniment.
    navigate('database');
  }, [editPersonId, persons, rues, tid]);

  // Filtre par ADRESSE COMPLÈTE (page Base de données uniquement) : source =
  // person.adresse, jamais le store `rues`. Recalculé à chaque changement de
  // `persons`, donc toujours à jour après import / ajout / modification /
  // suppression, sans rechargement de page.
  const addressOptions = useMemo(() => buildAddressOptions(persons), [persons]);

  // Si une adresse sélectionnée disparaît complètement de la base (toutes ses
  // personnes supprimées/modifiées), on nettoie automatiquement la sélection
  // pour éviter un filtre fantôme.
  useEffect(() => {
    setSelectedAddresses((prev) => {
      if (prev.size === 0) return prev;
      const validKeys = new Set(addressOptions.map((o) => o.key));
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (validKeys.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [addressOptions]);

  const filtered = useMemo(() => {
    const q = normalizeText(adminQuery);
    const byAddress = filterPersonsByAddresses(persons, selectedAddresses);
    const list = [...byAddress].sort((a, b) => {
      const c = normalizeText(a.nom).localeCompare(normalizeText(b.nom));
      return c !== 0 ? c : normalizeText(a.prenom).localeCompare(normalizeText(b.prenom));
    });
    if (q === '') return list;
    return list.filter(
      (p) =>
        normalizeText(p.nom).includes(q) ||
        normalizeText(p.prenom).includes(q) ||
        normalizeText(p.adresse).includes(q),
    );
  }, [persons, adminQuery, selectedAddresses]);

  const addressFilterLabel =
    selectedAddresses.size === 0
      ? 'FILTRER PAR ADRESSE'
      : selectedAddresses.size === 1
        ? 'ADRESSE · 1 SÉLECTIONNÉE'
        : `ADRESSES · ${selectedAddresses.size} SÉLECTIONNÉES`;

  function flash(text: string) {
    setMessage(text);
    window.setTimeout(() => setMessage(null), 3500);
  }

  async function confirmDelete() {
    if (!toDelete || !admin) return;
    try {
      await deletePersonSynced(tid, toDelete.id);
      flash('Personne supprimée.');
    } catch (e) {
      flash(messageErreur(e));
    }
    setToDelete(null);
  }

  function openDeleteAll() {
    setDeleteAllConfirmed(false);
    setDeleteAllOpen(true);
  }

  function cancelDeleteAll() {
    setDeleteAllOpen(false);
    setDeleteAllConfirmed(false);
  }

  async function confirmDeleteAll() {
    if (!deleteAllConfirmed || !admin) return;
    setDeleteAllBusy(true);
    try {
      // Supprime uniquement les personnes DE LA TOURNÉE ACTIVE ; les rues
      // et les autres tournées ne sont jamais touchées.
      await deleteAllPersonsSynced(tid);
      setDeleteAllOpen(false);
      setDeleteAllConfirmed(false);
      // Retour à la liste : le résultat (tournée vide) est visible aussitôt.
      setView({ kind: 'list' });
      flash(`Tous les destinataires de la tournée « ${nomTournee} » ont été supprimés.`);
    } catch (e) {
      flash(messageErreur(e));
    } finally {
      setDeleteAllBusy(false);
    }
  }

  /** Lecture, contrôle et destination : traités dans l'écran d'aperçu. */
  function handleFilesChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const fichiers = [...(e.target.files ?? [])];
    e.target.value = '';
    if (fichiers.length > 0) setView({ kind: 'import', fichiers });
  }

  // Exports de la tournée ACTIVE, relus dans IndexedDB (nom de tournée et
  // date dans le nom du fichier).
  async function exportCSV() {
    if (!tourneeActive) return;
    try {
      await exporterTourneeCSV(tourneeActive);
    } catch (e) {
      flash(messageErreur(e));
    }
  }

  async function exportJSON() {
    if (!tourneeActive) return;
    try {
      await exporterTourneeJSON(tourneeActive);
    } catch (e) {
      flash(messageErreur(e));
    }
  }

  async function loadDemo() {
    try {
      await bulkAddPersonsSynced(tid, DEMO_PERSONS);
      flash('Données de démonstration ajoutées.');
    } catch (e) {
      flash(messageErreur(e));
    }
  }

  // ---- Rendus ----

  if (view.kind === 'add' || view.kind === 'edit') {
    const isEdit = view.kind === 'edit';
    return (
      <div className="screen">
        <header className="appbar">
          <button
            type="button"
            className="appbar-back"
            onClick={() => setView({ kind: 'list' })}
          >
            <BackIcon size={20} />
            <span>Retour</span>
          </button>
          <span className="appbar-title">
            {isEdit ? 'Modifier une personne' : 'Ajouter une personne'}
          </span>
        </header>
        <div className="screen-body">
          {/* La tournée de CE formulaire (mémorisée à son ouverture). */}
          {isEdit && (
            <p className="db-tournee-ligne">
              Tournée{' '}
              <strong className="db-tournee-nom">
                {tournees.find((t) => t.id === view.tourneeId)?.nom ?? ''}
              </strong>
            </p>
          )}
          {message && <div className="toast">{message}</div>}
          {/* En cas d'échec (tournée changée, lecture seule…), le formulaire
              RESTE ouvert avec la saisie intacte et un message explicatif. */}
          <FormulaireDestinataire
            tourneeId={view.tourneeId}
            person={isEdit ? view.person : undefined}
            rues={rues}
            persons={persons}
            autoFocusRemarque={isEdit && view.autoFocusRemarque === true}
            onErreur={(texte) => (texte ? flash(texte) : setMessage(null))}
            onEnregistre={(texte) => {
              setView({ kind: 'list' });
              flash(texte);
            }}
            onCancel={() => setView({ kind: 'list' })}
          />
        </div>
      </div>
    );
  }

  if (view.kind === 'fiche') {
    // Version la plus récente (synchronisée pendant la consultation).
    const person = persons.find((p) => p.id === view.person.id) ?? view.person;
    return (
      <SearchResultView
        person={person}
        onNewSearch={() => navigate('search')}
        depuisListe={{
          onRetour: () => setView({ kind: 'list' }),
          onModifier: () => setView({ kind: 'edit', tourneeId: view.tourneeId, person, autoFocusRemarque: true }),
        }}
      />
    );
  }

  if (view.kind === 'rues') {
    return (
      <RueManager
        rues={rues}
        nomTournee={nomTournee}
        onAdd={async (nom) => {
          await addRueSynced(tid, nom);
        }}
        onUpdate={(rue: Rue) => updateRueSynced(tid, rue)}
        onDelete={(id) => deleteRueSynced(tid, id)}
        onBack={() => setView({ kind: 'parametres' })}
      />
    );
  }

  if (view.kind === 'tournees') {
    return (
      <TourneeManager onBack={() => setView({ kind: 'parametres' })} />
    );
  }

  if (view.kind === 'envoi') {
    return <EnvoiDonneesTelephone onBack={() => setView({ kind: 'parametres' })} />;
  }

  if (view.kind === 'telephones') {
    return <TelephonesAdmin onBack={() => setView({ kind: 'parametres' })} />;
  }

  if (view.kind === 'doublons') {
    return <GestionDoublons onBack={() => setView({ kind: 'parametres' })} />;
  }

  if (view.kind === 'anomalies') {
    return <AnomaliesSync onBack={() => setView({ kind: 'parametres' })} />;
  }

  if (view.kind === 'sauvegarde') {
    return (
      <SauvegardeRestauration
        onBack={() => setView({ kind: 'parametres' })}
        onRestaure={(texte) => {
          setView({ kind: 'list' });
          flash(texte);
        }}
      />
    );
  }

  if (view.kind === 'import') {
    return (
      <ImportView
        fichiersInitiaux={view.fichiers}
        onAnnuler={() => setView({ kind: 'parametres' })}
        onTermine={() => setView({ kind: 'list' })}
      />
    );
  }

  if (view.kind === 'parametres') {
    const statut = statutAffiche(sync);
    return (
      <div className="screen">
        <header className="appbar">
          <button type="button" className="appbar-back" onClick={() => setView({ kind: 'list' })}>
            <BackIcon size={20} />
            <span>Destinataires</span>
          </button>
          <span className="appbar-title">Paramètres</span>
        </header>

        <div className="screen-body reglages">
          {message && <div className="toast">{message}</div>}

          <section className="reglages-section">
            <h2 className="reglages-titre">Gestion des données</h2>
            <div className="reglages-groupe">
              <LigneReglage icone={<RouteIcon size={18} />} libelle="Gérer les tournées" detail={String(tournees.length)} onClick={() => setView({ kind: 'tournees' })} />
              <LigneReglage icone={<StreetIcon size={18} />} libelle="Gérer les rues" detail={`${rues.length} · ${nomTournee}`} onClick={() => setView({ kind: 'rues' })} />
              <LigneReglage
                icone={<ImportIcon size={18} />}
                libelle="Importer (Excel, CSV, JSON)"
                onClick={() => fileInputRef.current?.click()}
              />
              <LigneReglage icone={<ExportIcon size={18} />} libelle="Exporter en CSV" detail={nomTournee} onClick={() => void exportCSV()} />
              <LigneReglage icone={<ExportIcon size={18} />} libelle="Exporter en JSON" detail={nomTournee} onClick={() => void exportJSON()} />
              <LigneReglage icone={<ArchiveIcon size={18} />} libelle="Sauvegardes et restaurations" onClick={() => setView({ kind: 'sauvegarde' })} />
              <LigneReglage icone={<PersonIcon size={18} />} libelle="Gérer les doublons" onClick={() => setView({ kind: 'doublons' })} />
              {import.meta.env.DEV && (
                <LigneReglage icone={<PlusIcon size={18} />} libelle="Données de démonstration (dev)" onClick={() => void loadDemo()} />
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={FORMATS_IMPORT}
              multiple
              onChange={handleFilesChosen}
              hidden
            />
            <p className="reglages-note">
              Les exports concernent la tournée « {nomTournee} ». L’import demande la tournée de
              destination.
            </p>
          </section>

          <section className="reglages-section">
            <h2 className="reglages-titre">Équipe et synchronisation</h2>
            <div className="reglages-groupe">
              <LigneReglage icone={<PhoneIcon size={18} />} libelle="Téléphones et alertes" onClick={() => setView({ kind: 'telephones' })} />
              {sync.mode !== 'local' && (
                <LigneReglage
                  icone={<SyncIcon size={18} />}
                  libelle="État de la synchronisation"
                  detail={LIBELLES[statut]}
                  action="Synchroniser"
                  onClick={() => void synchroniserMaintenant()}
                />
              )}
              {sync.mode !== 'local' && (
                <LigneReglage
                  icone={<WarningIcon size={18} />}
                  libelle="Anomalies et historique des conflits"
                  detail={anomaliesSync > 0 ? String(anomaliesSync) : undefined}
                  onClick={() => setView({ kind: 'anomalies' })}
                />
              )}
              {sync.mode !== 'local' && sync.relie && sync.donneesNonEnvoyees.length > 0 && (
                <LigneReglage icone={<SendIcon size={18} />} libelle="Envoyer au serveur les données de ce téléphone" onClick={() => setView({ kind: 'envoi' })} />
              )}
            </div>
            <p className="reglages-note">
              {sync.mode === 'local'
                ? 'Données stockées uniquement sur cet appareil.'
                : 'Toutes les tournées sont communes à l’équipe et synchronisées automatiquement.'}
            </p>
          </section>

          <section className="reglages-section">
            <h2 className="reglages-titre">Zone de danger</h2>
            <div className="reglages-groupe">
              <LigneReglage
                icone={<TrashIcon size={18} />}
                libelle="Supprimer tous les destinataires"
                detail={nomTournee}
                danger
                desactive={persons.length === 0}
                onClick={openDeleteAll}
              />
            </div>
            <p className="reglages-note">
              Supprime définitivement tous les destinataires de la tournée « {nomTournee} ». Les rues
              et les autres tournées ne sont pas concernées.
            </p>
          </section>

          <section className="reglages-section">
            <h2 className="reglages-titre">Session administrateur</h2>
            <div className="reglages-groupe reglages-groupe-texte">
              <span className="reglages-icone" aria-hidden="true">
                <LockIcon size={18} />
              </span>
              <BandeauAdmin onDeconnexion={() => setView({ kind: 'list' })} />
            </div>
          </section>
        </div>
      {deleteAllOpen && (
        <div className="modal-backdrop" onClick={cancelDeleteAll}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              Supprimer tous les destinataires de la tournée « {nomTournee} » ?
            </p>
            <p className="hint">
              Cette action supprimera définitivement les {persons.length} destinataire
              {persons.length > 1 ? 's' : ''} de la tournée « {nomTournee} ». Les rues et les
              autres tournées seront conservées. Cette action est irréversible.
            </p>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={deleteAllConfirmed}
                onChange={(e) => setDeleteAllConfirmed(e.target.checked)}
              />
              <span>
                Je confirme vouloir supprimer tous les destinataires de la tournée « {nomTournee} »
              </span>
            </label>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" onClick={cancelDeleteAll}>
                ANNULER
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={!deleteAllConfirmed || deleteAllBusy}
                onClick={() => void confirmDeleteAll()}
              >
                SUPPRIMER DÉFINITIVEMENT
              </button>
            </div>
          </div>
        </div>
      )}

      </div>
    );
  }

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={() => navigate('search')}>
          <BackIcon size={20} />
          <span>Recherche</span>
        </button>
        <span className="appbar-title">BASE DE DONNÉES</span>
        {/* Roue dentée : barre supérieure collante, donc toujours accessible
            même en faisant défiler une très longue liste. */}
        <button
          type="button"
          className="icon-btn appbar-action"
          aria-label="Paramètres"
          onClick={() => setView({ kind: 'parametres' })}
        >
          <GearIcon size={20} />
        </button>
      </header>

      <div className="screen-body">
        {/* Tournée (sélecteur), nombre de destinataires, action AJOUTER. */}
        <div className="db-header-row">
          <div className="db-header-tournee">
            <TourneeSelector onErreur={flash} />
            {pret && (
              <p className="db-subtitle">
                {persons.length} destinataire{persons.length > 1 ? 's' : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            className="db-add-btn"
            disabled={!perimetreSur}
            onClick={() => setView({ kind: 'add', tourneeId: tid })}
            aria-label="Ajouter une personne"
          >
            <PlusIcon size={20} />
          </button>
        </div>

        {message && <div className="toast">{message}</div>}

        <div className="db-search">
          <span className="section-label">Rechercher</span>
          <div className="search-field">
            <span className="search-field-icon">
              <SearchIcon size={20} />
            </span>
            <input
              className="search-input"
              type="text"
              placeholder="Rechercher nom, prénom, adresse…"
              value={adminQuery}
              onChange={(e) => setAdminQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={`btn btn-secondary btn-block filter-btn${
              selectedAddresses.size > 0 ? ' active' : ''
            }`}
            onClick={() => setAddressFilterOpen(true)}
          >
            <FilterIcon size={16} />
            {addressFilterLabel}
          </button>
        </div>

        <ul className="card-list">
          {filtered.map((p) => {
            return (
              <li key={p.id} className="card-row">
                <div className="card-row-top">
                  <span className="avatar avatar-blue avatar-sm card-avatar" aria-hidden="true">
                    <PersonIcon size={16} />
                  </span>
                  <div className="card-main">
                    <span className="card-title">{fullName(p)}</span>
                    <span className="card-sub">{p.adresse}</span>
                  </div>
                </div>
                <span className="card-meta">
                  {p.panneau !== null && (
                    <span className="panneau-badge">Panneau {p.panneau}</span>
                  )}
                  {/* Palette bleue uniforme : la colonne n'a plus de couleur
                      dédiée par numéro (16 codes couleurs supprimés — voir
                      design system), même badge que PANNEAU/LOGEMENT. */}
                  {p.colonne !== null && (
                    <span className="colonne-badge">Colonne {p.colonne}</span>
                  )}
                  {p.logement !== null && p.logement !== '' && (
                    <span className="logement-badge">Logement {p.logement}</span>
                  )}
                  {p.rfx === true && <span className="logement-badge">RFX</span>}
                  {isReexpeditionActive(p, today) && (
                    <span className="reexpedition-badge">RÉEXPÉDITION</span>
                  )}
                  {p.remarque !== null && p.remarque !== '' && (
                    <span className="remarque-badge">REMARQUE</span>
                  )}
                </span>
                <div className="row-actions">
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setView({ kind: 'fiche', tourneeId: tid, person: p })}
                  >
                    Consulter
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setView({ kind: 'edit', tourneeId: tid, person: p })}
                  >
                    Modifier
                  </button>
                  {admin && (
                    <button
                      type="button"
                      className="link-btn danger"
                      onClick={() => setToDelete(p)}
                    >
                      Supprimer
                    </button>
                  )}
                </div>
              </li>
            );
          })}
          {/* Trois états distincts : jamais une liste vide présentée comme
              valide pendant un chargement ou après une erreur. */}
          {personsState.statut === 'erreur' && (
            <li className="empty-row" role="alert">
              Les destinataires n’ont pas pu être chargés. Vos données ne sont pas effacées.{' '}
              <button type="button" className="link-btn" onClick={() => void refreshPersons().catch(() => {})}>
                Réessayer
              </button>
            </li>
          )}
          {personsState.statut !== 'erreur' && !pret && (
            <li className="empty-row" role="status">
              {facteurRelie && !sync.perimetreEnCours && sync.tourneeFixe === null && !sync.rouleur
                ? 'La tournée de ce téléphone doit être confirmée par le serveur : connectez-vous à Internet.'
                : 'Chargement des destinataires…'}
            </li>
          )}
          {pret && !telechargee && (
            <li className="empty-row avis-telechargement" role="status">
              {sync.sync.statut === 'hors-connexion'
                ? `La tournée « ${nomTournee} » n’est pas encore téléchargée sur ce téléphone : connectez-vous à Internet pour la recevoir.`
                : `La tournée « ${nomTournee} » est en cours de téléchargement : la liste n’est pas encore complète.`}
            </li>
          )}
          {pret && telechargee && persons.length === 0 && (
            <li className="empty-row">Aucun destinataire dans la tournée « {nomTournee} ».</li>
          )}
          {pret && persons.length > 0 && filtered.length === 0 && (
            <li className="empty-row">Aucune entrée.</li>
          )}
        </ul>

      </div>

      {sessionRequise && <DemandeAdmin onAnnuler={() => setView({ kind: 'list' })} />}

      {admin && toDelete && (
        <div className="modal-backdrop" onClick={() => setToDelete(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">Supprimer {fullName(toDelete)} ?</p>
            <p className="hint">Tournée « {nomTournee} ».</p>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setToDelete(null)}
              >
                ANNULER
              </button>
              <button type="button" className="btn btn-danger" onClick={() => void confirmDelete()}>
                SUPPRIMER
              </button>
            </div>
          </div>
        </div>
      )}

      {addressFilterOpen && (
        <AddressFilterModal
          options={addressOptions}
          selected={selectedAddresses}
          onApply={setSelectedAddresses}
          onClose={() => setAddressFilterOpen(false)}
        />
      )}
    </div>
  );
}
