import { useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../App';
import {
  addPersonSynced,
  arePersonsLoaded,
  bulkAddPersonsSynced,
  bulkImportPersonsSynced,
  deleteAllPersonsSynced,
  deletePersonSynced,
  ensurePersonsLoaded,
  refreshPersons,
  updatePersonSynced,
  usePersonsState,
} from '../db/personStore';
import { useTourneeActive, useTourneesState } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import TourneeManager from '../components/TourneeManager';
import {
  addRueSynced,
  areRuesLoaded,
  deleteRueSynced,
  ensureRuesLoaded,
  refreshRues,
  updateRueSynced,
  useRues,
} from '../db/rueStore';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { normalizeText } from '../utils/normalizeText';
import { buildAddressOptions, filterPersonsByAddresses } from '../utils/addressFilter';
import {
  buildImportPreview,
  downloadFile,
  personsToCSV,
  personsToJSON,
  timestampedName,
  type ImportPreview,
} from '../services/importExport';
import PersonForm from '../components/PersonForm';
import RueManager from '../components/RueManager';
import AddressFilterModal from '../components/AddressFilterModal';
import { BackIcon, FilterIcon, PersonIcon, PlusIcon, SearchIcon } from '../components/icons';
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
  | { kind: 'add'; tourneeId: string }
  | { kind: 'edit'; tourneeId: string; person: Person; autoFocusRemarque?: boolean }
  | { kind: 'rues' }
  | { kind: 'tournees' }
  | { kind: 'import'; tourneeId: string; preview: ImportPreview };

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
}

