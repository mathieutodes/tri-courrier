import { useSyncExternalStore } from 'react';
import {
  annulerFusionLocale,
  fusionnerDestinatairesLocal,
  lireFusionsLocales,
  countTournee,
  deleteTournee,
  getPersons,
  getRues,
  listTournees,
  reidentifierTourneeSiNecessaire,
  surModificationLocale,
  updatePerson,
} from '../db/database';
import { changerTournee, chargerTournees, definirFiltreTournees, getEtatTournees } from '../db/tourneeStore';
import { refreshPersons } from '../db/personStore';
import { refreshRues } from '../db/rueStore';
import type { Tournee } from '../types/tournee';
import { normalizeText } from '../utils/normalizeText';
import {
  depotIndexedDB,
  metaIndexedDB,
  stockageAccesIndexedDB,
  type StockageAcces,
} from './adaptateursIndexedDB';
import {
  definirMotDePasseLocal,
  definirMotDePasseLocalEssai,
  fermerSessionLocale,
  motDePasseLocalDefini,
  sessionLocaleJusqua,
  verifierMotDePasseLocal,
} from './adminLocal';
import { lireConfiguration, type Configuration, type ModeSync } from './configuration';
import { estApplicationInstallee, plateforme } from '../utils/plateforme';
import {
  ErreurServeur,
  type AlerteServeur,
  type AppareilServeur,
  type ConflitLocal,
  type DepotLocal,
  type EtatPersistant,
  type MetaSync,
  type ServeurAcces,
  type RoleTelephone,
  type ServeurSync,
  type TourneeProposee,
} from './contrats';
import { destinataireDepuisLigne, donneesSync, ligneDestinataire, type TableSync } from './modele';
import type { Person } from '../types/person';
import type { AnomalieClassee } from './anomalies';
import { MoteurSync, type EtatSync } from './moteur';
import { demarrerPlanificateur } from './planificateur';
import { ClientSupabase } from './supabase';

/**
 * Point d'entrée de la synchronisation et de l'administration.
 *
 * - Mode `local` (aucune configuration) : rien ne se synchronise ; la page
 *   ADMIN est protégée par un mot de passe LOCAL (protection d'affichage).
 * - Mode serveur : les facteurs n'ont RIEN à saisir. Le téléphone est inscrit
 *   une fois par l'administrateur (lien individuel à usage unique). Toutes les
 *   tournées sont communes. La page ADMIN exige le mot de passe vérifié par le
 *   SERVEUR (session de 12 h), qui impose aussi les permissions.
 * - Révocation (téléphone retiré, inactif plus de 90 jours…) : dès que le
 *   serveur la signale, les données synchronisées sont verrouillées (masquées),
 *   sans rien supprimer. Une coupure réseau ne verrouille JAMAIS.
 */

export type EtatAcces = 'inscrit' | 'non-inscrit' | 'revoque';

export interface EtatControleur {
  mode: ModeSync;
  pret: boolean;
  acces: EtatAcces;
  /** Session administrateur (serveur, ou locale en mode local). */
  admin: { actif: boolean; jusqua: string | null };
  /** Mode local : le mot de passe ADMIN local reste à créer. */
  motDePasseLocalAInitialiser: boolean;
  relie: boolean;
  /** Tournées présentes sur le téléphone avant son inscription, jamais envoyées. */
  donneesNonEnvoyees: string[];
  /** Résultat de la dernière tentative d'inscription par lien. */
  messageInscription: { ok: boolean; texte: string } | null;
  /**
   * Lien d'invitation OUVERT sur ce téléphone, jamais consommé par sa seule
   * ouverture : l'inscription attend une validation explicite (voir
   * `InvitationRecue`), de préférence dans l'application installée.
   */
  lienRecu: string | null;
  /** Téléphone de facteur : SA tournée, la seule accessible (`null` : ADMIN ou mode local). */
  tourneeFixe: string | null;
  /** Téléphone inscrit sans tournée : aucune donnée accessible avant ce choix. */
  choixTourneeRequis: boolean;
  /**
   * Téléphone ROULEUR (hors session ADMIN) : toutes les tournées, droits d'un
   * facteur, sélecteur de tournée libre. Décidé par le SERVEUR.
   */
  rouleur: boolean;
  /**
   * Tournées entièrement reçues du serveur (ou propres au téléphone). `null` :
   * aucune restriction (mode local, version antérieure). Une tournée absente
   * n'est jamais présentée comme vide : « pas encore téléchargée ».
   */
  tourneesTelechargees: string[] | null;
  /**
   * Session ADMIN tout juste terminée : la tournée de ce téléphone n'est pas
   * encore réappliquée, aucune liste ne doit être montrée d'ici là.
   */
  perimetreEnCours?: boolean;
  sync: EtatSync;
}

const SYNC_INITIAL: EtatSync = {
  statut: 'non-relie',
  enAttente: 0,
  derniereSynchro: null,
  erreur: null,
  conflitsNonLus: 0,
  confirmations: {},
  horsTournee: 0,
  transmises: 0,
};

const ETAT_INITIAL: EtatControleur = {
  mode: 'local',
  pret: false,
  acces: 'non-inscrit',
  admin: { actif: false, jusqua: null },
  motDePasseLocalAInitialiser: false,
  relie: false,
  donneesNonEnvoyees: [],
  messageInscription: null,
  lienRecu: null,
  tourneeFixe: null,
  choixTourneeRequis: false,
  rouleur: false,
  tourneesTelechargees: null,
  sync: SYNC_INITIAL,
};

const CLE_INSCRIPTION_EN_ATTENTE = 'tri-courrier.inscription-en-attente';
/** Invitation ouverte dans le navigateur, à valider dans l'application installée. */
const CLE_INVITATION_RECUE = 'tri-courrier.invitation-recue';
const DUREE_INVITATION_MS = 15 * 60_000;
const PREFIXE_LIEN = '#/inscription/';

let etat: EtatControleur = ETAT_INITIAL;
const ecouteurs = new Set<() => void>();
let moteur: MoteurSync | null = null;
let serveur: (ServeurSync & ServeurAcces) | null = null;
let depot: DepotLocal = depotIndexedDB;
let stockageAcces: StockageAcces = stockageAccesIndexedDB;
let arreterPlanificateur: (() => void) | null = null;
let avecPlanificateur = true;
let minuterieAdmin: ReturnType<typeof setTimeout> | null = null;
let cleFiltreAppliquee = 'libre';
let revocationEnCours = false;
let reessaiInscription: (() => void) | null = null;

