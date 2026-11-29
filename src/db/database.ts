import type { IDBPTransaction } from 'idb';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { LONGUEUR_MAX_NOM_TOURNEE, type Tournee } from '../types/tournee';
import { cleanStored, normalizeText } from '../utils/normalizeText';
import { splitAdresse } from '../utils/adresse';
import { normalizeStoredCivilDate } from '../utils/reexpedition';
import { exigerEcrituresAutorisees, getDB } from './connection';
import { DataLayerError } from './errors';
import {
  META_TOURNEE_ACTIVE,
  newId,
  type CompteurEnregistrements,
  type StoredPerson,
  type StoredRue,
  type StoredTournee,
  type TriCourrierDB,
} from './schema';

export { buildAdresse, decomposeAdresse } from '../utils/adresse';

/**
 * Couche de données v3 — CLOISONNÉE PAR TOURNÉE.
 *
 * Règles appliquées à TOUTES les fonctions :
 * - l'identifiant de tournée est un paramètre OBLIGATOIRE et explicite
 *   (jamais d'état global implicite) ; vide/invalide => erreur ;
 * - la tournée est vérifiée DANS la même transaction que l'écriture ;
 * - un destinataire/une rue d'une autre tournée n'est jamais lu, modifié ni
 *   supprimé (erreur `hors-tournee`) ;
 * - un destinataire ne peut référencer qu'une rue de SA tournée ;
 * - aucune utilisation de `clear()` : les suppressions collectives passent
 *   par l'index `tourneeId`, limitées à une seule tournée ;
 * - toute écriture est refusée si le contrôle d'intégrité a détecté une
 *   anomalie (voir `exigerEcrituresAutorisees`).
 */

type Stores = ('tournees' | 'persons' | 'rues' | 'meta')[];
type Tx<Mode extends IDBTransactionMode> = IDBPTransaction<TriCourrierDB, Stores, Mode>;

/**
 * Exécute `travail` dans UNE transaction. Toute erreur (vérification de
 * tournée, relation interdite…) ANNULE explicitement la transaction : aucune
 * écriture partielle n'est jamais validée.
 */
async function transaction<Mode extends IDBTransactionMode, R>(
  stores: Stores,
  mode: Mode,
  travail: (tx: Tx<Mode>) => Promise<R>,
): Promise<R> {
  const db = await getDB();
  const tx = db.transaction(stores, mode) as unknown as Tx<Mode>;
  tx.done.catch(() => {}); // l'erreur réelle est propagée ci-dessous
  try {
    const resultat = await travail(tx);
    await tx.done;
    return resultat;
  } catch (e) {
    try {
      tx.abort();
    } catch {
      // transaction déjà terminée
    }
    throw e;
  }
}

function exigerIdTournee(tourneeId: unknown): asserts tourneeId is string {
  if (typeof tourneeId !== 'string' || tourneeId.trim() === '') {
    throw new DataLayerError('tournee-invalide', 'Identifiant de tournée manquant ou invalide.');
  }
}

async function exigerTournee<Mode extends IDBTransactionMode>(
  tx: Tx<Mode>,
  tourneeId: string,
): Promise<StoredTournee> {
  const tournee = await tx.objectStore('tournees').get(tourneeId);
  if (!tournee) {
    throw new DataLayerError('tournee-introuvable', `Tournée introuvable (${tourneeId}).`);
  }
  return tournee;
}

/**
 * La rue référencée doit appartenir à la tournée. Seule tolérance : une
 * référence DÉJÀ introuvable et inchangée (état hérité de la V1, où la
 * suppression d'une rue ne nettoie pas les fiches) reste enregistrable.
 */
