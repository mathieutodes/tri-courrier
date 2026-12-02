import { useEffect, useState } from 'react';
import SearchPage from './pages/SearchPage';
import DatabasePage from './pages/DatabasePage';
import FichePage from './pages/FichePage';
import AdressesPage from './pages/AdressesPage';
import ControleAdressePage from './pages/ControleAdressePage';
import ExportPage from './pages/ExportPage';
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
 * Facteurs : `#/` (recherche), `#/fiche/nouvelle` (ajout), `#/fiche/<id>`
 * (modification, par ID STABLE — jamais par nom, correct avec des homonymes).
 * Administration : `#/admin` (et `#/admin/<vue>`), derrière la porte ADMIN.
 * Les anciennes adresses `#/database…` mènent à l'ADMIN.
 */
type VueAdmin = 'parametres' | 'tournees' | 'anomalies' | 'telephones' | 'envoi';

type Route =
  | { kind: 'search' }
  | { kind: 'adresses' }
  | { kind: 'adresse'; cle: string }
  | { kind: 'exporter'; cle: string | null }
  | { kind: 'fiche'; personId: string | null }
  | { kind: 'admin'; vue?: VueAdmin };

const VUES_ADMIN = new Set<string>(['parametres', 'tournees', 'anomalies', 'telephones', 'envoi']);

function parseRoute(): Route {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash === '/adresses') return { kind: 'adresses' };
  const adresse = /^\/adresse\/(.+)$/.exec(hash);
  if (adresse) return { kind: 'adresse', cle: decodeURIComponent(adresse[1]) };
  const exporter = /^\/exporter(?:\/(.+))?$/.exec(hash);
  if (exporter) return { kind: 'exporter', cle: exporter[1] ? decodeURIComponent(exporter[1]) : null };
  if (hash === '/fiche/nouvelle' || hash === '/database/add') return { kind: 'fiche', personId: null };
  const fiche = /^\/(?:fiche|database\/edit)\/([^/]+)$/.exec(hash);
  if (fiche) return { kind: 'fiche', personId: decodeURIComponent(fiche[1]) };
  const admin = /^\/(?:admin|database)(?:\/([a-z]+))?$/.exec(hash);
  if (admin) {
    const vue = admin[1] === 'partage' ? 'envoi' : admin[1];
    return { kind: 'admin', vue: vue && VUES_ADMIN.has(vue) ? (vue as VueAdmin) : undefined };
  }
  return { kind: 'search' };
}

export function navigate(route: 'search' | 'database' | 'admin'): void {
  window.location.hash = route === 'search' ? '/' : '/admin';
}

/** Fiche « Modifier » d'un destinataire (APPORTER UNE PRÉCISION). */
export function navigateToEditPerson(personId: string): void {
  window.location.hash = `/fiche/${encodeURIComponent(personId)}`;
}

function Contenu({ route }: { route: Route }) {
  const sync = useEtatControleur();
  const tournees = useTourneesState();
  if (route.kind === 'admin') {
    return (
      <PorteAdmin>
        <DatabasePage ouvrirVue={route.vue} />
      </PorteAdmin>
    );
  }
  // Téléphone de facteur sans tournée : aucune donnée avant son choix.
  if (sync.choixTourneeRequis) return <EcranChoixTournee />;
  // Téléphone révoqué (ou non inscrit) dont aucune tournée n'est visible :
  // simple explication, sans aucune saisie demandée au facteur.
  if (sync.mode !== 'local' && sync.acces !== 'inscrit' && tournees.statut === 'verrouille') {
    return <EcranVerrouille />;
  }
  if (route.kind === 'fiche') return <FichePage key={route.personId ?? 'nouvelle'} personId={route.personId} />;
  if (route.kind === 'adresses') return <AdressesPage />;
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