function maj(partiel: Partial<EtatControleur>): void {
  if (moteur && etat.admin.actif && partiel.admin?.actif === false) partiel = { ...partiel, perimetreEnCours: true };
  etat = { ...etat, ...partiel };
  for (const e of ecouteurs) e();
}

export function getEtatControleur(): EtatControleur {
  return etat;
}

export function subscribeControleur(e: () => void): () => void {
  ecouteurs.add(e);
  return () => {
    ecouteurs.delete(e);
  };
}

export function useEtatControleur(): EtatControleur {
  return useSyncExternalStore(subscribeControleur, getEtatControleur, getEtatControleur);
}

export interface OptionsDemarrage {
  config?: Configuration;
  serveur?: ServeurSync & ServeurAcces;
  depot?: DepotLocal;
  meta?: MetaSync;
  stockageAcces?: StockageAcces;
  /** Déclencheurs automatiques (désactivables dans les tests). */
  planificateur?: boolean;
  /** Adresse courante (pour lire un lien d'inscription). */
  hash?: string;
}

function lireStockage(cle: string): string | null {
  try {
    return localStorage.getItem(cle);
  } catch {
    return null;
  }
}

function ecrireStockage(cle: string, v: string | null): void {
  try {
    if (v === null) localStorage.removeItem(cle);
    else localStorage.setItem(cle, v);
  } catch {
    // stockage indisponible
  }
}

/** À appeler une fois au démarrage, AVANT l'affichage (verrouillage immédiat). */
export async function demarrerSynchronisation(options: OptionsDemarrage = {}): Promise<void> {
  const config = options.config ?? lireConfiguration();
  if (config.mode === 'local') {
    if (import.meta.env.DEV && __MDP_ADMIN_ESSAI__) definirMotDePasseLocalEssai(__MDP_ADMIN_ESSAI__);
    const jusqua = sessionLocaleJusqua();
    maj({
      ...ETAT_INITIAL,
      mode: 'local',
      pret: true,
      admin: { actif: jusqua !== null, jusqua },
      motDePasseLocalAInitialiser: !motDePasseLocalDefini(),
    });
    programmerExpirationAdmin();
    return;
  }
  depot = options.depot ?? depotIndexedDB;
  stockageAcces = options.stockageAcces ?? stockageAccesIndexedDB;
  avecPlanificateur = options.planificateur ?? true;
  if (options.serveur) {
    serveur = options.serveur;
  } else if (config.mode === 'supabase' && config.supabase) {
    serveur = new ClientSupabase(config.supabase);
  } else if (import.meta.env.DEV && config.mode === 'simule') {
    const { creerServeurSimule } = await import('./simulation/navigateur');
    serveur = await creerServeurSimule();
  }
  if (!serveur) {
    maj({ ...ETAT_INITIAL, mode: 'local', pret: true });
    return;
  }
  moteur = new MoteurSync({ serveur, depot, meta: options.meta ?? metaIndexedDB });
  moteur.abonner(surEtatMoteur);

  const acces = await stockageAcces.lire();
  const adminValide = acces.adminJusqua !== null && Date.parse(acces.adminJusqua) > Date.now();
  maj({
    mode: config.mode,
    acces: acces.revoque ? 'revoque' : acces.autorise ? 'inscrit' : 'non-inscrit',
    admin: { actif: adminValide, jusqua: adminValide ? acces.adminJusqua : null },
  });
  await actualiserEtatPersistant();
  maj({ pret: true });
  programmerExpirationAdmin();
  if (etat.acces === 'inscrit') lancerPlanificateur();

  // Lien d'invitation ouvert : présenté, jamais utilisé sans validation.
  const hash = options.hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  if (typeof window !== 'undefined' && !options.hash) {
    // Application déjà ouverte : le lien n'y arrive que par l'adresse.
    window.addEventListener('hashchange', surLienOuvert);
  }
  if (hash.startsWith(PREFIXE_LIEN)) {
    recevoirLien(hash);
    if (typeof window !== 'undefined' && !options.hash) window.location.hash = '/';
    return;
  }
  // Inscription déjà VALIDÉE, en attente du réseau.
  const enAttente = lireStockage(CLE_INSCRIPTION_EN_ATTENTE);
  if (enAttente) reprendreInscription(enAttente);
  else if (estApplicationInstallee() && etat.acces !== 'inscrit') {
    const jeton = lireInvitationRecue();
    if (jeton) maj({ lienRecu: lienDepuisJeton(jeton) });
  }
}

function surLienOuvert(): void {
  const hash = window.location.hash;
  if (!hash.startsWith(PREFIXE_LIEN)) return;
  recevoirLien(hash);
  window.location.hash = '/';
}

function recevoirLien(hash: string): void {
  const jeton = jetonDepuisTexte(hash);
  if (!jeton) return;
  // Android : navigateur et application installée partagent ce stockage ;
  // l'application proposera l'inscription à son ouverture.
  if (plateforme() !== 'ios') {
    ecrireStockage(CLE_INVITATION_RECUE, JSON.stringify({ jeton, le: Date.now() }));
  }
  maj({ lienRecu: lienDepuisJeton(jeton), messageInscription: null });
}

function lireInvitationRecue(): string | null {
  try {
    const v = JSON.parse(lireStockage(CLE_INVITATION_RECUE) ?? 'null') as { jeton: string; le: number } | null;
    if (v && Date.now() - v.le < DUREE_INVITATION_MS) return jetonDepuisTexte(v.jeton);
  } catch {
    // contenu illisible : ignoré
  }
  ecrireStockage(CLE_INVITATION_RECUE, null);
  return null;
}

/**
 * Ferme la fenêtre d'invitation SANS utiliser le lien. `oublier` : l'application
 * installée ne le proposera plus.
 */
export function fermerInvitationRecue(oublier: boolean): void {
  if (oublier) ecrireStockage(CLE_INVITATION_RECUE, null);
  maj({ lienRecu: null });
}

function lienDepuisJeton(jeton: string): string {
  const base = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '';
  return `${base}${PREFIXE_LIEN}${jeton}`;
}

