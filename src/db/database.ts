import type { IDBPTransaction } from 'idb';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { LONGUEUR_MAX_NOM_TOURNEE, type Tournee } from '../types/tournee';
import { cleanStored, normalizeText } from '../utils/normalizeText';
import { splitAdresse } from '../utils/adresse';
import { getReexpeditionStatus, normalizeStoredCivilDate, todayCivilDate } from '../utils/reexpedition';
import { exigerEcrituresAutorisees, getDB } from './connection';
import { DataLayerError } from './errors';
import { comparerEnregistrements, verifierRelations } from './integrity';
import { __migrationTestHooks } from './testHooks';
import { fusionnerImport, type OptionsFusion, type ResultatFusion } from '../services/fusionImport';
import { estMentionFsd, estMentionRfx, extraireStatuts, normaliserPanneau, type EmplacementSaisi } from '../utils/emplacement';
import { rechercherDestinataires } from '../utils/recherche';
import { empreinteDonnees, empreinteTournee, type DonneesCompletes } from './empreintes';
import {
  META_MIGRATION_STATUTS,
  META_TOURNEE_ACTIVE,
  type JournalMigrationStatuts,
  estUuid,
  newId,
  type CompteurEnregistrements,
  type StoredPerson,
  type StoredRue,
  type StoredTournee,
  type HistoriqueFusionLocale,
  type TriCourrierDB,
} from './schema';
import { destinataireDepuisLigne, egal, GROUPES, ligneDestinataire, valeursGroupe } from '../sync/modele';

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
  silencieux = false,
): Promise<R> {
  const db = await getDB();
  const tx = db.transaction(stores, mode) as unknown as Tx<Mode>;
  tx.done.catch(() => {}); // l'erreur réelle est propagée ci-dessous
  try {
    const resultat = await travail(tx);
    await tx.done;
    if (mode === 'readwrite' && !silencieux) notifierModificationLocale();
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

// ---------- Signal « modification locale » (déclencheur de synchronisation) ----------

const ecouteursModification = new Set<() => void>();

function notifierModificationLocale(): void {
  for (const e of ecouteursModification) e();
}

/**
 * Prévenu après chaque écriture faite PAR L'UTILISATEUR (ajout, modification,
 * suppression, import, rues, tournées…). Jamais pour les données reçues du
 * serveur ni pour la préférence « tournée active ».
 */
/** Signale une écriture utilisateur faite hors de ce module (boîtes aux lettres). */
export function signalerModificationLocale(): void {
  notifierModificationLocale();
}

export function surModificationLocale(ecouteur: () => void): () => void {
  ecouteursModification.add(ecouteur);
  return () => {
    ecouteursModification.delete(ecouteur);
  };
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
  // Statut RFX enregistré UNIQUEMENT lorsqu'il est activé (absent = désactivé).
  const { rfx, ...reste } = person;
  return {
    ...reste,
    ...(rfx === true ? { rfx: true } : {}),
    panneau: normaliserPanneau(person.panneau),
    tourneeId,
    nomNormalise: normalizeText(person.nom),
  };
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
    panneau: normaliserPanneau(stored.panneau),
    logement: stored.logement ?? null,
    // Présent uniquement s'il est activé (fiches et empreintes existantes inchangées).
    ...(stored.rfx === true ? { rfx: true } : {}),
    reexpedition: stored.reexpedition ?? false,
    // Absentes des fiches antérieures -> `null` (réexpédition sans période).
    reexpeditionDebut: normalizeStoredCivilDate(stored.reexpeditionDebut),
    reexpeditionFin: normalizeStoredCivilDate(stored.reexpeditionFin),
    remarque: stored.remarque ?? null,
    // Champ récent : présent UNIQUEMENT s'il est renseigné (fiches et
    // empreintes existantes inchangées).
    ...(typeof stored.boiteId === 'string' && stored.boiteId ? { boiteId: stored.boiteId } : {}),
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
  return transaction(['tournees', 'persons', 'rues', 'meta'], 'readwrite', (tx) =>
    supprimerTourneeDansTx(tx, tourneeId, confirmationNom),
  );
}

async function supprimerTourneeDansTx(
  tx: Tx<'readwrite'>,
  tourneeId: string,
  confirmationNom: string,
): Promise<CompteurEnregistrements> {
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
}

/** Empreintes attendues : celles de la copie de sécurité et de l'export. */
export interface EmpreintesAttendues {
  /** Empreinte de TOUTE la base dans la copie de sécurité locale vérifiée. */
  base: string;
  /** Empreinte de la tournée dans son export. */
  tournee: string;
}

/**
 * Suppression SÉCURISÉE d'une tournée : dans UNE SEULE transaction, les
 * données actuelles sont relues et leurs empreintes comparées à celles de
 * la copie de sécurité et de l'export ; la suppression n'a lieu que si
 * elles sont identiques. Aucune modification concurrente ne peut donc se
 * glisser entre la vérification et la suppression.
 */
export async function deleteTourneeVerifiee(
  tourneeId: string,
  confirmationNom: string,
  attendu: EmpreintesAttendues,
): Promise<CompteurEnregistrements> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues', 'meta'], 'readwrite', async (tx) => {
    const [tournees, persons, rues] = await Promise.all([
      tx.objectStore('tournees').getAll(),
      tx.objectStore('persons').getAll(),
      tx.objectStore('rues').getAll(),
    ]);
    const donnees: DonneesCompletes = {
      tournees: tournees.map(fromStoredTournee),
      rues: rues.map((r) => fromStoredRue(r) as Rue & { tourneeId: string }),
      destinataires: persons.map((p) => fromStored(p) as Person & { tourneeId: string }),
    };
    if (empreinteDonnees(donnees) !== attendu.base) {
      throw new DataLayerError(
        'donnees-modifiees',
        'Les données ont changé depuis la copie de sécurité : rien n’a été supprimé. Refaites la copie et l’export.',
      );
    }
    const tournee = donnees.tournees.find((t) => t.id === tourneeId);
    if (
      !tournee ||
      empreinteTournee(
        tournee,
        donnees.rues.filter((r) => r.tourneeId === tourneeId),
        donnees.destinataires.filter((p) => p.tourneeId === tourneeId),
      ) !== attendu.tournee
    ) {
      throw new DataLayerError(
        'donnees-modifiees',
        'La tournée a changé depuis son export : rien n’a été supprimé. Refaites l’export.',
      );
    }
    return supprimerTourneeDansTx(tx, tourneeId, confirmationNom);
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
  }, true);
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

