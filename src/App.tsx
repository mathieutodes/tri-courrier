import { useEffect, useState } from 'react';
import SearchPage from './pages/SearchPage';
import DatabasePage from './pages/DatabasePage';
import FichePage from './pages/FichePage';
import AdressesPage from './pages/AdressesPage';
import ControleAdressePage from './pages/ControleAdressePage';
import ExportPage from './pages/ExportPage';
import AjoutRapidePage from './pages/AjoutRapidePage';
import EtatApplication from './components/EtatApplication';
import EcranChoixTournee from './components/EcranChoixTournee';
import EcranVerrouille from './components/EcranVerrouille';
import PorteAdmin from './components/PorteAdmin';
import InvitationRecue from './components/InvitationRecue';
import { useTourneesState } from './db/tourneeStore';
import { useEtatControleur } from './sync/controleur';

/**
 * Routage minimal par hash, compatible GitHub Pages / PWA.
 *
 * Facteurs : `#/` (recherche), `#/fiche/nouvelle` (ajout), `#/ajout-rapide`
 * (ajout rapide d'une adresse entière), `#/fiche/<id>`
 * (modification, par ID STABLE — jamais par nom, correct avec des homonymes).
 * Base de données : `#/base`, sans mot de passe (tournée du téléphone). Les vues
 * ADMIN (`#/admin/<vue>`, `#/database/<vue>`) y demandent la session ADMIN.
 * `#/admin` : ouverture d'une session depuis un téléphone verrouillé ou sans tournée.
 */
type VueAdmin = 'parametres' | 'tournees' | 'anomalies' | 'telephones' | 'envoi';

type Route =
  | { kind: 'search' }
  | { kind: 'adresses' }
  | { kind: 'ajout-rapide' }
  | { kind: 'adresse'; cle: string }
  | { kind: 'exporter'; cle: string | null }
  | { kind: 'fiche'; personId: string | null }
  | { kind: 'base'; admin: boolean; vue?: VueAdmin };

const VUES_ADMIN = new Set<string>(['parametres', 'tournees', 'anomalies', 'telephones', 'envoi']);

function parseRoute(): Route {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash === '/adresses') return { kind: 'adresses' };
  if (hash === '/ajout-rapide') return { kind: 'ajout-rapide' };
  const adresse = /^\/adresse\/(.+)$/.exec(hash);
  if (adresse) return { kind: 'adresse', cle: decodeURIComponent(adresse[1]) };
  const exporter = /^\/exporter(?:\/(.+))?$/.exec(hash);
  if (exporter) return { kind: 'exporter', cle: exporter[1] ? decodeURIComponent(exporter[1]) : null };
  if (hash === '/fiche/nouvelle' || hash === '/database/add') return { kind: 'fiche', personId: null };
  const fiche = /^\/(?:fiche|database\/edit)\/([^/]+)$/.exec(hash);
  if (fiche) return { kind: 'fiche', personId: decodeURIComponent(fiche[1]) };
  const admin = /^\/(admin|database|base)(?:\/([a-z]+))?$/.exec(hash);
  if (admin) {
    const vue = admin[2] === 'partage' ? 'envoi' : admin[2];
    return { kind: 'base', admin: admin[1] === 'admin' || vue !== undefined, vue: vue && VUES_ADMIN.has(vue) ? (vue as VueAdmin) : undefined };
  }
  return { kind: 'search' };
}

export function navigate(route: 'search' | 'database'): void {
  window.location.hash = route === 'search' ? '/' : '/base';
}

/** Fiche « Modifier » d'un destinataire (APPORTER UNE PRÉCISION). */
export function navigateToEditPerson(personId: string): void {
  window.location.hash = `/fiche/${encodeURIComponent(personId)}`;
}

function Contenu({ route }: { route: Route }) {
  const sync = useEtatControleur();
  const tournees = useTourneesState();
  const verrouille = sync.mode !== 'local' && sync.acces !== 'inscrit' && tournees.statut === 'verrouille';
  if (route.kind === 'base') {
    // Les vues ADMIN sont protégées dans la page elle-même.
    if (sync.admin.actif || !(sync.choixTourneeRequis || verrouille)) return <DatabasePage ouvrirVue={route.vue} />;
    if (route.admin) return <PorteAdmin />;
  }
  // Téléphone de facteur sans tournée : aucune donnée avant son choix.
  if (sync.choixTourneeRequis) return <EcranChoixTournee />;
  // Téléphone révoqué (ou non inscrit) dont aucune tournée n'est visible :
  // simple explication, sans aucune saisie demandée au facteur.
  if (verrouille) return <EcranVerrouille />;
  if (route.kind === 'fiche') return <FichePage key={route.personId ?? 'nouvelle'} personId={route.personId} />;
  if (route.kind === 'adresses') return <AdressesPage />;
  if (route.kind === 'ajout-rapide') return <AjoutRapidePage />;
  if (route.kind === 'adresse') return <ControleAdressePage key={route.cle} cle={route.cle} />;
  if (route.kind === 'exporter') return <ExportPage key={route.cle ?? 'tout'} cleInitiale={route.cle} />;
  return <SearchPage />;
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseRoute());

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return (
    <EtatApplication>
      <Contenu route={route} />
      <InvitationRecue />
    </EtatApplication>
  );
}