/** Jeton extrait d'un lien d'inscription collé (ou du jeton seul). */
export function jetonDepuisTexte(texte: string): string | null {
  const t = texte.trim();
  const m = /#\/inscription\/([0-9a-f]{16,200})/i.exec(t) ?? /^([0-9a-f]{16,200})$/i.exec(t);
  return m ? m[1].toLowerCase() : null;
}

/** Repère d'une inscription de ROULEUR (aucune tournée) en attente du réseau. */
const SANS_TOURNEE = 'rouleur';

/** Inscription VALIDÉE (« jeton|tournée » ou « jeton|rouleur »), en attente du réseau. */
function reprendreInscription(valeur: string): void {
  const [jeton, tourneeId] = valeur.split('|');
  if (tourneeId) {
    void inscrireAvecJeton(jeton, tourneeId === SANS_TOURNEE ? null : tourneeId);
    return;
  }
  // Validée par une version antérieure, sans tournée : à choisir.
  ecrireStockage(CLE_INSCRIPTION_EN_ATTENTE, null);
  maj({ lienRecu: lienDepuisJeton(jeton) });
}

const MESSAGES_INSCRIPTION: Record<string, string> = {
  'lien-invalide':
    'Ce lien d’inscription n’est plus valable (déjà utilisé ou expiré). Demandez-en un nouveau à l’administrateur.',
  'trop-de-tentatives': 'Trop de tentatives d’inscription. Patientez puis demandez un nouveau lien.',
  'verrouillage-temporaire': 'Trop de tentatives d’inscription. Patientez puis demandez un nouveau lien.',
  'tournee-invalide': 'Cette tournée n’existe plus. Choisissez-en une autre : l’invitation n’a pas été utilisée.',
};

/** Invitation valide : son rôle (attribué par l'ADMIN) et, pour un facteur, les tournées à choisir. */
export interface InscriptionProposee {
  role: RoleTelephone;
  tournees: TourneeProposee[];
}

/**
 * Première étape de l'inscription : rôle de l'invitation et tournées
 * proposées par le serveur (identifiants et noms seulement). L'invitation
 * n'est PAS utilisée. Un ROULEUR n'a aucune tournée à choisir.
 * `null` : impossible, `messageInscription` l'explique.
 */
export async function preparerInscription(texte: string): Promise<InscriptionProposee | null> {
  const jeton = jetonDepuisTexte(texte);
  let erreur = 'La synchronisation n’est pas configurée sur ce téléphone.';
  if (!jeton) {
    erreur = 'Ce texte n’est pas un lien d’inscription Tri Courrier.';
  } else if (serveur) {
    try {
      const r = await serveur.tourneesPourInscription(jeton);
      const role: RoleTelephone = r.role === 'rouleur' ? 'rouleur' : 'facteur';
      if (r.ok && (role === 'rouleur' || (r.tournees && r.tournees.length > 0))) {
        maj({ messageInscription: null });
        return { role, tournees: role === 'rouleur' ? [] : (r.tournees ?? []) };
      }
      erreur = r.ok
        ? 'Aucune tournée n’existe encore : l’administrateur doit d’abord en créer une.'
        : (MESSAGES_INSCRIPTION[r.raison ?? ''] ?? 'Inscription refusée.');
    } catch (e) {
      erreur =
        e instanceof ErreurServeur && e.code === 'reseau'
          ? 'Connexion Internet nécessaire pour choisir votre tournée. Réessayez avec le même lien.'
          : 'L’inscription n’a pas pu aboutir. Réessayez avec le même lien dans un instant.';
    }
  }
  maj({ messageInscription: { ok: false, texte: erreur } });
  return null;
}

/** Seconde étape : inscription et affectation (`null` : rouleur), validées ensemble par le serveur. */
export async function inscrireAvecLienColle(texte: string, tourneeId: string | null): Promise<{ ok: boolean; texte: string }> {
  const jeton = jetonDepuisTexte(texte);
  if (!jeton) {
    const m = { ok: false, texte: 'Ce texte n’est pas un lien d’inscription Tri Courrier.' };
    maj({ messageInscription: m });
    return m;
  }
  return inscrireAvecJeton(jeton, tourneeId);
}

/** Téléphone déjà inscrit, sans tournée : liste proposée par le serveur. */
export async function tourneesAChoisir(): Promise<TourneeProposee[]> {
  const r = await exigerServeur().tourneesAChoisir();
  // Affecté entre-temps par l'administrateur : la synchronisation l'applique.
  if (!r.ok) await synchroniserMaintenant();
  return r.tournees ?? [];
}

/** Choix UNIQUE (ensuite, seul l'administrateur peut le changer). */
export async function choisirTournee(tourneeId: string): Promise<void> {
  const r = await exigerServeur().choisirTournee(tourneeId);
  if (!r.ok && r.raison === 'tournee-invalide') throw new Error(MESSAGES_INSCRIPTION['tournee-invalide']);
  await synchroniserMaintenant();
  await actualiserEtatPersistant();
}

/** ADMIN : réaffecte un téléphone, sans réinscription. */
export function affecterTournee(userId: string, tourneeId: string): Promise<void> {
  return exigerServeur().affecterTournee(userId, tourneeId);
}

/**
 * ADMIN : change le rôle d'un téléphone (facteur : tournée obligatoire),
 * sans réinscription ; le téléphone l'applique à sa prochaine synchronisation.
 */
export function definirRoleTelephone(userId: string, role: RoleTelephone, tourneeId: string | null): Promise<void> {
  return exigerServeur().definirRole(userId, role, tourneeId);
}

/** Vrai si la tournée est entièrement reçue (sinon : ne jamais conclure « aucun »). */
export function useTourneeTelechargee(tourneeId: string | null | undefined): boolean {
  return estTelechargee(useEtatControleur(), tourneeId);
}

/** Tournée entièrement reçue (sinon : « pas encore téléchargée », jamais « vide »). */
export function estTelechargee(e: Pick<EtatControleur, 'tourneesTelechargees'>, tourneeId: string | null | undefined): boolean {
  if (e.tourneesTelechargees === null) return true;
  return !!tourneeId && e.tourneesTelechargees.includes(tourneeId);
}

function lancerPlanificateur(): void {
  if (!moteur) return;
  if (!avecPlanificateur) {
    void moteur.synchroniser();
    return;
  }
  arreterPlanificateur?.();
  arreterPlanificateur = demarrerPlanificateur(moteur, { abonnerModifications: surModificationLocale });
}

