import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { appliquerChangementsSynchronises, lireToutesLesDonnees } from '../db/database';
import { enregistrerCopieSecuriteVerifiee } from '../db/backupStore';
import { appliquerBoitesSynchronisees, lireToutesLesBoites, lireToutesLesColonnesPlan } from '../db/boiteStore';
import { refreshPersons } from '../db/personStore';
import { refreshRues } from '../db/rueStore';
import { chargerTournees } from '../db/tourneeStore';
import { genererSauvegardeComplete } from '../services/sauvegardeComplete';
import { etatInitial, type ChangementsLocaux, type DepotLocal, type EtatPersistant, type MetaSync } from './contrats';

/**
 * Adaptateurs RÉELS du moteur de synchronisation :
 *  - dépôt local = base IndexedDB de l'application (couche de données v3,
 *    avec ses contrôles de cloisonnement et d'intégrité) ;
 *  - état de synchronisation = base IndexedDB SÉPARÉE `tri-courrier-sync`
 *    (la base des destinataires, son schéma et sa version ne sont jamais
 *    touchés par la synchronisation).
 */

export const depotIndexedDB: DepotLocal = {
  async lire() {
    const [donnees, boites, planColonnes] = await Promise.all([lireToutesLesDonnees(), lireToutesLesBoites(), lireToutesLesColonnesPlan()]);
    return { ...donnees, boites, planColonnes };
  },

  async appliquer(c: ChangementsLocaux): Promise<void> {
    await appliquerChangementsSynchronises(c);
    // Boîtes (base séparée) : après les destinataires ; une tournée supprimée
    // emporte ses boîtes.
    await appliquerBoitesSynchronisees(c.boites.ecrire, c.boites.supprimer, c.tournees.supprimer, c.plan_colonnes);
    // Les écrans affichent immédiatement les données reçues.
    await chargerTournees().catch(() => {});
    await Promise.all([refreshPersons().catch(() => {}), refreshRues().catch(() => {})]);
  },

  /** Copie complète VÉRIFIÉE dans le stockage séparé (récupérable, jamais effacée). */
  async copieDeSecurite(raison: string): Promise<void> {
    const s = await genererSauvegardeComplete();
    await enregistrerCopieSecuriteVerifiee({
      type: 'avant-synchronisation',
      json: s.json,
      empreinte: s.empreinte,
      contexte: { raison },
      resume: {
        tournees: s.resume.tournees.length,
        destinataires: s.resume.totalDestinataires,
        rues: s.resume.totalRues,
      },
    });
  },
};

export const SYNC_DB_NAME = 'tri-courrier-sync';

/** Accès mémorisé sur l'appareil (aucun secret). */
export interface EtatAccesStocke {
  /** Le téléphone a été inscrit (lien d'inscription ou session administrateur). */
  autorise: boolean;
  /** Le serveur a signalé une révocation : données synchronisées verrouillées. */
  revoque: boolean;
  /** Fin de la session administrateur ouverte sur ce téléphone (ISO), ou `null`. */
  adminJusqua: string | null;
}

export interface StockageAcces {
  lire(): Promise<EtatAccesStocke>;
  ecrire(e: EtatAccesStocke): Promise<void>;
}

interface SyncDB extends DBSchema {
  etat: { key: string; value: EtatPersistant | EtatAccesStocke };
}

function ouvrir(): Promise<IDBPDatabase<SyncDB>> {
  return openDB<SyncDB>(SYNC_DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('etat')) db.createObjectStore('etat');
    },
  });
}

/** État persistant : un seul enregistrement, écrit en une transaction. */
export const metaIndexedDB: MetaSync = {
  async charger(): Promise<EtatPersistant> {
    const db = await ouvrir();
    try {
      return { ...etatInitial(), ...(((await db.get('etat', 'courant')) as EtatPersistant | undefined) ?? {}) };
    } finally {
      db.close();
    }
  },
  async enregistrer(etat: EtatPersistant): Promise<void> {
    const db = await ouvrir();
    try {
      await db.put('etat', etat, 'courant');
    } finally {
      db.close();
    }
  },
};

export const stockageAccesIndexedDB: StockageAcces = {
  async lire(): Promise<EtatAccesStocke> {
    const db = await ouvrir();
    try {
      const v = (await db.get('etat', 'acces')) as EtatAccesStocke | undefined;
      return {
        autorise: v?.autorise === true,
        revoque: v?.revoque === true,
        adminJusqua: typeof v?.adminJusqua === 'string' ? v.adminJusqua : null,
      };
    } finally {
      db.close();
    }
  },
  async ecrire(e: EtatAccesStocke): Promise<void> {
    const db = await ouvrir();
    try {
      await db.put('etat', { autorise: e.autorise, revoque: e.revoque, adminJusqua: e.adminJusqua }, 'acces');
    } finally {
      db.close();
    }
  },
};
