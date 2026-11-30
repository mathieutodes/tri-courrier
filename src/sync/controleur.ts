import { useSyncExternalStore } from 'react';
import {
  getPersons,
  getRues,
  listTournees,
  reidentifierTourneeSiNecessaire,
  surModificationLocale,
  updatePerson,
} from '../db/database';
import { chargerTournees, definirFiltreTournees } from '../db/tourneeStore';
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
import { lireConfiguration, type Configuration, type ModeSync } from './configuration';
import { ErreurServeur, type ConflitLocal, type DepotLocal, type EtatPersistant, type MetaSync, type ServeurSync } from './contrats';
import type { TableSync } from './modele';
import { MoteurSync, type EtatSync } from './moteur';
import { demarrerPlanificateur } from './planificateur';
import { ClientSupabase } from './supabase';

/**
 * Point d'entrée de la synchronisation dans l'application.
 *
 * - Mode `local` (aucune configuration) : NE FAIT RIEN, l'application
 *   fonctionne exactement comme avant.
 * - Accès commun : tant que le code n'a pas été validé, ou dès que le
 *   serveur signale une révocation (code renouvelé, session expirée), les
 *   tournées PARTAGÉES sont verrouillées (masquées). Rien n'est supprimé :
 *   ni données, ni modifications en attente. Une simple absence de réseau
 *   ne verrouille JAMAIS.
 */

export type EtatAcces = 'autorise' | 'requis' | 'revoque';

export interface EtatControleur {
  mode: ModeSync;
  pret: boolean;
  acces: EtatAcces;
  /** « Continuer sans synchronisation » choisi pendant cette session. */
  reporte: boolean;
  /** Le téléphone a déjà été relié au serveur (première synchronisation faite). */
  relie: boolean;
  /** Tournées locales jamais partagées. */
  tourneesNonPartagees: string[];
  sync: EtatSync;
}

const SYNC_INITIAL: EtatSync = {
  statut: 'non-relie',
  enAttente: 0,
  derniereSynchro: null,
  erreur: null,
  conflitsNonLus: 0,
  confirmations: {},
};

const ETAT_INITIAL: EtatControleur = {
  mode: 'local',
  pret: false,
  acces: 'requis',
  reporte: false,
  relie: false,
  tourneesNonPartagees: [],
  sync: SYNC_INITIAL,
};

let etat: EtatControleur = ETAT_INITIAL;
const ecouteurs = new Set<() => void>();
let moteur: MoteurSync | null = null;
let serveur: ServeurSync | null = null;
let depot: DepotLocal = depotIndexedDB;
let stockageAcces: StockageAcces = stockageAccesIndexedDB;
let arreterPlanificateur: (() => void) | null = null;
let avecPlanificateur = true;

function maj(partiel: Partial<EtatControleur>): void {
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
  serveur?: ServeurSync;
  depot?: DepotLocal;
  meta?: MetaSync;
  stockageAcces?: StockageAcces;
  /** Déclencheurs automatiques (désactivables dans les tests). */
  planificateur?: boolean;
}