async function verifierRue<Mode extends IDBTransactionMode>(
  tx: Tx<Mode>,
  tourneeId: string,
  rueId: string | null | undefined,
  rueIdPrecedent: string | null | undefined = null,
): Promise<void> {
  if (rueId === null || rueId === undefined) return;
  const rue = await tx.objectStore('rues').get(rueId);
  if (!rue) {
    if (rueId === rueIdPrecedent) return;
    throw new DataLayerError('rue-introuvable', `Rue introuvable (${rueId}).`);
  }
  if (rue.tourneeId !== tourneeId) {
    throw new DataLayerError(
      'relation-inter-tournees',
      'Un destinataire ne peut pas être associé à une rue d’une autre tournée.',
    );
  }
}

// ---------- Conversions ----------

function toStored(person: Person, tourneeId: string): StoredPerson {
  return { ...person, tourneeId, nomNormalise: normalizeText(person.nom) };
}

/** Normalise une entrée stockée (y compris ancienne v1/v2 migrée) vers `Person`. */
function fromStored(stored: StoredPerson): Person {
  return {
    id: stored.id,
    tourneeId: stored.tourneeId,
    nom: stored.nom,
    prenom: stored.prenom ?? null,
    adresse: stored.adresse,
    numeroRue: stored.numeroRue ?? null,
    rueId: stored.rueId ?? null,
    colonne: stored.colonne ?? null,
    panneau: stored.panneau ?? null,
    logement: stored.logement ?? null,
    reexpedition: stored.reexpedition ?? false,
    // Absentes des fiches antérieures -> `null` (réexpédition sans période).
    reexpeditionDebut: normalizeStoredCivilDate(stored.reexpeditionDebut),
    reexpeditionFin: normalizeStoredCivilDate(stored.reexpeditionFin),
    remarque: stored.remarque ?? null,
  };
}

function toStoredRue(rue: Rue, tourneeId: string): StoredRue {
  return { id: rue.id, nom: rue.nom, tourneeId, nomNormalise: normalizeText(rue.nom) };
}

function fromStoredRue(stored: StoredRue): Rue {
  return { id: stored.id, nom: stored.nom, tourneeId: stored.tourneeId };
}

function fromStoredTournee(stored: StoredTournee): Tournee {
  return { id: stored.id, nom: stored.nom, creeLe: stored.creeLe };
}

/** Écarte toute tentative de forcer une autre tournée via l'objet transmis. */
function exigerMemeTournee(objet: { tourneeId?: string }, tourneeId: string): void {
  if (objet.tourneeId !== undefined && objet.tourneeId !== tourneeId) {
    throw new DataLayerError('hors-tournee', 'Cet enregistrement appartient à une autre tournée.');
  }
}

// ---------- Tournées ----------

function nettoyerNomTournee(nom: string): string {
  const propre = cleanStored(nom ?? '');
  if (propre === '' || propre.length > LONGUEUR_MAX_NOM_TOURNEE) {
    throw new DataLayerError(
      'nom-tournee-invalide',
      `Le nom de la tournée est obligatoire (${LONGUEUR_MAX_NOM_TOURNEE} caractères maximum).`,
    );
  }
  return propre;
}

async function exigerNomLibre(
  tx: Tx<'readwrite'>,
  nomNormalise: string,
  saufId: string | null,
): Promise<void> {
  const memes = await tx.objectStore('tournees').index('nomNormalise').getAll(nomNormalise);
  if (memes.some((t) => t.id !== saufId)) {
    throw new DataLayerError('nom-tournee-existant', 'Une tournée porte déjà ce nom.');
  }
}

export async function listTournees(): Promise<Tournee[]> {
  const db = await getDB();
  const all = await db.getAll('tournees');
  return all
    .map(fromStoredTournee)
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true, sensitivity: 'base' }));
}

export async function createTournee(nom: string): Promise<Tournee> {
  exigerEcrituresAutorisees();
  const propre = nettoyerNomTournee(nom);
  return transaction(['tournees'], 'readwrite', async (tx) => {
    const stored: StoredTournee = {
      id: newId(),
      nom: propre,
      nomNormalise: normalizeText(propre),
      creeLe: new Date().toISOString(),
    };
    await exigerNomLibre(tx, stored.nomNormalise, null);
    await tx.objectStore('tournees').add(stored);
    return fromStoredTournee(stored);
  });
}