function arreterSynchronisationAuto(): void {
  arreterPlanificateur?.();
  arreterPlanificateur = null;
}

function programmerExpirationAdmin(): void {
  if (minuterieAdmin) clearTimeout(minuterieAdmin);
  minuterieAdmin = null;
  const j = etat.admin.jusqua;
  if (!j) return;
  const reste = Date.parse(j) - Date.now();
  if (reste <= 0) {
    maj({ admin: { actif: false, jusqua: null } });
    return;
  }
  minuterieAdmin = setTimeout(() => {
    // Fin de session : le téléphone retrouve SA tournée (affichage immédiat,
    // puis nettoyage confirmé par le serveur).
    maj({ admin: { actif: false, jusqua: null } });
    void actualiserEtatPersistant().then(() => synchroniserMaintenant());
  }, Math.min(reste, 2 ** 31 - 1));
}

/** Tournées jamais envoyées et VIDES (ni destinataire ni rue). */
async function tourneesVides(ids: string[]): Promise<string[]> {
  const r = await Promise.all(
    ids.map(async (id) => {
      try {
        const c = await countTournee(id);
        return c.destinataires + c.rues === 0 ? id : null;
      } catch {
        return null;
      }
    }),
  );
  return r.filter((id): id is string => id !== null);
}

/**
 * Relit l'état persistant du moteur et (ré)applique le filtre d'affichage :
 *  - téléphone révoqué : seules ses propres données jamais envoyées restent
 *    visibles (les données communes sont verrouillées, jamais supprimées) ;
 *  - toutes les tournées sont communes : une tournée jamais envoyée et VIDE
 *    (ex. « Tournée principale » créée à l'installation) est simplement
 *    masquée dès qu'une autre tournée est visible — elle n'est pas supprimée.
 */
let fileActualisation: Promise<unknown> = Promise.resolve();

function actualiserEtatPersistant(): Promise<EtatPersistant | null> {
  // Exécutions SÉRIALISÉES : chaque recalcul part de l'état courant, après le
  // précédent ; un recalcul ancien ne peut jamais terminer après un récent et
  // rétablir un filtre périmé.
  const r = fileActualisation.then(actualiserEtatPersistantMaintenant, actualiserEtatPersistantMaintenant);
  fileActualisation = r.catch(() => {});
  return r;
}

async function actualiserEtatPersistantMaintenant(): Promise<EtatPersistant | null> {
  if (!moteur) return null;
  const adminAuDebut = etat.admin.actif;
  const e = await moteur.lireEtat();
  const relie = e.curseur !== null;
  const nonEnvoyees = new Set(e.tourneesNonPartagees);
  const vides = new Set(relie ? await tourneesVides(e.tourneesNonPartagees) : []);
  const utiles = e.tourneesNonPartagees.filter((id) => !vides.has(id));
  maj({ relie, donneesNonEnvoyees: utiles });
  const verrouiller = etat.acces !== 'inscrit' && relie;
  // Téléphone de facteur : le SERVEUR décide de sa tournée. Après une session
  // ADMIN terminée hors connexion, la tournée d'affectation connue s'applique.
  const facteur = etat.acces === 'inscrit' && !etat.admin.actif;
  const p = e.perimetre;
  // ROULEUR : toutes les tournées (aussi juste après une session ADMIN
  // terminée hors connexion, d'après le dernier rôle indiqué par le serveur).
  const rouleur = facteur && (p === 'rouleur' || (p === 'tout' && e.role === 'rouleur'));
  const choixTourneeRequis = facteur && p === 'aucun';
  const tourneeFixe =
    facteur && !rouleur && p && p !== 'aucun' ? (p === 'tout' ? (e.tourneeAffectee ?? null) : p) : null;
  const tourneesTelechargees =
    relie && etat.acces === 'inscrit' && e.tourneesTelechargees ? [...e.tourneesTelechargees, ...utiles] : null;
  maj({ choixTourneeRequis, tourneeFixe, rouleur, tourneesTelechargees });
  let filtre: ((t: Tournee) => boolean) | null = null;
  let cleFiltre = 'libre';
  if (choixTourneeRequis) {
    cleFiltre = 'aucune';
    filtre = () => false;
  } else if (tourneeFixe) {
    cleFiltre = `f:${tourneeFixe}`;
    filtre = (t) => t.id === tourneeFixe;
  } else if (verrouiller) {
    cleFiltre = `v:${[...utiles].sort().join(',')}`;
    filtre = (t) => nonEnvoyees.has(t.id) && !vides.has(t.id);
  } else if (relie && vides.size > 0) {
    const autres = (await listTournees()).some((t) => !vides.has(t.id));
    if (autres) {
      cleFiltre = `m:${[...vides].sort().join(',')}`;
      filtre = (t) => !vides.has(t.id);
    }
  }
  if (cleFiltre !== cleFiltreAppliquee) {
    cleFiltreAppliquee = cleFiltre;
    await definirFiltreTournees(filtre);
  }
  // Calcul commencé avant la fin de session : le suivant fera foi.
  if (etat.perimetreEnCours && adminAuDebut === etat.admin.actif) maj({ perimetreEnCours: false });
  return e;
}

function surEtatMoteur(): void {
  if (!moteur) return;
  const s = moteur.etat;
  maj({ sync: s });
  if (s.statut === 'acces-requis' && etat.acces === 'inscrit' && !revocationEnCours) {
    // Le SERVEUR refuse l'accès (téléphone révoqué, inactif…) : verrouillage persistant.
    revocationEnCours = true;
    arreterSynchronisationAuto();
    void (async () => {
      await stockageAcces.ecrire({ autorise: false, revoque: true, adminJusqua: null });
      maj({ acces: 'revoque', admin: { actif: false, jusqua: null } });
      await actualiserEtatPersistant();
    })().finally(() => {
      revocationEnCours = false;
    });
    return;
  }
  if (s.statut !== 'en-cours') void actualiserEtatPersistant();
}

async function devenirInscrit(adminJusqua: string | null): Promise<void> {
  await stockageAcces.ecrire({ autorise: true, revoque: false, adminJusqua });
  maj({ acces: 'inscrit', admin: { actif: adminJusqua !== null, jusqua: adminJusqua } });
  programmerExpirationAdmin();
  await actualiserEtatPersistant();
  lancerPlanificateur();
}

