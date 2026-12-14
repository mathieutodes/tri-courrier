import { openDB, type IDBPDatabase } from 'idb';
import type { Brouillon } from './modele';

/**
 * Brouillons d'AJOUT RAPIDE : base IndexedDB DISTINCTE de la base des
 * destinataires (aucune migration de celle-ci, jamais incluse dans les
 * sauvegardes, exports ni la synchronisation). Un brouillon par tournée
 * (clé = identifiant de tournée) : les brouillons sont isolés par tournée.
 * Uniquement du TEXTE : aucune photographie n'est jamais enregistrée.
 */

export const NOM_BASE_BROUILLONS = 'tri-courrier-ajout-rapide';
const STORE = 'brouillons';

let connexion: Promise<IDBPDatabase> | null = null;

function base(): Promise<IDBPDatabase> {
  connexion ??= openDB(NOM_BASE_BROUILLONS, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'tourneeId' });
    },
  }).catch((e) => {
    connexion = null;
    throw e;
  });
  return connexion;
}

/** Forme minimale attendue (brouillon d'une version future ou abîmé : ignoré). */
function estBrouillon(v: unknown, tourneeId: string): v is Brouillon {
  if (!v || typeof v !== 'object') return false;
  const b = v as Partial<Brouillon>;
  return (
    b.version === 1 &&
    b.tourneeId === tourneeId &&
    Array.isArray(b.entrees) &&
    Array.isArray(b.panneaux) &&
    (b.mode === 'panneau' || b.mode === 'colonne') &&
    typeof b.colonnes === 'number' &&
    !!b.saisie &&
    !!b.actif
  );
}

export async function lireBrouillon(tourneeId: string): Promise<Brouillon | null> {
  const v: unknown = await (await base()).get(STORE, tourneeId);
  return estBrouillon(v, tourneeId) ? v : null;
}

export async function enregistrerBrouillon(b: Brouillon): Promise<void> {
  await (await base()).put(STORE, { ...b, majLe: new Date().toISOString() });
}

export async function supprimerBrouillon(tourneeId: string): Promise<void> {
  await (await base()).delete(STORE, tourneeId);
}

/** Tests uniquement. */
export function __resetBrouillonsForTests(): void {
  connexion = null;
}