export async function renameTournee(tourneeId: string, nom: string): Promise<Tournee> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  const propre = nettoyerNomTournee(nom);
  return transaction(['tournees'], 'readwrite', async (tx) => {
    const existante = await exigerTournee(tx, tourneeId);
    const nomNormalise = normalizeText(propre);
    await exigerNomLibre(tx, nomNormalise, tourneeId);
    const maj: StoredTournee = { ...existante, nom: propre, nomNormalise };
    await tx.objectStore('tournees').put(maj);
    return fromStoredTournee(maj);
  });
}

export async function countTournee(tourneeId: string): Promise<CompteurEnregistrements> {
  exigerIdTournee(tourneeId);
  return transaction(['tournees', 'persons', 'rues'], 'readonly', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const [destinataires, rues] = await Promise.all([
      tx.objectStore('persons').index('tourneeId').count(tourneeId),
      tx.objectStore('rues').index('tourneeId').count(tourneeId),
    ]);
    return { destinataires, rues };
  });
}

/**
 * Supprime UNE tournée, ses destinataires et ses rues, en une seule
 * transaction. Exige la saisie EXACTE de son nom (`confirmationNom`) et
 * refuse de supprimer la dernière tournée. La sauvegarde préalable
 * obligatoire est imposée par l'interface (étape 3).
 */
export async function deleteTournee(
  tourneeId: string,
  confirmationNom: string,
): Promise<CompteurEnregistrements> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues', 'meta'], 'readwrite', async (tx) => {
    const tournee = await exigerTournee(tx, tourneeId);
    if (confirmationNom !== tournee.nom) {
      throw new DataLayerError('confirmation-invalide', 'Le nom saisi ne correspond pas à la tournée.');
    }
    if ((await tx.objectStore('tournees').count()) <= 1) {
      throw new DataLayerError('derniere-tournee', 'Impossible de supprimer la dernière tournée.');
    }
    const destinataires = await supprimerParTournee(tx, 'persons', tourneeId);
    const rues = await supprimerParTournee(tx, 'rues', tourneeId);
    await tx.objectStore('tournees').delete(tourneeId);
    if ((await tx.objectStore('meta').get(META_TOURNEE_ACTIVE)) === tourneeId) {
      await tx.objectStore('meta').delete(META_TOURNEE_ACTIVE);
    }
    return { destinataires, rues };
  });
}

async function supprimerParTournee(
  tx: Tx<'readwrite'>,
  store: 'persons' | 'rues',
  tourneeId: string,
): Promise<number> {
  let n = 0;
  let curseur = await tx.objectStore(store).index('tourneeId').openCursor(IDBKeyRange.only(tourneeId));
  while (curseur) {
    // Défense en profondeur : l'index garantit déjà l'égalité.
    if (curseur.value.tourneeId !== tourneeId) {
      throw new DataLayerError('hors-tournee', 'Incohérence d’index détectée : suppression annulée.');
    }
    await curseur.delete();
    n++;
    curseur = await curseur.continue();
  }
  return n;
}

/** Tournée active mémorisée sur l'appareil (préférence locale, jamais synchronisée). */
export async function getTourneeActiveId(): Promise<string | null> {
  const db = await getDB();
  const v = await db.get('meta', META_TOURNEE_ACTIVE);
  return typeof v === 'string' ? v : null;
}

/** Préférence d'affichage : autorisée même si les écritures de données sont bloquées. */
export async function setTourneeActiveId(tourneeId: string): Promise<void> {
  exigerIdTournee(tourneeId);
  return transaction(['tournees', 'meta'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    await tx.objectStore('meta').put(tourneeId, META_TOURNEE_ACTIVE);
  });
}

// ---------- Personnes ----------

export async function getPersons(tourneeId: string): Promise<Person[]> {
  exigerIdTournee(tourneeId);
  return transaction(['tournees', 'persons'], 'readonly', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const all = await tx.objectStore('persons').index('tourneeId').getAll(tourneeId);
    return all.map(fromStored);
  });
}

