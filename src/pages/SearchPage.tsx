import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { navigate } from '../App';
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
import AvisTelechargement from '../components/AvisTelechargement';
import { useTourneeTelechargee } from '../sync/controleur';
import { useEtatControleur } from '../sync/controleur';
import type { Person } from '../types/person';
import { effacerConfirmation, lireConfirmation } from '../utils/confirmation';
import { rechercherDestinataires } from '../utils/recherche';
import SearchResultView from '../components/SearchResultView';
import { CarnetIcon, ChecklistIcon, DocumentIcon, EclairIcon, PersonIcon, PlusIcon, SearchIcon } from '../components/icons';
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

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Ex. « Destinataire ajouté à la tournée 21 » (retour du formulaire d'ajout).
  const [confirmation, setConfirmation] = useState<string | null>(lireConfirmation);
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
  // Incrémenté par l'effacement : une recherche encore en cours est ignorée.
  const numeroRecherche = useRef(0);
  // Indicateur de synchronisation (hook appelé AVANT tout retour conditionnel).
  const controleur = useEtatControleur();
  const synchronisation = controleur.mode !== 'local';
  // Tournée pas encore téléchargée : jamais « aucun destinataire ».
  const telechargee = useTourneeTelechargee(tourneeActive?.id);

  useEffect(() => {
    inputRef.current?.focus();
    ensurePersonsLoaded();
    // Retour sur la page Recherche : on relit IndexedDB pour garantir la fraîcheur
    // même si le composant n'a pas été démonté entre-temps.
    void refreshPersons().catch(() => {});
  }, []);

  useEffect(() => {
    effacerConfirmation();
    if (confirmation === null) return;
    const minuterie = setTimeout(() => setConfirmation(null), 6000);
    return () => clearTimeout(minuterie);
  }, [confirmation]);

  /** Preshot : début d'un mot du nom ou du prénom, nom de famille d'abord. */
  const suggestions = useMemo(
    () => rechercherDestinataires(allPersons, query).slice(0, MAX_SUGGESTIONS),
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
    const numero = ++numeroRecherche.current;
    setBusy(true);
    setNotice(null);
    try {
      const results = await searchPersonsByNom(tourneeId, q);
      // Tournée changée pendant la recherche : résultat obsolète, ignoré.
      if (getTourneeActiveSnapshot() !== tourneeId || numero !== numeroRecherche.current) return;
      if (results.length === 0) setPhase({ kind: 'none' });
      else if (results.length === 1) setPhase({ kind: 'one', person: results[0] });
      else setPhase({ kind: 'list', results });
    } catch (e) {
      if (numero === numeroRecherche.current) setNotice(messageErreur(e));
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

  /** Croix du champ : tout effacer, clavier conservé. */
  function effacerRecherche() {
    numeroRecherche.current++;
    setQuery('');
    setPhase({ kind: 'idle' });
    setNotice(null);
    // Immédiat, dans le geste de l'utilisateur : iOS n'ouvre le clavier qu'ainsi.
    inputRef.current?.focus();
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
        {telechargee ? (
          <p className="big-note">Aucun destinataire trouvé</p>
        ) : (
          <AvisTelechargement tourneeId={tourneeActive?.id} nom={tourneeActive?.nom} className="big-note" />
        )}
        <button type="button" className="btn btn-primary btn-lg btn-block" onClick={newSearch}>
          NOUVELLE RECHERCHE
        </button>
      </div>
    );
  }

  const hasQuery = query.trim() !== '';

  return (
    <div className={`screen home${synchronisation ? ' avec-sync' : ''}${controleur.rouleur ? ' avec-rouleur' : ''}`}>
      <div className="home-tournee">
        <TourneeSelector onAvantChangement={avantChangementTournee} onErreur={setNotice} />
        {controleur.rouleur && <span className="mode-rouleur">MODE ROULEUR</span>}
      </div>

      {/* Indicateur discret (absent en mode local), à gauche du bouton Base de données. */}
      <div className="home-sync">
        <IndicateurSync />
      </div>

      <button
        type="button"
        className="icon-btn home-db"
        onClick={() => navigate('database')}
        aria-label="Base de données"
      >
        <CarnetIcon size={20} />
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
              placeholder="Nom ou prénom"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query !== '' && (
              <button
                type="button"
                className="search-clear"
                aria-label="Effacer la recherche"
                // Le champ ne perd pas le focus : le clavier reste ouvert.
                onMouseDown={(e) => e.preventDefault()}
                onClick={effacerRecherche}
              >
                <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                  <circle cx="10" cy="10" r="10" fill="currentColor" />
                  <path d="M6.8 6.8l6.4 6.4M13.2 6.8l-6.4 6.4" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
          <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
            RECHERCHER
          </button>
        </form>

        {!hasQuery && (
          <div className="home-modules">
            {/* Trois pavés identiques (même composant) ; grille de deux colonnes,
                AJOUT RAPIDE sous VÉRIFICATION ADRESSE, emplacement suivant laissé vide. */}
            <PaveAccueil libelle="VÉRIFICATION ADRESSE" icone={<ChecklistIcon size={26} />} route="/adresses" />
            <PaveAccueil libelle="EXPORTER LES LISTES" icone={<DocumentIcon size={26} />} route="/exporter" />
            <PaveAccueil libelle="AJOUT RAPIDE" icone={<EclairIcon size={26} />} route="/ajout-rapide" />
          </div>
        )}

        {confirmation && !hasQuery && (
          <p className="toast" role="status">
            {confirmation}
          </p>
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

        <AvisTelechargement tourneeId={tourneeActive?.id} nom={tourneeActive?.nom} />

        {!hasQuery && pret && telechargee && allPersons.length === 0 && (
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
              telechargee && <p className="empty-note">Aucun nom ou prénom ne commence par « {query.trim()} »</p>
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

/** Pavé de fonction de l'accueil : apparence commune à tous les pavés. */
function PaveAccueil({ libelle, icone, route }: { libelle: string; icone: ReactNode; route: string }) {
  return (
    <button type="button" className="home-module-carte" onClick={() => (window.location.hash = route)}>
      <span className="home-module-icone" aria-hidden="true">
        {icone}
      </span>
      <span className="home-module-libelle">{libelle}</span>
    </button>
  );
}