/**
 * `boiteId` absent (`undefined`) : rattachement à la boîte aux lettres
 * CONSERVÉ tel qu'il est en base ; `null` : retiré explicitement.
 */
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
    const { boiteId = existant.boiteId, ...reste } = person;
    const maj: Person = boiteId ? { ...reste, boiteId } : reste;
    await tx.objectStore('persons').put(toStored(maj, tourneeId));
  });
}

/**
 * Active / désactive UNIQUEMENT le statut RFX d'une fiche (page résultat,
 * facteur compris). Panneau, colonne, logement et tout le reste sont relus
 * dans la transaction et conservés tels quels. Renvoie la fiche à jour.
 */
export async function definirRfx(tourneeId: string, id: string, rfx: boolean): Promise<Person> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const existant = await tx.objectStore('persons').get(id);
    if (!existant) {
      throw new DataLayerError('destinataire-introuvable', 'Ce destinataire n’existe plus.');
    }
    if (existant.tourneeId !== tourneeId) {
      throw new DataLayerError('hors-tournee', 'Ce destinataire appartient à une autre tournée.');
    }
    // Tous les autres champs repris À L'IDENTIQUE (aucune réinterprétation).
    const maj: StoredPerson = { ...existant };
    delete maj.rfx;
    if (rfx) maj.rfx = true;
    await tx.objectStore('persons').put(maj);
    return fromStored(maj);
  });
}

/** Occupants à placer dans une même boîte aux lettres (fusion, détachement). */
export interface DeplacementOccupants {
  /** Boîtes dont TOUS les occupants sont concernés. */
  boitesEntieres: string[];
  /** Destinataires précis, avec la boîte où ils doivent se trouver (`null` : aucune). */
  occupants: { id: string; boiteId: string | null }[];
  vers: { boiteId: string } & EmplacementSaisi;
}

/**
 * Déplace des occupants en UNE transaction (tout ou rien). Seuls la boîte et
 * l'emplacement changent, à partir des fiches relues dans la transaction.
 * `strict` : refuse si un occupant précis n'est plus là où il était.
 */
export async function deplacerOccupants(tourneeId: string, d: DeplacementOccupants, strict = true): Promise<void> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    const store = tx.objectStore('persons');
    const entieres = new Set(d.boitesEntieres);
    const precis = new Map(d.occupants.map((o) => [o.id, o.boiteId]));
    for (const p of await store.index('tourneeId').getAll(tourneeId)) {
      const actuelle = p.boiteId || null;
      const estPrecis = precis.has(p.id) && precis.get(p.id) === actuelle;
      if (estPrecis) precis.delete(p.id);
      if (estPrecis || (actuelle !== null && entieres.has(actuelle))) await store.put({ ...p, ...d.vers });
    }
    if (strict && precis.size > 0) {
      throw new DataLayerError('donnees-modifiees', 'Cette boîte a changé entre-temps : rien n’a été modifié. Recommencez.');
    }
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
 * Cœur de l'import, DANS une transaction fournie : ajoute des personnes dans
 * UNE tournée en résolvant leur rue à partir de l'adresse, UNIQUEMENT parmi
 * les rues de cette tournée (les rues manquantes y sont créées, dédupliquées
 * par nom normalisé). `ruesSupplementaires` : noms de rues à créer même sans
 * destinataire (rues d'un export JSON de tournée).
 */
async function ajouterEnResolvantLesRues(
  tx: Tx<'readwrite'>,
  tourneeId: string,
  inputs: PersonInput[],
  ruesSupplementaires: string[] = [],
  onProgres?: (faits: number, total: number) => void,
): Promise<{ count: number; ruesCreated: number; ids: string[] }> {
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
  for (const nom of ruesSupplementaires) {
    const propre = cleanStored(nom ?? '');
    if (propre === '') continue;
    const norm = normalizeText(propre);
    if (!byNormalizedNom.has(norm) && !toCreate.has(norm)) toCreate.set(norm, propre);
  }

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

  const ids: string[] = [];
  for (const input of resolved) {
    exigerMemeTournee(input as { tourneeId?: string }, tourneeId);
    await verifierRue(tx, tourneeId, input.rueId);
    const id = newId();
    await personStore.put(toStored({ ...input, id, tourneeId }, tourneeId));
    ids.push(id);
    if (ids.length % 50 === 0) onProgres?.(ids.length, resolved.length);
  }

  return { count: resolved.length, ruesCreated: toCreate.size, ids };
}

/**
 * Import : ajoute plusieurs personnes dans UNE tournée existante (voir
 * `ajouterEnResolvantLesRues`). Une seule transaction : tout ou rien.
 */
export async function bulkAddPersonsResolvingRues(
  tourneeId: string,
  inputs: PersonInput[],
): Promise<{ count: number; ruesCreated: number }> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    await exigerTournee(tx, tourneeId);
    return ajouterEnResolvantLesRues(tx, tourneeId, inputs);
  });
}