export async function addPerson(tourneeId: string, input: PersonInput): Promise<Person> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  exigerMemeTournee(input as { tourneeId?: string }, tourneeId);
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    await verifierRue(tx, tourneeId, input.rueId);
    const person: Person = { ...input, id: newId(), tourneeId };
    await tx.objectStore('persons').put(toStored(person, tourneeId));
    return person;
  });
}

export async function updatePerson(tourneeId: string, person: Person): Promise<void> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  exigerMemeTournee(person, tourneeId);
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const existant = await tx.objectStore('persons').get(person.id);
    if (!existant) {
      throw new DataLayerError('destinataire-introuvable', 'Ce destinataire n’existe plus.');
    }
    if (existant.tourneeId !== tourneeId) {
      throw new DataLayerError('hors-tournee', 'Ce destinataire appartient à une autre tournée.');
    }
    await verifierRue(tx, tourneeId, person.rueId, existant.rueId);
    await tx.objectStore('persons').put(toStored(person, tourneeId));
  });
}

export async function deletePerson(tourneeId: string, id: string): Promise<void> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const existant = await tx.objectStore('persons').get(id);
    if (existant) {
      if (existant.tourneeId !== tourneeId) {
        throw new DataLayerError('hors-tournee', 'Ce destinataire appartient à une autre tournée.');
      }
      await tx.objectStore('persons').delete(id);
    }
  });
}

/** Ajoute plusieurs personnes en une transaction (données de démonstration). */
export async function bulkAddPersons(tourneeId: string, inputs: PersonInput[]): Promise<number> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    for (const input of inputs) {
      exigerMemeTournee(input as { tourneeId?: string }, tourneeId);
      await verifierRue(tx, tourneeId, input.rueId);
      await tx.objectStore('persons').put(toStored({ ...input, id: newId(), tourneeId }, tourneeId));
    }
    return inputs.length;
  });
}

/**
 * Supprime TOUS les destinataires d'UNE tournée (jamais `clear()`), sans
 * toucher aux rues ni aux autres tournées. Renvoie le nombre supprimé.
 */
export async function deleteAllPersons(tourneeId: string): Promise<number> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const n = await supprimerParTournee(tx, 'persons', tourneeId);
    return n;
  });
}

// ---------- Rues ----------

export async function getRues(tourneeId: string): Promise<Rue[]> {
  exigerIdTournee(tourneeId);
  return transaction(['tournees', 'rues'], 'readonly', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const all = await tx.objectStore('rues').index('tourneeId').getAll(tourneeId);
    return all.map(fromStoredRue).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  });
}

export async function addRue(tourneeId: string, nom: string): Promise<Rue> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const rue: Rue = { id: newId(), nom: cleanStored(nom), tourneeId };
    await tx.objectStore('rues').put(toStoredRue(rue, tourneeId));
    return rue;
  });
}

async function exigerRueDeLaTournee(
  tx: Tx<'readwrite'>,
  tourneeId: string,
  id: string,
): Promise<StoredRue | undefined> {
  const existante = await tx.objectStore('rues').get(id);
  if (existante && existante.tourneeId !== tourneeId) {
    throw new DataLayerError('hors-tournee', 'Cette rue appartient à une autre tournée.');
  }
  return existante;
}

export async function updateRue(tourneeId: string, rue: Rue): Promise<void> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  exigerMemeTournee(rue, tourneeId);
  return transaction(['tournees', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    if (!(await exigerRueDeLaTournee(tx, tourneeId, rue.id))) {
      throw new DataLayerError('rue-introuvable', 'Cette rue n’existe plus.');
    }
    await tx.objectStore('rues').put(toStoredRue({ ...rue, nom: cleanStored(rue.nom) }, tourneeId));
  });
}