export default function DatabasePage({
  editPersonId = null,
  openAdd = false,
  openTournees = false,
}: Props) {
  const personsState = usePersonsState();
  const tourneeActive = useTourneeActive();
  const { tournees } = useTourneesState();
  const tid = tourneeActive?.id ?? '';
  const nomTournee = tourneeActive?.nom ?? '';
  // Jamais les destinataires d'une autre tournée : seulement si le cache
  // correspond bien à la tournée active affichée.
  const pret = personsState.statut === 'pret' && personsState.tourneeId === tid;
  const persons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const rues = useRues();
  const [view, setView] = useState<View>(
    openAdd ? { kind: 'add', tourneeId: tid } : openTournees ? { kind: 'tournees' } : { kind: 'list' },
  );
  // Évite de ré-imposer la vue « Modifier » si l'utilisateur revient ensuite
  // volontairement sur la liste (Retour) : un ID donné n'est consommé qu'UNE
  // SEULE fois.
  const appliedEditPersonId = useRef<string | null>(null);
  const [adminQuery, setAdminQuery] = useState('');
  const [toDelete, setToDelete] = useState<Person | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteAllConfirmed, setDeleteAllConfirmed] = useState(false);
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
    // Consomme le lien profond : l'URL redevient `#/database`, pour qu'un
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

  // En cas d'échec (tournée changée, lecture seule…), le formulaire RESTE
  // ouvert avec la saisie intacte et un message explique pourquoi.
  async function handleAdd(value: PersonInput) {
    if (view.kind !== 'add') return;
    try {
      await addPersonSynced(view.tourneeId, value);
    } catch (e) {
      flash(messageErreur(e));
      return;
    }
    setView({ kind: 'list' });
    flash('Personne ajoutée.');
  }

  async function handleEdit(value: PersonInput) {
    if (view.kind !== 'edit') return;
    try {
      await updatePersonSynced(view.tourneeId, { ...value, id: view.person.id });
    } catch (e) {
      flash(messageErreur(e));
      return;
    }
    setView({ kind: 'list' });
    flash('Modifications enregistrées.');
  }

  async function confirmDelete() {
    if (!toDelete) return;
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
    if (!deleteAllConfirmed) return;
    setDeleteAllBusy(true);
    try {
      // Supprime uniquement les personnes DE LA TOURNÉE ACTIVE ; les rues
      // et les autres tournées ne sont jamais touchées.
      await deleteAllPersonsSynced(tid);
      setDeleteAllOpen(false);
      setDeleteAllConfirmed(false);
      flash(`Tous les destinataires de la tournée « ${nomTournee} » ont été supprimés.`);
    } catch (e) {
      flash(messageErreur(e));
    } finally {
      setDeleteAllBusy(false);
    }
  }

  async function handleFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportBusy(true);
    try {
      // v3 : doublons recherchés dans la tournée active uniquement.
      const preview = await buildImportPreview(file, tid);
      setView({ kind: 'import', tourneeId: tid, preview });
    } catch {
      flash('Impossible de lire ce fichier CSV.');
    } finally {
      setImportBusy(false);
    }
  }

  async function confirmImport() {
    if (view.kind !== 'import') return;
    const { toImport, duplicateCount } = view.preview;
    // Résout / crée automatiquement les rues détectées dans les adresses
    // importées (dédupliquées, jamais de doublon) — voir personStore.ts.
    let ruesCreated: number;
    try {
      ({ ruesCreated } = await bulkImportPersonsSynced(view.tourneeId, toImport));
    } catch (e) {
      flash(messageErreur(e));
      return;
    }
    setView({ kind: 'list' });
    flash(
      `${toImport.length} personne(s) importée(s)` +
        (duplicateCount > 0 ? `, ${duplicateCount} doublon(s) ignoré(s)` : '') +
        (ruesCreated > 0 ? `, ${ruesCreated} nouvelle(s) rue(s) créée(s).` : '.'),
    );
  }

  function exportCSV() {
    downloadFile(timestampedName('tri-courrier', 'csv'), personsToCSV(persons), 'text/csv');
  }

  function exportJSON() {
    downloadFile(
      timestampedName('tri-courrier', 'json'),
      personsToJSON(persons),
      'application/json',
    );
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
          <p className="db-tournee-ligne">
            Tournée{' '}
            <strong className="db-tournee-nom">
              {tournees.find((t) => t.id === view.tourneeId)?.nom ?? ''}
            </strong>
          </p>
          {view.tourneeId !== tid && (
            <p className="field-error" role="alert">
              La tournée active a changé depuis l’ouverture de ce formulaire : il ne peut plus
              être enregistré. Votre saisie reste affichée.
            </p>
          )}
          {message && <div className="toast">{message}</div>}
          <PersonForm
            initial={isEdit ? view.person : undefined}
            // Jamais les rues / adresses d'une autre tournée : si la tournée
            // active a changé, le formulaire ne reçoit plus aucune donnée.
            rues={view.tourneeId === tid ? rues : []}
            persons={view.tourneeId === tid ? persons : []}
            onSubmit={isEdit ? handleEdit : handleAdd}
            onCancel={() => setView({ kind: 'list' })}
            autoFocusRemarque={isEdit && view.autoFocusRemarque === true}
          />
        </div>
      </div>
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
        onBack={() => setView({ kind: 'list' })}
      />
    );
  }

  if (view.kind === 'tournees') {
    return <TourneeManager onBack={() => setView({ kind: 'list' })} />;
  }

  if (view.kind === 'import') {
    const { preview } = view;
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
          <span className="appbar-title">Aperçu de l'import</span>
        </header>
        <div className="screen-body">
          <p className="db-tournee-ligne">
            Tournée de destination{' '}
            <strong className="db-tournee-nom">
              {tournees.find((t) => t.id === view.tourneeId)?.nom ?? ''}
            </strong>
          </p>
          {message && <div className="toast">{message}</div>}
          <ul className="import-summary">
            <li>Personnes détectées : {preview.total}</li>
            <li>Lignes valides : {preview.validCount}</li>
            <li>Lignes invalides : {preview.invalidCount}</li>
            <li>Doublons : {preview.duplicateCount}</li>
          </ul>

          {preview.rows.some((r) => r.status !== 'valid') && (
            <div className="import-rows">
              {preview.rows
                .filter((r) => r.status !== 'valid')
                .map((r) => (
                  <div key={r.line} className={`import-row import-row-${r.status}`}>
                    <span className="import-row-line">Ligne {r.line}</span>{' '}
                    <span>
                      {r.display.nom} {r.display.prenom} — {r.display.adresse}
                    </span>
                    <span className="import-row-tag">
                      {r.status === 'duplicate' ? 'doublon ignoré' : 'invalide'}
                    </span>
                    {r.errors.length > 0 && (
                      <span className="import-row-errors">{r.errors.join(' ')}</span>
                    )}
                  </div>
                ))}
            </div>
          )}

          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setView({ kind: 'list' })}
            >
              ANNULER
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void confirmImport()}
              disabled={preview.toImport.length === 0}
            >
              IMPORTER ({preview.toImport.length})
            </button>
          </div>
        </div>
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
        <span className="appbar-title">Base de données</span>
      </header>

      <div className="screen-body">
        {/* En-tête compact : nombre de destinataires (calculé à partir des
            données déjà chargées, aucun nouveau stockage) + action AJOUTER
            compacte à droite. */}
        <div className="db-header-row">
          <p className="db-subtitle">
            <strong className="db-tournee-nom">{nomTournee}</strong>
            {pret && (
              <>
                {' · '}
                {persons.length} destinataire{persons.length > 1 ? 's' : ''}
              </>
            )}
          </p>
          <button
            type="button"
            className="db-add-btn"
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
                  {p.colonne === null && p.logement !== null && p.logement !== '' && (
                    <span className="logement-badge">Logement {p.logement}</span>
                  )}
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
                    onClick={() => setView({ kind: 'edit', tourneeId: tid, person: p })}
                  >
                    Modifier
                  </button>
                  <button
                    type="button"
                    className="link-btn danger"
                    onClick={() => setToDelete(p)}
                  >
                    Supprimer
                  </button>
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
              Chargement des destinataires…
            </li>
          )}
          {pret && persons.length === 0 && (
            <li className="empty-row">Aucun destinataire dans la tournée « {nomTournee} ».</li>
          )}
          {pret && persons.length > 0 && filtered.length === 0 && (
            <li className="empty-row">Aucune entrée.</li>
          )}
        </ul>

        {/* Outils : rues, import/export, données de démo — regroupés en une
            carte propre plutôt que dispersés en pleine largeur. */}
        <div className="db-tools-card card">
          <span className="form-card-title">Outils</span>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => setView({ kind: 'tournees' })}
          >
            GÉRER LES TOURNÉES ({tournees.length})
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => setView({ kind: 'rues' })}
          >
            GÉRER LES RUES ({rues.length})
          </button>
          <div className="db-tools">
            <label className="btn btn-secondary btn-file">
              IMPORTER
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => void handleFileChosen(e)}
                hidden
              />
            </label>
            <button type="button" className="btn btn-secondary" onClick={exportCSV}>
              EXPORT CSV
            </button>
            <button type="button" className="btn btn-secondary" onClick={exportJSON}>
              EXPORT JSON
            </button>
          </div>
          {importBusy && <p className="hint">Lecture du fichier…</p>}
          {import.meta.env.DEV && (
            <button type="button" className="btn btn-ghost" onClick={() => void loadDemo()}>
              + Données de démonstration (dev)
            </button>
          )}
          <p className="hint">Données stockées uniquement sur cet appareil.</p>
        </div>

        <div className="danger-zone">
          <span className="danger-zone-title">Zone dangereuse</span>
          <p className="hint">
            Supprime définitivement tous les destinataires de la tournée « {nomTournee} ». Les
            rues et les autres tournées ne sont pas concernées.
          </p>
          <button
            type="button"
            className="btn btn-danger btn-block"
            onClick={openDeleteAll}
            disabled={persons.length === 0}
          >
            SUPPRIMER TOUS LES DESTINATAIRES
          </button>
        </div>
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

      {toDelete && (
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