/** Destination d'un import : tournée existante, ou nouvelle tournée à créer. */
export type DestinationImport =
  | { kind: 'existante'; tourneeId: string }
  | { kind: 'nouvelle'; nom: string };

export interface ResultatImport {
  tourneeId: string;
  /** Destinataires réellement ajoutés. */
  count: number;
  ruesCreated: number;
  /** Fusion recalculée AU MOMENT de la confirmation (données changées depuis l'aperçu). */
  fusion: ResultatFusion;
  /** Fiches existantes complétées. */
  enrichies: number;
  /** Conservé pour compatibilité : toujours 0 (les doublons sont fusionnés). */
  doublonsIgnores: number;
  tourneeCreee: boolean;
  /** Identifiants des destinataires ajoutés ou complétés (suivi de leur synchronisation). */
  ids: string[];
}

/**
 * Import standard (AJOUT uniquement, jamais de remplacement) vers une
 * destination. UNE SEULE transaction, atomique :
 *  - nouvelle tournée : créée ICI, seulement si l'import va jusqu'au bout ;
 *  - doublons revérifiés dans la tournée de destination (nom + prénom +
 *    adresse), y compris au sein du fichier ;
 *  - rues rapprochées / créées dans la tournée de destination uniquement.
 * Aucune autre tournée n'est lue ni modifiée.
 */
export async function importerDansTournee(
  destination: DestinationImport,
  inputs: PersonInput[],
  ruesSupplementaires: string[] = [],
  onProgres?: (faits: number, total: number) => void,
  options: OptionsFusion = {},
): Promise<ResultatImport> {
  exigerEcrituresAutorisees();
  if (destination.kind === 'existante') exigerIdTournee(destination.tourneeId);
  const nomNouvelle = destination.kind === 'nouvelle' ? nettoyerNomTournee(destination.nom) : '';
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    let tourneeId: string;
    if (destination.kind === 'existante') {
      tourneeId = (await exigerTournee(tx, destination.tourneeId)).id;
    } else {
      const stored: StoredTournee = {
        id: newId(),
        nom: nomNouvelle,
        nomNormalise: normalizeText(nomNouvelle),
        creeLe: new Date().toISOString(),
      };
      await exigerNomLibre(tx, stored.nomNormalise, null);
      await tx.objectStore('tournees').add(stored);
      tourneeId = stored.id;
    }

    // Fusion recalculée sur les fiches RÉELLEMENT présentes (voir fusionnerImport).
    const store = tx.objectStore('persons');
    const existants = await store.index('tourneeId').getAll(tourneeId);
    const fusion = fusionnerImport(inputs, existants.map(fromStored), options);

    const { count, ruesCreated, ids } = await ajouterEnResolvantLesRues(
      tx,
      tourneeId,
      fusion.nouveaux,
      ruesSupplementaires,
      onProgres,
    );
    // Fiches existantes : seuls les champs du complément changent ; identifiant,
    // boîte aux lettres et autres champs repris tels qu'ils sont en base.
    const parId = new Map(existants.map((p) => [p.id, p]));
    for (const { id, patch } of fusion.enrichissements) {
      const actuel = parId.get(id) as StoredPerson;
      await store.put({ ...actuel, ...toStored({ ...fromStored(actuel), ...patch }, tourneeId) });
      ids.push(id);
    }
    if (__migrationTestHooks.failDuringImport) {
      throw new Error('Panne simulée pendant l’import');
    }
    return {
      tourneeId,
      count,
      ruesCreated,
      fusion,
      enrichies: fusion.enrichissements.length,
      doublonsIgnores: 0,
      tourneeCreee: destination.kind === 'nouvelle',
      ids,
    };
  });
}

// ---------- Migration des statuts RFX / FSD ----------

function aMigrer(p: StoredPerson): boolean {
  return estMentionRfx(p.logement) || estMentionFsd(p.panneau);
}

/**
 * Migration ADDITIVE et rejouable des anciennes données : logement « RFX »
 * -> statut RFX (logement vidé) ; panneau « FSD » -> réexpédition activée
 * (panneau vidé, dates conservées). Aucune fiche supprimée, aucun autre champ
 * modifié. Rien à migrer : aucune écriture (pas de sauvegarde inutile).
 * Sinon `sauvegarder` (copie de sécurité complète, relue et vérifiée) est
 * appelée AVANT toute écriture ; son échec annule la migration. Les
 * réexpéditions activées mais déjà expirées sont signalées dans le journal.
 */
