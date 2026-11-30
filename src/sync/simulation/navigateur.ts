/**
 * Mode de TEST dans le navigateur (développement uniquement, jamais inclus
 * dans la version publiée) : serveur simulé (vrai schéma SQL, PGlite)
 * persistant dans IndexedDB, session anonyme simulée mémorisée localement.
 * Un seul appareil : aucune donnée n'est réellement partagée.
 */
import { newId } from '../../db/schema';
import { MOT_DE_PASSE_ADMIN_TEST, ouvrirServeurNavigateur } from './serveurPglite';
import { TransportPglite } from './transportPglite';

// v2 : modèle inscription + administrateur (l'ancien serveur simulé, au
// modèle « code commun », est laissé intact sous son ancien nom).
const CLE_SESSION = 'tri-courrier.session-simulee.v2';

export { MOT_DE_PASSE_ADMIN_TEST };

export async function creerServeurSimule(): Promise<TransportPglite> {
  let session: string | null = null;
  try {
    session = localStorage.getItem(CLE_SESSION);
    if (!session) {
      session = newId();
      localStorage.setItem(CLE_SESSION, session);
    }
  } catch {
    session = newId();
  }
  return new TransportPglite(await ouvrirServeurNavigateur(), session);
}