/**
 * Inscription par lien individuel. En l'absence de réseau, le lien est gardé
 * et l'inscription est retentée automatiquement au retour de la connexion.
 */
export async function inscrireAvecJeton(jeton: string, tourneeId: string | null): Promise<{ ok: boolean; texte: string }> {
  if (!serveur) return { ok: false, texte: 'La synchronisation n’est pas configurée sur ce téléphone.' };
  let r: { ok: boolean; raison?: string };
  try {
    r = await serveur.inscrireAppareil(jeton, tourneeId);
  } catch (e) {
    if (e instanceof ErreurServeur && e.code === 'reseau') {
      ecrireStockage(CLE_INSCRIPTION_EN_ATTENTE, `${jeton}|${tourneeId ?? SANS_TOURNEE}`);
      if (!reessaiInscription && typeof window !== 'undefined') {
        reessaiInscription = () => {
          window.removeEventListener('online', reessaiInscription as () => void);
          reessaiInscription = null;
          const j = lireStockage(CLE_INSCRIPTION_EN_ATTENTE);
          if (j) reprendreInscription(j);
        };
        window.addEventListener('online', reessaiInscription);
      }
      const m = {
        ok: false,
        texte: 'Pas de connexion : l’inscription de ce téléphone se fera automatiquement dès le retour du réseau.',
      };
      maj({ messageInscription: m });
      return m;
    }
    const m = { ok: false, texte: 'L’inscription n’a pas pu aboutir. Réessayez avec le même lien dans un instant.' };
    maj({ messageInscription: m });
    return m;
  }
  ecrireStockage(CLE_INSCRIPTION_EN_ATTENTE, null);
  ecrireStockage(CLE_INVITATION_RECUE, null);
  if (!r.ok) {
    const m = { ok: false, texte: MESSAGES_INSCRIPTION[r.raison ?? ''] ?? 'Inscription refusée.' };
    maj({ messageInscription: m });
    return m;
  }
  await devenirInscrit(etat.admin.jusqua);
  const m = {
    ok: true,
    texte:
      tourneeId === null
        ? 'Téléphone inscrit en mode ROULEUR : les tournées vont se télécharger automatiquement.'
        : 'Téléphone inscrit : votre tournée va se synchroniser automatiquement.',
  };
  maj({ messageInscription: m });
  return m;
}

export function effacerMessageInscription(): void {
  maj({ messageInscription: null });
}

// ---------- Session administrateur ----------

export interface ResultatAdmin {
  ok: boolean;
  message?: string;
}

/**
 * Ouvre la session ADMIN (12 h). Mode serveur : mot de passe vérifié par le
 * serveur (qui inscrit aussi ce téléphone : initialisation du premier
 * appareil administrateur). Mode local : mot de passe local.
 */
export async function ouvrirSessionAdmin(motDePasse: string): Promise<ResultatAdmin> {
  if (motDePasse === '') return { ok: false, message: 'Saisissez le mot de passe administrateur.' };
  if (etat.mode === 'local' || !serveur) {
    const jusqua = verifierMotDePasseLocal(motDePasse);
    if (!jusqua) return { ok: false, message: 'Mot de passe incorrect.' };
    maj({ admin: { actif: true, jusqua } });
    programmerExpirationAdmin();
    return { ok: true };
  }
  let r: { ok: boolean; raison?: string; admin_jusqua?: string };
  try {
    r = await serveur.ouvrirSessionAdmin(motDePasse);
  } catch (e) {
    if (e instanceof ErreurServeur && e.code === 'reseau') {
      return { ok: false, message: 'Connexion Internet nécessaire : le mot de passe est vérifié par le serveur.' };
    }
    return { ok: false, message: 'Le serveur n’a pas pu vérifier le mot de passe. Réessayez dans un instant.' };
  }
  if (!r.ok) {
    const messages: Record<string, string> = {
      'mot-de-passe-invalide': 'Mot de passe incorrect.',
      'trop-de-tentatives': 'Trop d’essais sur ce téléphone. Patientez 15 minutes.',
      'verrouillage-temporaire': 'Trop d’essais au total. Réessayez dans une heure.',
      'mot-de-passe-non-configure': 'Le mot de passe administrateur n’a pas encore été défini sur le serveur.',
    };
    return { ok: false, message: messages[r.raison ?? ''] ?? 'Accès refusé.' };
  }
  await devenirInscrit(r.admin_jusqua ?? null);
  return { ok: true };
}

/** Mode local uniquement : création du mot de passe (aucune donnée n'est touchée). */
export function initialiserMotDePasseLocal(motDePasse: string, confirmation: string): ResultatAdmin {
  if (motDePasse !== confirmation) return { ok: false, message: 'Les deux saisies ne correspondent pas.' };
  try {
    const jusqua = definirMotDePasseLocal(motDePasse);
    maj({ admin: { actif: true, jusqua }, motDePasseLocalAInitialiser: false });
    programmerExpirationAdmin();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Impossible de définir le mot de passe.' };
  }
}

export async function fermerSessionAdmin(): Promise<void> {
  if (etat.mode === 'local' || !serveur) {
    fermerSessionLocale();
  } else {
    // Les saisies faites en ADMIN partent avec les droits ADMIN.
    if (etat.sync.enAttente > 0) await synchroniserMaintenant().catch(() => {});
    await serveur.fermerSessionAdmin().catch(() => {
      // hors connexion : la session serveur expirera d'elle-même
    });
    if (etat.acces === 'inscrit') await stockageAcces.ecrire({ autorise: true, revoque: false, adminJusqua: null });
  }
  maj({ admin: { actif: false, jusqua: null } });
  programmerExpirationAdmin();
  if (moteur && etat.acces === 'inscrit') {
    await actualiserEtatPersistant();
    void synchroniserMaintenant();
  }
}

// ---------- Outils administrateur (protégés côté serveur) ----------

function exigerServeur(): ServeurSync & ServeurAcces {
  if (!serveur) throw new Error('La synchronisation n’est pas configurée.');
  return serveur;
}

async function empreinteSha256(texte: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texte));
  return [...new Uint8Array(h)].map((o) => o.toString(16).padStart(2, '0')).join('');
}

/**
 * Lien d'inscription individuel (usage unique, courte durée). `empreinte`
 * identifie l'invitation auprès du serveur sans révéler son jeton.
 */
