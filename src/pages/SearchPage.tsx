import { useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../App';
import { filterByNomPrefix } from '../db/database';
import {
  ensurePersonsLoaded,
  refreshPersons,
  searchPersonsByNom,
  usePersonsState,
} from '../db/personStore';
import { getTourneeActiveSnapshot, useTourneeActive } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import TourneeSelector from '../components/TourneeSelector';
import IndicateurSync from '../components/IndicateurSync';
import { useEtatControleur } from '../sync/controleur';
import type { Person } from '../types/person';
import { normalizeText } from '../utils/normalizeText';
import SearchResultView from '../components/SearchResultView';
import { ChecklistIcon, DocumentIcon, LockIcon, PersonIcon, PlusIcon, SearchIcon } from '../components/icons';
import LogoMarque from '../components/LogoMarque';

type Phase =
  | { kind: 'idle' }
  | { kind: 'none' }
  | { kind: 'list'; results: Person[] }
  | { kind: 'one'; person: Person };

/** Nombre maximum de suggestions affichées d'un coup (sécurité DOM). */
const MAX_SUGGESTIONS = 200;

function fullName(p: Person): string {
  return p.prenom ? `${p.nom} ${p.prenom}` : p.nom;
}

function sortByNom(a: Person, b: Person): number {
  const c = normalizeText(a.nom).localeCompare(normalizeText(b.nom));
  return c !== 0 ? c : normalizeText(a.prenom).localeCompare(normalizeText(b.prenom));
}

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Copie locale (store en mémoire) filtrée localement pour un preshot instantané.
  // Le store est resynchronisé avec IndexedDB à chaque écriture ET à chaque
  // retour sur cette page — voir src/db/personStore.ts.
  // v3 : uniquement si le cache correspond à la tournée ACTIVE affichée —
  // jamais les destinataires d'une autre tournée, même un instant.
  const tourneeActive = useTourneeActive();
  const personsState = usePersonsState();
  const pret =
    personsState.statut === 'pret' &&
    tourneeActive !== null &&
    personsState.tourneeId === tourneeActive.id;
  const allPersons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const inputRef = useRef<HTMLInputElement>(null);
  // Indicateur de synchronisation (hook appelé AVANT tout retour conditionnel).
  const synchronisation = useEtatControleur().mode !== 'local';

  useEffect(() => {
    inputRef.current?.focus();
    ensurePersonsLoaded();
    // Retour sur la page Recherche : on relit IndexedDB pour garantir la fraîcheur
    // même si le composant n'a pas été démonté entre-temps.
    void refreshPersons().catch(() => {});
  }, []);

  /** Preshot : destinataires dont le NOM commence par la saisie (préfixe). */
  const suggestions = useMemo(
    () => filterByNomPrefix(allPersons, query).sort(sortByNom).slice(0, MAX_SUGGESTIONS),
    [query, allPersons],
  );

  async function runSearch() {
    const q = query.trim();
    if (q === '') {
      inputRef.current?.focus();
      return;
    }
    if (!tourneeActive) return;
    const tourneeId = tourneeActive.id;
    setBusy(true);
    setNotice(null);
    try {
      const results = await searchPersonsByNom(tourneeId, q);
      // Tournée changée pendant la recherche : résultat obsolète, ignoré.
      if (getTourneeActiveSnapshot() !== tourneeId) return;
      if (results.length === 0) setPhase({ kind: 'none' });
      else if (results.length === 1) setPhase({ kind: 'one', person: results[0] });
      else setPhase({ kind: 'list', results });
    } catch (e) {
      setNotice(messageErreur(e));
    } finally {
      setBusy(false);
    }
  }

  /** Changement de tournée : la recherche précédente est vidée AVANT. */
  function avantChangementTournee() {
    setQuery('');
    setPhase({ kind: 'idle' });
    setNotice(null);
  }

  function newSearch() {
    setQuery('');
    setPhase({ kind: 'idle' });
    // Laisse React repeindre puis remet le focus (fait apparaître le clavier).
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  if (phase.kind === 'one') {
    return <SearchResultView person={phase.person} onNewSearch={newSearch} />;
  }

  if (phase.kind === 'list') {
    return (
      <div className="screen">
        <header className="appbar">
          <span className="appbar-title">{phase.results.length} résultats</span>
        </header>
        <div className="screen-body">
          <div className="stack">
            {phase.results.map((p) => (
              <button
                key={p.id}
                type="button"
                className="suggestion"
                onClick={() => setPhase({ kind: 'one', person: p })}
              >
                <span className="avatar avatar-blue avatar-sm" aria-hidden="true">
                  <PersonIcon size={17} />
                </span>
                <span className="suggestion-text">
                  <span className="suggestion-name">{fullName(p)}</span>
                  <span className="suggestion-addr">{p.adresse}</span>
                </span>
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-secondary btn-block" onClick={newSearch}>
            NOUVELLE RECHERCHE
          </button>
        </div>
      </div>
    );
  }

  if (phase.kind === 'none') {
    return (
      <div className="screen center-screen">
        <p className="big-note">Aucun destinataire trouvé</p>
        <button type="button" className="btn btn-primary btn-lg btn-block" onClick={newSearch}>
          NOUVELLE RECHERCHE
        </button>
      </div>
    );
  }

  const hasQuery = query.trim() !== '';

  return (
    <div className={`screen home${synchronisation ? ' avec-sync' : ''}`}>
      <div className="home-tournee">
        <TourneeSelector onAvantChangement={avantChangementTournee} onErreur={setNotice} />
      </div>

      {/* Indicateur discret (absent en mode local), à gauche du bouton Base de données. */}
      <div className="home-sync">
        <IndicateurSync />
      </div>

      <button
        type="button"
        className="icon-btn home-db home-admin"
        onClick={() => navigate('admin')}
        aria-label="Administration"
      >
        <LockIcon size={20} />
      </button>

      <button
        type="button"
        className="db-add-btn home-add-btn"
        onClick={() => { window.location.hash = '/fiche/nouvelle'; }}
        aria-label="Ajouter une personne"
      >
        <PlusIcon size={26} />
      </button>

      <div className={`home-inner${hasQuery ? ' home-inner-active' : ''}`}>
        {!hasQuery && <LogoMarque className="home-logo" />}
        <h1 className="home-title">
          TRI <span className="home-title-accent">COURRIER</span>
        </h1>

        <form
          className="search-form"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
        >
          <div className="search-field">
            <span className="search-field-icon">
              <SearchIcon />
            </span>
            <input
              ref={inputRef}
              className="search-input"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              placeholder="Nom du destinataire"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
            RECHERCHER
          </button>
        </form>

        {!hasQuery && (
          <div className="home-modules">
            <button type="button" className="home-module-carte" onClick={() => (window.location.hash = '/adresses')}>
              <span className="home-module-icone" aria-hidden="true">
                <ChecklistIcon size={26} />
              </span>
              <span className="home-module-libelle">VÉRIFICATION ADRESSE</span>
            </button>
            <button type="button" className="home-module-carte" onClick={() => (window.location.hash = '/exporter')}>
              <span className="home-module-icone" aria-hidden="true">
                <DocumentIcon size={26} />
              </span>
              <span className="home-module-libelle">EXPORTER LES LISTES</span>
            </button>
          </div>
        )}

        {notice && (
          <p className="empty-note" role="alert">
            {notice}
          </p>
        )}

        {personsState.statut === 'erreur' && (
          <p className="empty-note" role="alert">
            Les destinataires n’ont pas pu être chargés. Vos données ne sont pas effacées.{' '}
            <button type="button" className="link-btn" onClick={() => void refreshPersons().catch(() => {})}>
              Réessayer
            </button>
          </p>
        )}

        {!hasQuery && pret && allPersons.length === 0 && (
          <p className="empty-note">
            Aucun destinataire dans « {tourneeActive?.nom} » pour le moment.
          </p>
        )}

        {hasQuery && !pret && personsState.statut !== 'erreur' && (
          <p className="empty-note" role="status">
            Chargement des destinataires…
          </p>
        )}

        {hasQuery && pret && (
          <div className="suggestions" role="listbox" aria-label="Suggestions">
            {suggestions.length === 0 ? (
              <p className="empty-note">Aucun nom ne commence par « {query.trim()} »</p>
            ) : (
              suggestions.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected="false"
                  className="suggestion"
                  onClick={() => setPhase({ kind: 'one', person: p })}
                >
                  <span className="avatar avatar-blue avatar-sm" aria-hidden="true">
                    <PersonIcon size={17} />
                  </span>
                  <span className="suggestion-text">
                    <span className="suggestion-name">{fullName(p)}</span>
                    <span className="suggestion-addr">{p.adresse}</span>
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