export async function deleteRue(tourneeId: string, id: string): Promise<void> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    if (await exigerRueDeLaTournee(tx, tourneeId, id)) {
      await tx.objectStore('rues').delete(id);
    }
  });
}

/**
 * Import : ajoute plusieurs personnes dans UNE tournée en résolvant leur rue
 * à partir de l'adresse, UNIQUEMENT parmi les rues de cette tournée (les rues
 * manquantes y sont créées, dédupliquées par nom normalisé). Tout se fait en
 * une seule transaction : soit tout est enregistré, soit rien.
 */
export async function bulkAddPersonsResolvingRues(
  tourneeId: string,
  inputs: PersonInput[],
): Promise<{ count: number; ruesCreated: number }> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const rueStore = tx.objectStore('rues');
    const personStore = tx.objectStore('persons');

    const existingRues = await rueStore.index('tourneeId').getAll(tourneeId);
    const byNormalizedNom = new Map<string, StoredRue>();
    for (const rue of existingRues) byNormalizedNom.set(rue.nomNormalise, rue);

    interface PendingLink {
      index: number;
      numeroRue: number;
      norm: string;
    }
    const pending: PendingLink[] = [];
    // Normalisé -> nom "propre" à créer (1ʳᵉ orthographe rencontrée dans le lot).
    const toCreate = new Map<string, string>();

    inputs.forEach((input, index) => {
      if (input.rueId !== null) return; // déjà résolu (vérifié plus bas)
      const split = splitAdresse(input.adresse);
      if (!split) return; // adresse non décomposable : jamais bloquant
      const norm = normalizeText(split.rueNom);
      pending.push({ index, numeroRue: split.numeroRue, norm });
      if (!byNormalizedNom.has(norm) && !toCreate.has(norm)) {
        toCreate.set(norm, split.rueNom);
      }
    });

    for (const [norm, nom] of toCreate) {
      const stored = toStoredRue({ id: newId(), nom }, tourneeId);
      await rueStore.put(stored);
      byNormalizedNom.set(norm, stored);
    }

    const resolved = inputs.slice();
    for (const { index, numeroRue, norm } of pending) {
      const rue = byNormalizedNom.get(norm);
      if (!rue) continue; // garde-fou : ne devrait jamais arriver
      resolved[index] = { ...resolved[index], numeroRue, rueId: rue.id };
    }

    for (const input of resolved) {
      exigerMemeTournee(input as { tourneeId?: string }, tourneeId);
      await verifierRue(tx, tourneeId, input.rueId);
      await personStore.put(toStored({ ...input, id: newId(), tourneeId }, tourneeId));
    }

    return { count: resolved.length, ruesCreated: toCreate.size };
  });
}

// ---------- Recherche ----------

/**
 * Preshot : filtre une liste déjà chargée (celle d'UNE tournée) sur le NOM
 * par PRÉFIXE. N'utilise jamais prénom / adresse / colonne / panneau.
 */
export function filterByNomPrefix(persons: Person[], query: string): Person[] {
  const q = normalizeText(query);
  if (q === '') return [];
  return persons.filter((p) => normalizeText(p.nom).startsWith(q));
}

/**
 * Recherche principale, limitée à UNE tournée, UNIQUEMENT sur le `nom` :
 * insensible à la casse et aux accents, accepte une partie du nom.
 */
export async function searchByNom(tourneeId: string, query: string): Promise<Person[]> {
  exigerIdTournee(tourneeId);
  const q = normalizeText(query);
  if (q === '') return [];
  const persons = await getPersons(tourneeId);
  const matches = persons.filter((p) => normalizeText(p.nom).includes(q));
  matches.sort((a, b) => {
    const na = normalizeText(a.nom);
    const nb = normalizeText(b.nom);
    // Les noms qui commencent par la requête d'abord.
    const pa = na.startsWith(q) ? 0 : 1;
    const pb = nb.startsWith(q) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (na !== nb) return na.localeCompare(nb);
    return normalizeText(a.prenom).localeCompare(normalizeText(b.prenom));
  });
  return matches;
}