export async function creerLienInscription(
  libelle: string,
  role: RoleTelephone = 'facteur',
): Promise<{ lien: string; expire_le: string; empreinte: string }> {
  const { jeton, expire_le } = await exigerServeur().creerInvitation(libelle, role);
  const base = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '';
  return { lien: `${base}${PREFIXE_LIEN}${jeton}`, expire_le, empreinte: await empreinteSha256(jeton) };
}

/** L'invitation précise désignée par `empreinte` a-t-elle inscrit un téléphone ? */
export function invitationUtilisee(empreinte: string): Promise<boolean> {
  return exigerServeur().invitationUtilisee(empreinte);
}

export function listerAppareils(): Promise<AppareilServeur[]> {
  return exigerServeur().listerAppareils();
}

export function revoquerAppareil(userId: string): Promise<void> {
  return exigerServeur().revoquerAppareil(userId);
}

export function revoquerTousLesAutres(): Promise<void> {
  return exigerServeur().revoquerTous();
}

export function alertesActivite(): Promise<AlerteServeur[]> {
  return exigerServeur().alertes();
}

export async function synchroniserMaintenant(): Promise<void> {
  if (moteur && etat.acces === 'inscrit') await moteur.synchroniser();
}

/** Destinataires (parmi `ids`) réellement enregistrés sur le serveur. */
export async function compterSynchronises(ids: string[]): Promise<number> {
  return moteur ? moteur.compterAcceptes(ids) : 0;
}

// ---------- Outil de migration : envoyer les données de ce téléphone ----------

export interface ApercuEnvoi {
  tournee: Tournee;
  destinataires: number;
  rues: number;
  /** Fiches dont la rue référencée n'existe plus : la référence sera retirée. */
  referencesInvalides: number;
  /** Nom déjà utilisé par une tournée du serveur (ou un autre choix) : à renommer. */
  conflitNom: boolean;
}

export async function apercuEnvoi(ids: string[]): Promise<ApercuEnvoi[]> {
  const toutes = await listTournees();
  const nonEnvoyees = new Set(etat.donneesNonEnvoyees);
  const nomsServeur = new Set(toutes.filter((t) => !nonEnvoyees.has(t.id)).map((t) => normalizeText(t.nom)));
  const choisies = toutes.filter((t) => ids.includes(t.id));
  const compteNoms = new Map<string, number>();
  for (const t of choisies) compteNoms.set(normalizeText(t.nom), (compteNoms.get(normalizeText(t.nom)) ?? 0) + 1);
  return Promise.all(
    choisies.map(async (t) => {
      const [persons, rues] = await Promise.all([getPersons(t.id), getRues(t.id)]);
      const idsRues = new Set(rues.map((r) => r.id));
      const n = normalizeText(t.nom);
      return {
        tournee: t,
        destinataires: persons.length,
        rues: rues.length,
        referencesInvalides: persons.filter((p) => p.rueId && !idsRues.has(p.rueId)).length,
        conflitNom: nomsServeur.has(n) || (compteNoms.get(n) ?? 0) > 1,
      };
    }),
  );
}

/**
 * OUTIL DE MIGRATION EXCEPTIONNEL (ADMIN uniquement) : envoie au serveur des
 * tournées présentes sur ce téléphone avant son inscription. Copie de
 * sécurité locale VÉRIFIÉE d'abord, retrait des références de rue invalides,
 * ré-identification des anciens identifiants, puis envoi.
 */
export async function envoyerDonneesTelephone(ids: string[]): Promise<void> {
  if (!moteur || etat.acces !== 'inscrit') throw new Error('Ce téléphone doit d’abord être inscrit.');
  if (!etat.admin.actif) throw new Error('Session administrateur requise.');
  const apercu = await apercuEnvoi(ids);
  if (apercu.some((a) => a.conflitNom)) {
    throw new Error('Une tournée porte le même nom qu’une tournée du serveur : renommez-la d’abord.');
  }
  await depot.copieDeSecurite(`Avant envoi au serveur de ${apercu.map((a) => `« ${a.tournee.nom} »`).join(', ')}`);
  const envoyees: string[] = [];
  for (const a of apercu) {
    const id = await reidentifierTourneeSiNecessaire(a.tournee.id);
    envoyees.push(id);
    if (a.referencesInvalides === 0) continue;
    const rues = new Set((await getRues(id)).map((r) => r.id));
    for (const p of await getPersons(id)) {
      if (p.rueId && !rues.has(p.rueId)) await updatePerson(id, { ...p, rueId: null });
    }
  }
  await moteur.partagerTournees([...ids, ...envoyees]);
  await chargerTournees().catch(() => {});
  await Promise.all([refreshPersons().catch(() => {}), refreshRues().catch(() => {})]);
  await actualiserEtatPersistant();
}

// ---------- Contrôle d'adresse : retrait d'un occupant ----------

/**
 * À appeler AVANT la suppression locale d'un occupant retiré depuis le
 * contrôle d'adresse : l'envoi au serveur portera sa boîte (exception
 * contrôlée et plafonnée aux permissions des facteurs).
 */
export async function enregistrerRetrait(destinataireId: string, boiteId: string): Promise<void> {
  if (moteur) await moteur.marquerRetrait(destinataireId, boiteId);
}

/** Fusion (ou détachement) de boîtes : écriture locale isolée des cycles de synchronisation. */
export async function executerFusion(fusions: Record<string, string>, ecrireLocal: () => Promise<void>): Promise<void> {
  if (moteur) await moteur.executerFusion(fusions, ecrireLocal);
  else await ecrireLocal();
}

/** Des modifications de ce téléphone ne sont pas encore envoyées au serveur. */
export function modificationsNonSynchronisees(): boolean {
  return etat.mode !== 'local' && (etat.sync.enAttente > 0 || etat.sync.statut === 'hors-connexion');
}

// ---------- Suppression définitive d'une tournée ----------

/**
 * SUPPRESSION DÉFINITIVE (ADMIN) : tournée, rues et destinataires effacés
 * sans export, sans copie, sans corbeille. Mode serveur : effacement par le
 * serveur (permissions vérifiées côté serveur), puis propagation à tous les
 * téléphones à leur prochaine synchronisation. La dernière tournée ne peut
 * jamais être supprimée. Une connexion est nécessaire en mode serveur.
 */
