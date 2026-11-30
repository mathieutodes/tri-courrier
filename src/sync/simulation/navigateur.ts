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
  const serveur = await ouvrirServeurNavigateur();
  // Essais : mot de passe ADMIN choisi localement (`.env.local`, jamais
  // versionné), haché en bcrypt dans le serveur simulé. Le hachage est posé
  // directement (au lieu de `tri.definir_mot_de_passe_admin`) pour ne pas
  // fermer la session ADMIN ouverte à chaque redémarrage du serveur de dev.
  if (__MDP_ADMIN_ESSAI__) {
    await serveur.admin(`update tri.config set admin_hash = extensions.crypt($1, extensions.gen_salt('bf', 10))`, [
      __MDP_ADMIN_ESSAI__,
    ]);
  }
  return new TransportPglite(serveur, session);
}