export async function migrerStatutsLocaux(sauvegarder: () => Promise<string>): Promise<JournalMigrationStatuts | null> {
  const nb = await transaction(['persons'], 'readonly', async (tx) =>
    (await tx.objectStore('persons').getAll()).filter(aMigrer).length,
  );
  if (nb === 0) return null;
  exigerEcrituresAutorisees();
  const copieId = await sauvegarder();
  return transaction(['persons', 'meta'], 'readwrite', async (tx) => {
    const store = tx.objectStore('persons');
    const today = todayCivilDate();
    const journal: JournalMigrationStatuts = { date: new Date().toISOString(), copieId, rfx: 0, fsd: 0, expirees: [] };
    for (const p of await store.getAll()) {
      if (!aMigrer(p)) continue;
      const st = extraireStatuts({
        panneau: p.panneau ?? null,
        logement: p.logement ?? null,
        rfx: p.rfx === true,
        reexpedition: p.reexpedition ?? false,
      });
      const maj: StoredPerson = { ...p, panneau: st.panneau, logement: st.logement, reexpedition: st.reexpedition };
      if (st.rfx) maj.rfx = true;
      if (st.rfxDetecte) journal.rfx++;
      if (st.fsdDetecte) {
        journal.fsd++;
        if (getReexpeditionStatus(fromStored(maj), today) === 'expiree') {
          journal.expirees.push({ id: p.id, nom: `${p.nom}${p.prenom ? ` ${p.prenom}` : ''}` });
        }
      }
      await store.put(maj);
    }
    await tx.objectStore('meta').put(journal, META_MIGRATION_STATUTS);
    return journal;
  });
}

/** Dernier journal de migration des statuts (ou `null`). */
export async function lireJournalMigrationStatuts(): Promise<JournalMigrationStatuts | null> {
  return transaction(['meta'], 'readonly', async (tx) => {
    const j = await tx.objectStore('meta').get(META_MIGRATION_STATUTS);
    return j && typeof j === 'object' && 'copieId' in j ? j : null;
  });
}

// ---------- Sauvegarde complète / restauration ----------

export type { DonneesCompletes } from './empreintes';

/** Lecture COHÉRENTE de toute la base (une seule transaction en lecture). */
export async function lireToutesLesDonnees(): Promise<DonneesCompletes> {
  return transaction(['tournees', 'persons', 'rues'], 'readonly', async (tx) => {
    const [tournees, persons, rues] = await Promise.all([
      tx.objectStore('tournees').getAll(),
      tx.objectStore('persons').getAll(),
      tx.objectStore('rues').getAll(),
    ]);
    const parId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
    return {
      tournees: tournees.map(fromStoredTournee).sort(parId),
      rues: rues.map((r) => fromStoredRue(r) as Rue & { tourneeId: string }).sort(parId),
      destinataires: persons.map((p) => fromStored(p) as Person & { tourneeId: string }).sort(parId),
    };
  });
}

/**
 * Base « vierge » : aucun destinataire, aucune rue. Les tournées éventuelles
 * sont toutes vides (ex. « Tournée principale » d'une installation neuve).
 */
export async function estBaseVierge(): Promise<{ vierge: boolean; tourneesVides: Tournee[] }> {
  return transaction(['tournees', 'persons', 'rues'], 'readonly', async (tx) => {
    const [nbPersons, nbRues, tournees] = await Promise.all([
      tx.objectStore('persons').count(),
      tx.objectStore('rues').count(),
      tx.objectStore('tournees').getAll(),
    ]);
    return { vierge: nbPersons === 0 && nbRues === 0, tourneesVides: tournees.map(fromStoredTournee) };
  });
}

/**
 * Restauration COMPLÈTE sur une base VIERGE uniquement (sinon refus) :
 * les tournées vides existantes sont remplacées par celles de la sauvegarde,
 * puis tournées, rues et destinataires sont écrits avec LEURS identifiants.
 * Une seule transaction : relecture et comparaison champ par champ, contrôle
 * des relations ; la moindre différence annule tout.
 * Le contenu doit avoir été validé au préalable (`analyserSauvegarde`).
 */
export async function restaurerSurBaseVierge(donnees: DonneesCompletes): Promise<void> {
  exigerEcrituresAutorisees();
  await transaction(['tournees', 'persons', 'rues', 'meta'], 'readwrite', async (tx) => {
    const [nbPersons, nbRues] = await Promise.all([
      tx.objectStore('persons').count(),
      tx.objectStore('rues').count(),
    ]);
    if (nbPersons !== 0 || nbRues !== 0) {
      throw new DataLayerError(
        'restauration-refusee',
        'La base contient déjà des données : la restauration complète n’est possible que sur une base vierge.',
      );
    }
    // Tournées existantes : toutes vides (vérifié ci-dessus) -> remplacées.
    for (const id of await tx.objectStore('tournees').getAllKeys()) {
      await tx.objectStore('tournees').delete(id);
    }
    for (const t of donnees.tournees) {
      await tx.objectStore('tournees').add({ ...t, nomNormalise: normalizeText(t.nom) });
    }
    for (const r of donnees.rues) {
      await tx.objectStore('rues').add(toStoredRue(r, r.tourneeId));
    }
    for (const p of donnees.destinataires) {
      await tx.objectStore('persons').add(toStored(p, p.tourneeId));
    }
    if (__migrationTestHooks.failDuringRestore) {
      throw new Error('Panne simulée pendant la restauration');
    }

    // Vérification : relecture complète = sauvegarde, champ par champ.
    const [tournees, persons, rues] = await Promise.all([
      tx.objectStore('tournees').getAll(),
      tx.objectStore('persons').getAll(),
      tx.objectStore('rues').getAll(),
    ]);
    const ecarts = [
      ...comparerEnregistrements(
        'Tournée',
        donnees.tournees as unknown as Record<string, unknown>[],
        tournees.map(fromStoredTournee) as unknown as Record<string, unknown>[],
      ),
      ...comparerEnregistrements(
        'Rue',
        donnees.rues as unknown as Record<string, unknown>[],
        rues.map(fromStoredRue) as unknown as Record<string, unknown>[],
      ),
      ...comparerEnregistrements(
        'Destinataire',
        donnees.destinataires as unknown as Record<string, unknown>[],
        persons.map(fromStored) as unknown as Record<string, unknown>[],
      ),
    ];
    if (ecarts.length > 0) {
      throw new DataLayerError('restauration-refusee', `Vérification échouée : ${ecarts.slice(0, 5).join(' ; ')}`);
    }
    const rapport = verifierRelations({
      tournees: tournees as unknown as Record<string, unknown>[],
      persons: persons as unknown as Record<string, unknown>[],
      rues: rues as unknown as Record<string, unknown>[],
    });
    if (rapport.erreurs.length > 0) {
      throw new DataLayerError(
        'restauration-refusee',
        `Relations invalides : ${rapport.erreurs.map((e) => e.detail).join(' ; ')}`,
      );
    }
    // La tournée active mémorisée n'existe plus : repli automatique au chargement.
    await tx.objectStore('meta').delete(META_TOURNEE_ACTIVE);
  });
}