export async function supprimerTourneeDefinitivement(tourneeId: string, nom: string): Promise<void> {
  const { tournees, activeId } = getEtatTournees();
  if (tournees.length <= 1) throw new Error('Impossible de supprimer la dernière tournée.');
  const locale = etat.mode === 'local' || !serveur || etat.donneesNonEnvoyees.includes(tourneeId)
    || (moteur ? (await moteur.lireEtat()).tourneesNonPartagees.includes(tourneeId) : true);
  if (!locale) {
    if (!etat.admin.actif) throw new Error('Session administrateur requise.');
    try {
      await serveur!.supprimerTourneeDefinitivement(tourneeId);
    } catch (e) {
      if (e instanceof ErreurServeur && e.code === 'reseau') {
        throw new Error('Connexion Internet nécessaire pour une suppression définitive.');
      }
      if (e instanceof ErreurServeur && e.code === 'admin-requis') {
        throw new Error('Session administrateur expirée : reconnectez-vous.');
      }
      throw new Error(e instanceof Error && /derniere-tournee/.test(e.message)
        ? 'Impossible de supprimer la dernière tournée.'
        : 'Le serveur n’a pas pu supprimer la tournée. Rien n’a été modifié.');
    }
  }
  if (activeId === tourneeId) {
    const autre = tournees.find((t) => t.id !== tourneeId);
    if (autre) await changerTournee(autre.id);
  }
  if (locale) {
    // Tournée jamais envoyée (ou mode local) : effacement local direct.
    await deleteTournee(tourneeId, nom);
  } else if (moteur) {
    // Les pierres tombales reçues effacent tout localement, sans copie.
    await moteur.synchroniser().catch(() => {});
  }
  await chargerTournees().catch(() => {});
  await Promise.all([refreshPersons().catch(() => {}), refreshRues().catch(() => {})]);
  await actualiserEtatPersistant();
}

// ---------- Fusion des doublons (ADMIN) ----------

export interface FusionDoublon {
  id: string;
  tourneeId: string;
  conserve: string;
  retires: string[];
  /** Fiches telles qu'affichées dans l'aperçu validé. */
  fiches: Person[];
  finale: Person;
}

export interface ResultatFusionDoublon {
  id: string;
  statut: 'applique' | 'deja-applique' | 'modifie' | 'introuvable' | 'erreur';
  modifiees?: string[];
  message?: string;
}

export interface FusionAffichee {
  id: string;
  tourneeId: string;
  le: string;
  conservee: Person | null;
  originaux: Person[];
  annuleeLe: string | null;
  annulable: boolean;
  /** Fusion faite sur cet appareil seulement (tournée non partagée / mode local). */
  locale: boolean;
}

/** Tournée gérée uniquement sur cet appareil (mode local, ou jamais envoyée au serveur). */
async function tourneeSurCetAppareil(tourneeId: string): Promise<boolean> {
  return etat.mode === 'local' || !serveur || etat.donneesNonEnvoyees.includes(tourneeId)
    || (moteur ? (await moteur.lireEtat()).tourneesNonPartagees.includes(tourneeId) : true);
}

function erreurFusion(e: unknown, action: string): Error {
  if (e instanceof ErreurServeur && e.code === 'reseau') {
    return new Error(`Connexion Internet nécessaire pour ${action} : la version la plus récente des fiches doit être lue sur le serveur. Rien n’a été modifié.`);
  }
  if (e instanceof ErreurServeur && e.code === 'admin-requis') {
    return new Error('Session administrateur expirée : reconnectez-vous. Rien n’a été modifié.');
  }
  return new Error(`Le serveur n’a pas pu ${action}. Rien n’a été modifié.`);
}

/**
 * FUSION (ADMIN). Tournée partagée : opération SERVEUR transactionnelle
 * (connexion requise, permissions vérifiées par le serveur, fiches comparées
 * à l'aperçu), puis synchronisation : tous les téléphones reçoivent la même
 * fiche finale et le retrait des fiches redondantes. Tournée de cet appareil
 * seulement : transaction locale équivalente. Chaque groupe est atomique.
 */
export async function fusionnerDoublons(
  fusions: FusionDoublon[],
  onProgres?: (faits: number, total: number) => void,
): Promise<{ resultats: ResultatFusionDoublon[]; synchronise: boolean }> {
  const resultats: ResultatFusionDoublon[] = [];
  const serveurs: FusionDoublon[] = [];
  for (const f of fusions) {
    if (await tourneeSurCetAppareil(f.tourneeId)) {
      try {
        const r = await fusionnerDestinatairesLocal({
          id: f.id,
          tourneeId: f.tourneeId,
          conserve: f.conserve,
          retires: f.retires,
          avant: Object.fromEntries(f.fiches.map((p) => [p.id, p])),
          finale: f.finale,
        });
        resultats.push({ id: f.id, ...r });
      } catch (e) {
        resultats.push({ id: f.id, statut: 'erreur', message: e instanceof Error ? e.message : String(e) });
      }
      onProgres?.(resultats.length, fusions.length);
    } else {
      serveurs.push(f);
    }
  }
  let synchronise = true;
  if (serveurs.length > 0) {
    if (!etat.admin.actif) throw new Error('Session administrateur requise.');
    // Modifications de ce téléphone envoyées d'abord (aperçu le plus juste possible).
    if (moteur && etat.sync.enAttente > 0) await moteur.synchroniser().catch(() => {});
    for (let i = 0; i < serveurs.length; i += 100) {
      const lot = serveurs.slice(i, i + 100);
      try {
        const r = await serveur!.fusionnerDestinataires(
          lot.map((f) => ({
            id: f.id,
            conserve: f.conserve,
            retires: f.retires,
            avant: Object.fromEntries(f.fiches.map((p) => [p.id, donneesSync('destinataires', ligneDestinataire({ ...p, tourneeId: f.tourneeId }))])),
            final: donneesSync('destinataires', ligneDestinataire({ ...f.finale, tourneeId: f.tourneeId })),
          })),
        );
        resultats.push(...r);
      } catch (e) {
        if (resultats.length === 0) throw erreurFusion(e, 'fusionner les fiches');
        // Lots déjà traités conservés ; les suivants sont signalés.
        const message = erreurFusion(e, 'fusionner ce groupe').message;
        for (const f of serveurs.slice(i)) resultats.push({ id: f.id, statut: 'erreur', message });
        break;
      }
      onProgres?.(resultats.length, fusions.length);
    }
    if (moteur) {
      try {
        await moteur.synchroniser();
      } catch {
        synchronise = false;
      }
    }
  }
  await refreshPersons().catch(() => {});
  await actualiserEtatPersistant();
  return { resultats, synchronise };
}