/** À appeler une fois au démarrage, AVANT l'affichage (verrouillage immédiat). */
export async function demarrerSynchronisation(options: OptionsDemarrage = {}): Promise<void> {
  const config = options.config ?? lireConfiguration();
  if (config.mode === 'local') {
    maj({ ...ETAT_INITIAL, mode: 'local', pret: true });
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
  maj({
    mode: config.mode,
    acces: acces.revoque ? 'revoque' : acces.autorise ? 'autorise' : 'requis',
  });
  await actualiserEtatPersistant();
  maj({ pret: true });
  if (etat.acces === 'autorise') lancerPlanificateur();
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

/** Relit l'état persistant du moteur et (re)applique le verrouillage. */
async function actualiserEtatPersistant(): Promise<EtatPersistant | null> {
  if (!moteur) return null;
  const e = await moteur.lireEtat();
  const relie = e.curseur !== null;
  maj({ relie, tourneesNonPartagees: e.tourneesNonPartagees });
  // Verrouillage : uniquement si relié ET accès non autorisé.
  const verrouiller = etat.acces !== 'autorise' && relie;
  const cleFiltre = verrouiller ? `v:${[...e.tourneesNonPartagees].sort().join(',')}` : 'libre';
  if (cleFiltre !== cleFiltreAppliquee) {
    cleFiltreAppliquee = cleFiltre;
    const nonPartagees = new Set(e.tourneesNonPartagees);
    await definirFiltreTournees(verrouiller ? (t: Tournee) => nonPartagees.has(t.id) : null);
  }
  return e;
}

let revocationEnCours = false;
let cleFiltreAppliquee = 'libre';

function surEtatMoteur(): void {
  if (!moteur) return;
  const s = moteur.etat;
  maj({ sync: s });
  if (s.statut === 'acces-requis' && etat.acces === 'autorise' && !revocationEnCours) {
    // Le SERVEUR a refusé l'accès (révocation) : verrouillage persistant.
    revocationEnCours = true;
    arreterSynchronisationAuto();
    void (async () => {
      await stockageAcces.ecrire({ autorise: false, revoque: true });
      maj({ acces: 'revoque', reporte: false });
      await actualiserEtatPersistant();
    })().finally(() => {
      revocationEnCours = false;
    });
    return;
  }
  if (s.statut !== 'en-cours') void actualiserEtatPersistant();
}

export interface ResultatCode {
  ok: boolean;
  message?: string;
}

/** Validation du code commun (réseau requis). */
export async function validerCode(code: string): Promise<ResultatCode> {
  if (!serveur) return { ok: false, message: 'La synchronisation n’est pas configurée.' };
  const propre = code.trim();
  if (propre === '') return { ok: false, message: 'Saisissez le code commun.' };
  let r: { ok: boolean; raison?: string; essais_restants?: number };
  try {
    r = await serveur.validerCode(propre);
  } catch (e) {
    if (e instanceof ErreurServeur && e.code === 'reseau') {
      return { ok: false, message: 'Connexion Internet nécessaire pour valider le code. Réessayez une fois connecté.' };
    }
    return { ok: false, message: 'Le serveur n’a pas pu vérifier le code. Réessayez dans un instant.' };
  }
  if (!r.ok) {
    switch (r.raison) {
      case 'code-invalide':
        return {
          ok: false,
          message:
            r.essais_restants !== undefined && r.essais_restants > 0
              ? `Code incorrect. Encore ${r.essais_restants} essai${r.essais_restants > 1 ? 's' : ''}.`
              : 'Code incorrect. Trop d’essais : patientez 15 minutes.',
        };
      case 'trop-de-tentatives':
        return { ok: false, message: 'Trop d’essais sur ce téléphone. Patientez 15 minutes.' };
      case 'verrouillage-temporaire':
        return { ok: false, message: 'Trop d’essais sur l’ensemble de l’équipe. Réessayez dans une heure.' };
      case 'code-non-configure':
        return { ok: false, message: 'Le code commun n’a pas encore été défini sur le serveur.' };
      default:
        return { ok: false, message: 'Code refusé.' };
    }
  }
  await stockageAcces.ecrire({ autorise: true, revoque: false });
  maj({ acces: 'autorise', reporte: false });
  await actualiserEtatPersistant();
  lancerPlanificateur();
  return { ok: true };
}

/** « Continuer sans synchronisation » (tournées locales uniquement). */
export function reporterAcces(): void {
  maj({ reporte: true });
}

/** Réaffiche l'écran du code (depuis l'indicateur). */
export function demanderCode(): void {
  maj({ reporte: false });
}

export async function synchroniserMaintenant(): Promise<void> {
  if (moteur && etat.acces === 'autorise') await moteur.synchroniser();
}

// ---------- Partage explicite de tournées locales ----------

export interface ApercuPartage {
  tournee: Tournee;
  destinataires: number;
  rues: number;
  /** Fiches dont la rue référencée n'existe plus : la référence sera retirée. */
  referencesInvalides: number;
  /** Nom déjà utilisé par une tournée partagée (ou un autre choix) : à renommer. */
  conflitNom: boolean;
}

export async function apercuPartage(ids: string[]): Promise<ApercuPartage[]> {
  const toutes = await listTournees();
  const nonPartagees = new Set(etat.tourneesNonPartagees);
  const nomsPartages = new Set(toutes.filter((t) => !nonPartagees.has(t.id)).map((t) => normalizeText(t.nom)));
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
        conflitNom: nomsPartages.has(n) || (compteNoms.get(n) ?? 0) > 1,
      };
    }),
  );
}

/**
 * Partage les tournées choisies : copie de sécurité locale VÉRIFIÉE d'abord,
 * retrait des références de rue invalides (sinon refusées par le serveur),
 * puis envoi. Refusé s'il reste un conflit de nom.
 */
export async function partagerTournees(ids: string[]): Promise<void> {
  if (!moteur || etat.acces !== 'autorise') throw new Error('Saisissez d’abord le code commun.');
  const apercu = await apercuPartage(ids);
  if (apercu.some((a) => a.conflitNom)) {
    throw new Error('Une tournée porte le même nom qu’une tournée partagée : renommez-la d’abord.');
  }
  await depot.copieDeSecurite(`Avant partage de ${apercu.map((a) => `« ${a.tournee.nom} »`).join(', ')}`);
  const partagees: string[] = [];
  for (const a of apercu) {
    // Anciens identifiants non conformes : nouveaux UUID, relations conservées.
    const id = await reidentifierTourneeSiNecessaire(a.tournee.id);
    partagees.push(id);
    if (a.referencesInvalides === 0) continue;
    const rues = new Set((await getRues(id)).map((r) => r.id));
    for (const p of await getPersons(id)) {
      if (p.rueId && !rues.has(p.rueId)) await updatePerson(id, { ...p, rueId: null });
    }
  }
  await moteur.partagerTournees([...ids, ...partagees]);
  // Identifiants éventuellement renouvelés : les écrans relisent tout.
  await chargerTournees().catch(() => {});
  await Promise.all([refreshPersons().catch(() => {}), refreshRues().catch(() => {})]);
  await actualiserEtatPersistant();
}

// ---------- Anomalies ----------

export async function historiqueConflits(): Promise<ConflitLocal[]> {
  return moteur ? moteur.historiqueConflits() : [];
}

export async function traiterConflit(id: string): Promise<void> {
  await moteur?.traiterConflit(id);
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
  etat = ETAT_INITIAL;
  ecouteurs.clear();
  moteur = null;
  serveur = null;
  cleFiltreAppliquee = 'libre';
}

/** Tests uniquement. */
export function __moteurPourTests(): MoteurSync | null {
  return moteur;
}