/** Suffixe ajouté au nom d'une tournée restaurée « à côté ». */
export function suffixeRestauration(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `Restaurée le ${p(date.getDate())}/${p(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/**
 * Noms des tournées restaurées « à côté » : `Nom (Restaurée le JJ/MM/AAAA)`,
 * raccourci si besoin pour tenir en 60 caractères, et rendu unique (`, 2`,
 * `, 3`…) face aux tournées existantes ET aux autres tournées restaurées.
 * Pur : sert à l'aperçu comme à la restauration elle-même.
 */
export function nomsRestauration(
  aRestaurer: Pick<Tournee, 'id' | 'nom'>[],
  existantes: Pick<Tournee, 'nom'>[],
  date: Date,
): Map<string, string> {
  const pris = new Set(existantes.map((t) => normalizeText(t.nom)));
  const noms = new Map<string, string>();
  const suffixe = suffixeRestauration(date);
  for (const t of aRestaurer) {
    for (let n = 1; ; n++) {
      const fin = n === 1 ? ` (${suffixe})` : ` (${suffixe}, ${n})`;
      const place = LONGUEUR_MAX_NOM_TOURNEE - fin.length;
      const base = t.nom.length > place ? `${t.nom.slice(0, place - 1).trimEnd()}…` : t.nom;
      const nom = `${base}${fin}`;
      if (!pris.has(normalizeText(nom))) {
        pris.add(normalizeText(nom));
        noms.set(t.id, nom);
        break;
      }
    }
  }
  return noms;
}

export interface TourneeRestauree {
  idOrigine: string;
  nomOrigine: string;
  id: string;
  nom: string;
  destinataires: number;
  rues: number;
}

/**
 * Restauration « À CÔTÉ » (base contenant déjà des données) : chaque
 * tournée de la sauvegarde devient une NOUVELLE tournée (nom suffixé
 * « Restaurée le … »), avec de NOUVEAUX identifiants pour tournées, rues et
 * destinataires ; les relations destinataire -> rue sont reconstruites.
 * Les tournées existantes ne sont ni lues pour modification, ni modifiées.
 * UNE transaction : vérification champ par champ des données restaurées et
 * contrôle que les données existantes sont strictement inchangées ; la
 * moindre différence annule tout.
 * Une référence de rue déjà introuvable dans la sauvegarde est retirée
 * (`rueId: null`), car son ancien identifiant pourrait désigner une rue
 * d'une autre tournée de cet appareil.
 */
export async function restaurerACote(
  donnees: DonneesCompletes,
  date = new Date(),
  /** Rempli avec les correspondances ancien -> nouvel identifiant (boîtes aux lettres). */
  correspondances?: {
    idTournee: Map<string, string>;
    idRue: Map<string, string>;
    idBoite: Map<string, string>;
    idDestinataire?: Map<string, string>;
  },
): Promise<TourneeRestauree[]> {
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues'], 'readwrite', async (tx) => {
    const lireTout = async (): Promise<DonneesCompletes> => {
      const [tournees, persons, rues] = await Promise.all([
        tx.objectStore('tournees').getAll(),
        tx.objectStore('persons').getAll(),
        tx.objectStore('rues').getAll(),
      ]);
      return {
        tournees: tournees.map(fromStoredTournee),
        rues: rues.map((r) => fromStoredRue(r) as Rue & { tourneeId: string }),
        destinataires: persons.map((p) => fromStored(p) as Person & { tourneeId: string }),
      };
    };
    const avant = await lireTout();
    const noms = nomsRestauration(donnees.tournees, avant.tournees, date);

    const idTournee = correspondances?.idTournee ?? new Map<string, string>();
    const idRue = correspondances?.idRue ?? new Map<string, string>();
    // Boîtes aux lettres : nouveaux identifiants, regroupements conservés.
    const idBoite = correspondances?.idBoite ?? new Map<string, string>();
    const nouvelleBoite = (ancien: string) => {
      if (!idBoite.has(ancien)) idBoite.set(ancien, newId());
      return idBoite.get(ancien) as string;
    };
    for (const b of donnees.boites ?? []) nouvelleBoite(b.id);
    const attendu: DonneesCompletes = { tournees: [], rues: [], destinataires: [] };
    const creeLe = date.toISOString();

    for (const t of donnees.tournees) {
      const id = newId();
      idTournee.set(t.id, id);
      const nouvelle: Tournee = { id, nom: noms.get(t.id) as string, creeLe };
      attendu.tournees.push(nouvelle);
      await tx.objectStore('tournees').add({ ...nouvelle, nomNormalise: normalizeText(nouvelle.nom) });
    }
    for (const r of donnees.rues) {
      const id = newId();
      idRue.set(r.id, id);
      const nouvelle = { id, nom: r.nom, tourneeId: idTournee.get(r.tourneeId) as string };
      attendu.rues.push(nouvelle);
      await tx.objectStore('rues').add(toStoredRue(nouvelle, nouvelle.tourneeId));
    }
    for (const p of donnees.destinataires) {
      const tourneeId = idTournee.get(p.tourneeId) as string;
      const nouvelId = newId();
      correspondances?.idDestinataire?.set(p.id, nouvelId);
      const nouvelle = {
        ...p,
        id: nouvelId,
        tourneeId,
        rueId: p.rueId === null ? null : (idRue.get(p.rueId) ?? null),
        ...(p.boiteId ? { boiteId: nouvelleBoite(p.boiteId) } : {}),
      };
      attendu.destinataires.push(nouvelle);
      await tx.objectStore('persons').add(toStored(nouvelle, tourneeId));
    }
    if (__migrationTestHooks.failDuringRestore) {
      throw new Error('Panne simulée pendant la restauration');
    }

    // Vérification : existant inchangé + restauré conforme, champ par champ.
    const apres = await lireTout();
    const nouveauxIds = new Set([
      ...attendu.tournees.map((t) => t.id),
      ...attendu.rues.map((r) => r.id),
      ...attendu.destinataires.map((p) => p.id),
    ]);
    const anciens = {
      tournees: apres.tournees.filter((t) => !nouveauxIds.has(t.id)),
      rues: apres.rues.filter((r) => !nouveauxIds.has(r.id)),
      destinataires: apres.destinataires.filter((p) => !nouveauxIds.has(p.id)),
    };
    const restaures = {
      tournees: apres.tournees.filter((t) => nouveauxIds.has(t.id)),
      rues: apres.rues.filter((r) => nouveauxIds.has(r.id)),
      destinataires: apres.destinataires.filter((p) => nouveauxIds.has(p.id)),
    };
    if (empreinteDonnees(anciens) !== empreinteDonnees(avant)) {
      throw new DataLayerError('restauration-refusee', 'Vérification échouée : des données existantes auraient changé.');
    }
    const ecarts = [
      ...comparerEnregistrements('Tournée', attendu.tournees as never, restaures.tournees as never),
      ...comparerEnregistrements('Rue', attendu.rues as never, restaures.rues as never),
      ...comparerEnregistrements('Destinataire', attendu.destinataires as never, restaures.destinataires as never),
    ];
    if (ecarts.length > 0) {
      throw new DataLayerError('restauration-refusee', `Vérification échouée : ${ecarts.slice(0, 5).join(' ; ')}`);
    }
    const rapport = verifierRelations({
      tournees: apres.tournees as unknown as Record<string, unknown>[],
      persons: apres.destinataires as unknown as Record<string, unknown>[],
      rues: apres.rues as unknown as Record<string, unknown>[],
    });
    if (rapport.erreurs.length > 0) {
      throw new DataLayerError(
        'restauration-refusee',
        `Relations invalides : ${rapport.erreurs.map((e) => e.detail).join(' ; ')}`,
      );
    }

    return donnees.tournees.map((t) => {
      const id = idTournee.get(t.id) as string;
      return {
        idOrigine: t.id,
        nomOrigine: t.nom,
        id,
        nom: noms.get(t.id) as string,
        destinataires: attendu.destinataires.filter((p) => p.tourneeId === id).length,
        rues: attendu.rues.filter((r) => r.tourneeId === id).length,
      };
    });
  });
}

// ---------- Synchronisation serveur ----------

export interface ChangementsSynchronises {
  tournees: { ecrire: Tournee[]; supprimer: string[] };
  rues: { ecrire: (Rue & { tourneeId: string })[]; supprimer: string[] };
  destinataires: { ecrire: (Person & { tourneeId: string })[]; supprimer: string[] };
}

/**
 * Applique des données reçues du serveur, en UNE transaction : écritures
 * (identifiants conservés), puis suppressions (une tournée supprimée emporte
 * ses rues et destinataires). Le cloisonnement est revérifié : une fiche ne
 * peut référencer qu'une rue de SA tournée. Toute anomalie annule tout.
 * Utilisé UNIQUEMENT par le moteur de synchronisation (src/sync).
 */
export async function appliquerChangementsSynchronises(c: ChangementsSynchronises): Promise<void> {
  exigerEcrituresAutorisees();
  await transaction(['tournees', 'persons', 'rues', 'meta'], 'readwrite', async (tx) => {
    for (const t of c.tournees.ecrire) {
      exigerIdTournee(t.id);
      await tx.objectStore('tournees').put({ ...fromStoredTournee({ ...t, nomNormalise: '' }), nomNormalise: normalizeText(t.nom) });
    }
    for (const r of c.rues.ecrire) {
      await exigerTournee(tx, r.tourneeId);
      const existante = await tx.objectStore('rues').get(r.id);
      if (existante && existante.tourneeId !== r.tourneeId) {
        throw new DataLayerError('hors-tournee', 'Une rue ne peut pas changer de tournée.');
      }
      await tx.objectStore('rues').put(toStoredRue(r, r.tourneeId));
    }
    for (const p of c.destinataires.ecrire) {
      await exigerTournee(tx, p.tourneeId);
      const existant = await tx.objectStore('persons').get(p.id);
      if (existant && existant.tourneeId !== p.tourneeId) {
        throw new DataLayerError('hors-tournee', 'Un destinataire ne peut pas changer de tournée.');
      }
      if (p.rueId) {
        const rue = await tx.objectStore('rues').get(p.rueId);
        if (rue && rue.tourneeId !== p.tourneeId) {
          throw new DataLayerError('relation-inter-tournees', 'Relation entre deux tournées refusée.');
        }
      }
      await tx.objectStore('persons').put(toStored(p, p.tourneeId));
    }
    for (const id of c.destinataires.supprimer) await tx.objectStore('persons').delete(id);
    for (const id of c.rues.supprimer) await tx.objectStore('rues').delete(id);
    for (const id of c.tournees.supprimer) {
      await supprimerParTournee(tx, 'persons', id);
      await supprimerParTournee(tx, 'rues', id);
      await tx.objectStore('tournees').delete(id);
      if ((await tx.objectStore('meta').get(META_TOURNEE_ACTIVE)) === id) {
        await tx.objectStore('meta').delete(META_TOURNEE_ACTIVE);
      }
    }
    if ((await tx.objectStore('tournees').count()) === 0) {
      throw new DataLayerError('derniere-tournee', 'La synchronisation ne peut pas supprimer la dernière tournée.');
    }
  }, true);
}

/**
 * Ré-identifie une tournée dont des identifiants ne sont pas des UUID
 * (données créées hors contexte sécurisé par une ancienne version) avant son
 * PARTAGE : nouveaux UUID pour la tournée, ses rues et ses destinataires,
 * relations destinataire -> rue reconstruites, préférence « tournée active »
 * suivie. Une seule transaction ; aucune donnée n'est perdue. Renvoie
 * l'identifiant (éventuellement nouveau) de la tournée.
 */
export async function reidentifierTourneeSiNecessaire(tourneeId: string): Promise<string> {
  exigerIdTournee(tourneeId);
  exigerEcrituresAutorisees();
  return transaction(['tournees', 'persons', 'rues', 'meta'], 'readwrite', async (tx) => {
    const tournee = await exigerTournee(tx, tourneeId);
    const rues = await tx.objectStore('rues').index('tourneeId').getAll(tourneeId);
    const persons = await tx.objectStore('persons').index('tourneeId').getAll(tourneeId);
    const conforme =
      estUuid(tournee.id) && rues.every((r) => estUuid(r.id)) && persons.every((p) => estUuid(p.id));
    if (conforme) return tourneeId;
    const nouvelleTournee = estUuid(tournee.id) ? tournee.id : newId();
    const idRue = new Map(rues.map((r) => [r.id, estUuid(r.id) ? r.id : newId()]));
    if (nouvelleTournee !== tournee.id) {
      await tx.objectStore('tournees').add({ ...tournee, id: nouvelleTournee });
    }
    for (const r of rues) {
      await tx.objectStore('rues').delete(r.id);
      await tx.objectStore('rues').put({ ...r, id: idRue.get(r.id) as string, tourneeId: nouvelleTournee });
    }
    for (const p of persons) {
      await tx.objectStore('persons').delete(p.id);
      await tx.objectStore('persons').put({
        ...p,
        id: estUuid(p.id) ? p.id : newId(),
        tourneeId: nouvelleTournee,
        rueId: p.rueId ? (idRue.get(p.rueId) ?? p.rueId) : (p.rueId ?? null),
      });
    }
    if (nouvelleTournee !== tournee.id) {
      await tx.objectStore('tournees').delete(tournee.id);
      if ((await tx.objectStore('meta').get(META_TOURNEE_ACTIVE)) === tournee.id) {
        await tx.objectStore('meta').put(nouvelleTournee, META_TOURNEE_ACTIVE);
      }
    }
    return nouvelleTournee;
  });
}

// ---------- Recherche ----------

/**
 * Recherche principale, limitée à UNE tournée, sur le nom et le prénom
 * (voir `rechercherDestinataires`) ; accepte aussi une partie du nom.
 */
export async function searchByNom(tourneeId: string, query: string): Promise<Person[]> {
  exigerIdTournee(tourneeId);
  if (normalizeText(query) === '') return [];
  return rechercherDestinataires(await getPersons(tourneeId), query, true);
}

// ---------- Fusion de doublons (mode local / tournée non partagée) ----------

/** Préfixe des historiques de fusion dans le magasin `meta`. */
const PREFIXE_FUSION = 'fusion-destinataires:';
/** Annulation possible pendant 30 jours. */
export const JOURS_ANNULATION_FUSION = 30;

export interface FusionLocale {
  id: string;
  tourneeId: string;
  conserve: string;
  retires: string[];
  /** Fiches telles qu'affichées dans l'aperçu (identifiant -> fiche). */
  avant: Record<string, Person>;
  finale: Person;
}

export type StatutFusionLocale = 'applique' | 'deja-applique' | 'modifie' | 'introuvable' | 'erreur';

const ligneDe = (p: Person, tourneeId: string) => ligneDestinataire({ ...p, tourneeId });
const annulable = (h: HistoriqueFusionLocale, maintenant = Date.now()) =>
  h.annuleeLe === null && maintenant - Date.parse(h.le) <= JOURS_ANNULATION_FUSION * 86_400_000;

/**
 * UNE fusion = UNE transaction : vérification que les fiches n'ont pas
 * changé depuis l'aperçu, fiche finale enregistrée (identifiant conservé),
 * historique complet, PUIS retrait des fiches redondantes. Tout ou rien.
 */
export async function fusionnerDestinatairesLocal(f: FusionLocale): Promise<{ statut: StatutFusionLocale; modifiees?: string[] }> {
  exigerEcrituresAutorisees();
  exigerIdTournee(f.tourneeId);
  if (f.retires.length === 0 || f.retires.includes(f.conserve) || f.finale.id !== f.conserve) {
    throw new DataLayerError('confirmation-invalide', 'Fusion invalide.');
  }
  return transaction(['persons', 'meta'], 'readwrite', async (tx) => {
    if (await tx.objectStore('meta').get(PREFIXE_FUSION + f.id)) return { statut: 'deja-applique' as const };
    const ids = [f.conserve, ...f.retires];
    const stockees = await Promise.all(ids.map((id) => tx.objectStore('persons').get(id)));
    if (stockees.some((s) => !s)) return { statut: 'introuvable' as const };
    const fiches = stockees as StoredPerson[];
    if (fiches.some((s) => s.tourneeId !== f.tourneeId)) throw new DataLayerError('relation-inter-tournees', 'Fiches de tournées différentes : fusion impossible.');
    const modifiees = fiches
      .filter((s) => !f.avant[s.id] || !egal('destinataires', ligneDe(fromStored(s), f.tourneeId), ligneDe(f.avant[s.id], f.tourneeId)))
      .map((s) => s.id);
    if (modifiees.length) return { statut: 'modifie' as const, modifiees };
    const conserve = fiches[0];
    const finale = toStored({ ...f.finale, id: f.conserve }, f.tourneeId);
    // Champs non gérés par la fusion (futurs champs compris) : ceux de la fiche conservée.
    await tx.objectStore('persons').put({ ...conserve, ...finale });
    const historique: HistoriqueFusionLocale = {
      type: 'fusion-destinataires',
      id: f.id,
      tourneeId: f.tourneeId,
      le: new Date().toISOString(),
      conserve: f.conserve,
      retires: f.retires,
      originaux: Object.fromEntries(fiches.map((s) => [s.id, { ...s } as unknown as Record<string, unknown>])),
      apres: ligneDe(fromStored({ ...conserve, ...finale }), f.tourneeId),
      annuleeLe: null,
    };
    await tx.objectStore('meta').put(historique, PREFIXE_FUSION + f.id);
    for (const id of f.retires) await tx.objectStore('persons').delete(id);
    return { statut: 'applique' as const };
  });
}

export async function lireFusionsLocales(tourneeId: string | null): Promise<(HistoriqueFusionLocale & { annulable: boolean })[]> {
  const db = await getDB();
  const tx = db.transaction('meta', 'readonly');
  const cles = (await tx.store.getAllKeys()).filter((k) => String(k).startsWith(PREFIXE_FUSION));
  const tous = (await Promise.all(cles.map((k) => tx.store.get(k)))) as HistoriqueFusionLocale[];
  return tous
    .filter((h) => h && (tourneeId === null || h.tourneeId === tourneeId))
    .filter((h) => Date.now() - Date.parse(h.le) <= JOURS_ANNULATION_FUSION * 86_400_000)
    .map((h) => ({ ...h, annulable: annulable(h) }))
    .sort((a, b) => b.le.localeCompare(a.le));
}

export type StatutAnnulationLocale = 'annulee' | 'modifie-depuis' | 'deja-annulee' | 'delai-depasse' | 'introuvable' | 'conservee-supprimee';

/**
 * ANNULATION d'une fusion locale : fiches retirées restaurées à l'identique ;
 * fiche conservée remise dans son état d'origine SAUF les groupes de champs
 * modifiés depuis la fusion, jamais écrasés (signalés d'abord, puis
 * conservés si `conserverRecentes`).
 */
export async function annulerFusionLocale(
  id: string,
  conserverRecentes: boolean,
): Promise<{ statut: StatutAnnulationLocale; groupes?: string[] }> {
  exigerEcrituresAutorisees();
  return transaction(['persons', 'meta'], 'readwrite', async (tx) => {
    const h = (await tx.objectStore('meta').get(PREFIXE_FUSION + id)) as HistoriqueFusionLocale | undefined;
    if (!h) return { statut: 'introuvable' as const };
    if (h.annuleeLe !== null) return { statut: 'deja-annulee' as const };
    if (!annulable(h)) return { statut: 'delai-depasse' as const };
    const actuelle = await tx.objectStore('persons').get(h.conserve);
    if (!actuelle) return { statut: 'conservee-supprimee' as const };
    const ligneActuelle = ligneDe(fromStored(actuelle), h.tourneeId);
    const origine = ligneDe(fromStored(h.originaux[h.conserve] as unknown as StoredPerson), h.tourneeId);
    const groupes = Object.entries(GROUPES.destinataires);
    const recents = groupes
      .filter(([, champs]) => JSON.stringify(valeursGroupe(ligneActuelle, champs)) !== JSON.stringify(valeursGroupe(h.apres, champs)))
      .map(([nom]) => nom);
    if (recents.length && !conserverRecentes) return { statut: 'modifie-depuis' as const, groupes: recents };
    const ligne: Record<string, unknown> = { ...ligneActuelle };
    for (const [nom, champs] of groupes) {
      if (!recents.includes(nom)) Object.assign(ligne, valeursGroupe(origine, champs));
    }
    await tx.objectStore('persons').put({ ...actuelle, ...toStored(destinataireDepuisLigne(ligne), h.tourneeId) });
    for (const rid of h.retires) {
      if (!(await tx.objectStore('persons').get(rid))) {
        await tx.objectStore('persons').put(h.originaux[rid] as unknown as StoredPerson);
      }
    }
    await tx.objectStore('meta').put({ ...h, annuleeLe: new Date().toISOString() }, PREFIXE_FUSION + id);
    return { statut: 'annulee' as const, groupes: recents };
  });
}