/** Historique des fusions des 30 derniers jours (serveur et cet appareil). */
export async function historiqueFusions(tourneeId: string | null): Promise<FusionAffichee[]> {
  const locales: FusionAffichee[] = (await lireFusionsLocales(tourneeId)).map((h) => ({
    id: h.id,
    tourneeId: h.tourneeId,
    le: h.le,
    conservee: destinataireDepuisLigne(h.apres),
    originaux: Object.values(h.originaux).map((o) => ({ ...(o as unknown as Person), prenom: (o.prenom as string | null) ?? null })),
    annuleeLe: h.annuleeLe,
    annulable: h.annulable,
    locale: true,
  }));
  let distantes: FusionAffichee[] = [];
  if (etat.mode !== 'local' && serveur && etat.admin.actif) {
    try {
      distantes = (await serveur.fusionsDestinataires(tourneeId)).map((h) => ({
        id: h.id,
        tourneeId: h.tournee_id,
        le: h.le,
        conservee: destinataireDepuisLigne(h.apres),
        originaux: Object.values(h.originaux).map((o) => destinataireDepuisLigne(o)),
        annuleeLe: h.annulee_le,
        annulable: h.annulable,
        locale: false,
      }));
    } catch (e) {
      throw erreurFusion(e, 'lire l’historique des fusions');
    }
  }
  return [...distantes, ...locales].sort((a, b) => b.le.localeCompare(a.le));
}

export type ResultatAnnulation =
  | { statut: 'annulee'; groupesConserves: string[] }
  | { statut: 'modifie-depuis'; groupes: string[] }
  | { statut: 'impossible'; raison: string };

const RAISONS_ANNULATION: Record<string, string> = {
  'deja-annulee': 'Cette fusion a déjà été annulée.',
  'delai-depasse': 'Délai de 30 jours dépassé : annulation impossible.',
  introuvable: 'Fusion introuvable.',
  'retiree-effacee': 'Une fiche retirée a été effacée définitivement : annulation impossible.',
  'conservee-supprimee': 'La fiche conservée a été supprimée depuis : annulation impossible.',
};

/**
 * ANNULATION (30 jours) : jamais d'écrasement silencieux. Sans
 * `conserverRecentes`, une modification postérieure à la fusion est
 * d'abord signalée ; confirmée, elle est conservée telle quelle.
 */
export async function annulerFusionDoublon(f: FusionAffichee, conserverRecentes: boolean): Promise<ResultatAnnulation> {
  let r: { statut: string; groupes?: string[]; groupes_conserves?: string[] };
  if (f.locale) {
    r = await annulerFusionLocale(f.id, conserverRecentes);
  } else {
    if (!etat.admin.actif) throw new Error('Session administrateur requise.');
    try {
      r = await serveur!.annulerFusionDestinataires(f.id, conserverRecentes);
    } catch (e) {
      throw erreurFusion(e, 'annuler la fusion');
    }
    if (r.statut === 'annulee' && moteur) await moteur.synchroniser().catch(() => {});
  }
  await refreshPersons().catch(() => {});
  if (r.statut === 'annulee') return { statut: 'annulee', groupesConserves: r.groupes_conserves ?? r.groupes ?? [] };
  if (r.statut === 'modifie-depuis') return { statut: 'modifie-depuis', groupes: r.groupes ?? [] };
  return { statut: 'impossible', raison: RAISONS_ANNULATION[r.statut] ?? 'Annulation impossible.' };
}

// ---------- Anomalies ----------

export async function historiqueConflits(): Promise<ConflitLocal[]> {
  return moteur ? moteur.historiqueConflits() : [];
}

/** Anomalies classées : résolues, obsolètes ou encore non synchronisées. */
export async function anomaliesClassees(): Promise<AnomalieClassee[]> {
  return moteur ? moteur.anomalies() : [];
}

/** ADMIN : suppression en masse d'anomalies (droit vérifié par le serveur). */
export async function supprimerAnomalies(ids: string[]): Promise<number> {
  if (!moteur) return 0;
  try {
    return await moteur.supprimerAnomalies(ids);
  } catch (e) {
    if (e instanceof ErreurServeur && e.code === 'reseau') {
      throw new Error('Connexion Internet nécessaire pour supprimer des anomalies. Rien n’a été supprimé.');
    }
    if (e instanceof ErreurServeur && e.code === 'admin-requis') {
      throw new Error('Session administrateur expirée : reconnectez-vous. Rien n’a été supprimé.');
    }
    throw new Error('Le serveur n’a pas pu supprimer ces anomalies. Rien n’a été supprimé.');
  }
}

export async function traiterConflit(id: string): Promise<void> {
  await moteur?.traiterConflit(id);
}

/** ADMIN : applique la saisie d'un téléphone qui n'avait plus accès à sa tournée. */
export async function appliquerSaisieEcartee(id: string): Promise<void> {
  await moteur?.appliquerSaisieEcartee(id);
}

export async function reessayer(table: TableSync, id: string): Promise<void> {
  await moteur?.reessayer(table, id);
}

export async function confirmerSuppressions(tourneeId: string): Promise<void> {
  await moteur?.confirmerSuppressionMassive(tourneeId);
}

export async function annulerSuppressions(tourneeId: string): Promise<number> {
  return moteur ? moteur.annulerSuppressionsEnAttente(tourneeId) : 0;
}

/** Tests uniquement. */
export function __resetControleurForTests(): void {
  arreterSynchronisationAuto();
  if (typeof window !== 'undefined') window.removeEventListener('hashchange', surLienOuvert);
  if (minuterieAdmin) clearTimeout(minuterieAdmin);
  minuterieAdmin = null;
  etat = ETAT_INITIAL;
  ecouteurs.clear();
  moteur = null;
  serveur = null;
  cleFiltreAppliquee = 'libre';
  fileActualisation = Promise.resolve();
}

/** Tests uniquement. */
export function __moteurPourTests(): MoteurSync | null {
  return moteur;
}
