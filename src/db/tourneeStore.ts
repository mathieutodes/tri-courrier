import { useSyncExternalStore } from 'react';
import type { Tournee } from '../types/tournee';
import {
  createTournee,
  deleteTourneeVerifiee,
  restaurerACote,
  getTourneeActiveId,
  listTournees,
  renameTournee,
  restaurerSurBaseVierge,
  setTourneeActiveId,
  type DonneesCompletes,
  type EmpreintesAttendues,
  type TourneeRestauree,
} from './database';
import { DataLayerError } from './errors';
import { restaurerBoites, restaurerColonnesPlan } from './boiteStore';
import { idPlanColonne } from '../plan/identifiant';
import { migrerStatuts } from '../services/migrationStatuts';

/**
 * Store des tournées et de la tournée ACTIVE.
 *
 * La tournée active est une préférence LOCALE à l'appareil (store `meta`),
 * jamais une donnée de tournée. Au premier chargement : tournée mémorisée,
 * sinon la première par ordre alphabétique. Ensuite, la valeur en mémoire
 * fait foi (elle n'est jamais écrasée par une relecture de `meta`).
 *
 * Changement de tournée (`changerTournee`) — ordre garanti :
 *  1. les caches destinataires/rues sont VIDÉS (état « chargement ») ;
 *  2. la nouvelle tournée devient active (son nom s'affiche) ;
 *  3. elle est mémorisée, puis ses données sont chargées.
 * À aucun moment un écran ne peut donc afficher les données de l'ancienne
 * tournée sous le nom de la nouvelle. Les changements rapides successifs
 * sont sûrs : chaque chargement revérifie la tournée active à son retour.
 */

export interface EtatTournees {
  tournees: Tournee[];
  activeId: string | null;
  /**
   * `verrouille` : des tournées existent mais AUCUNE n'est visible (tournées
   * partagées masquées après révocation de l'accès commun).
   */
  statut: 'chargement' | 'pret' | 'erreur' | 'verrouille';
  erreur: unknown;
}

const ETAT_INITIAL: EtatTournees = { tournees: [], activeId: null, statut: 'chargement', erreur: null };

let etat: EtatTournees = ETAT_INITIAL;
let enCours: Promise<void> | null = null;
const ecouteurs = new Set<() => void>();

/** Appelés AVANT l'activation (vidage synchrone) puis APRÈS (rechargement). */
interface ParticipantChangement {
  avant: () => void;
  apres: () => Promise<void>;
}
const participants = new Set<ParticipantChangement>();

function maj(partiel: Partial<EtatTournees>): void {
  etat = { ...etat, ...partiel };
  for (const e of ecouteurs) e();
}

export function subscribeTournees(ecouteur: () => void): () => void {
  ecouteurs.add(ecouteur);
  return () => {
    ecouteurs.delete(ecouteur);
  };
}

export function getEtatTournees(): EtatTournees {
  return etat;
}

export function useTourneesState(): EtatTournees {
  return useSyncExternalStore(subscribeTournees, getEtatTournees, getEtatTournees);
}

/** Tournée active (objet complet) ou `null` tant qu'elle n'est pas connue. */
export function useTourneeActive(): Tournee | null {
  const { tournees, activeId } = useTourneesState();
  return tournees.find((t) => t.id === activeId) ?? null;
}

/** Les stores de données s'enregistrent ici pour suivre les changements. */
export function participerAuChangementDeTournee(p: ParticipantChangement): () => void {
  participants.add(p);
  return () => {
    participants.delete(p);
  };
}

/**
 * Filtre de visibilité (verrouillage des tournées partagées quand l'accès
 * commun est révoqué). Les données restent intactes : elles sont seulement
 * masquées. `null` = tout est visible.
 */
let filtre: ((t: Tournee) => boolean) | null = null;

export async function definirFiltreTournees(f: ((t: Tournee) => boolean) | null): Promise<void> {
  filtre = f;
  // Pas encore chargé : le filtre s'appliquera au premier chargement (sans
  // ouvrir la base ici, pour ne pas devancer les écrans de mise à jour).
  if (etat.statut === 'chargement' && !enCours) return;
  const avant = etat.activeId;
  await chargerTournees().catch(() => {});
  if (etat.activeId !== avant) {
    for (const p of participants) p.avant();
    if (etat.activeId) await setTourneeActiveId(etat.activeId).catch(() => {});
    await Promise.all([...participants].map((p) => p.apres()));
  }
}

async function charger(): Promise<void> {
  try {
    const [toutes, memorisee] = await Promise.all([listTournees(), getTourneeActiveId()]);
    const tournees = filtre ? toutes.filter(filtre) : toutes;
    if (tournees.length === 0 && toutes.length > 0) {
      maj({ tournees: [], activeId: null, statut: 'verrouille', erreur: null });
      return;
    }
    const existe = (id: string | null) => id !== null && tournees.some((t) => t.id === id);
    const activeId = existe(etat.activeId)
      ? etat.activeId
      : existe(memorisee)
        ? memorisee
        : (tournees[0]?.id ?? null);
    if (activeId === null) {
      maj({ tournees, activeId, statut: 'erreur', erreur: new DataLayerError('aucune-tournee', 'Aucune tournée disponible.') });
      return;
    }
    maj({ tournees, activeId, statut: 'pret', erreur: null });
  } catch (e) {
    maj({ statut: 'erreur', erreur: e });
    throw e;
  }
}

/** (Re)charge la liste des tournées (dédoublonne les appels concurrents). */
export function chargerTournees(): Promise<void> {
  if (enCours) return enCours;
  enCours = charger().finally(() => {
    enCours = null;
  });
  return enCours;
}

export function ensureTourneesLoaded(): void {
  if (etat.statut === 'pret' || enCours) return;
  void chargerTournees().catch(() => {});
}

/** Tournée active ; charge la liste si nécessaire. */
export async function resoudreTourneeActive(): Promise<string> {
  if (etat.activeId !== null && etat.statut === 'pret') return etat.activeId;
  await chargerTournees();
  if (etat.activeId === null) {
    throw new DataLayerError('aucune-tournee', 'Aucune tournée disponible.');
  }
  return etat.activeId;
}

/** Dernière tournée active connue (`null` avant le premier chargement). */
export function getTourneeActiveSnapshot(): string | null {
  return etat.activeId;
}

let sequenceChangement = 0;

/**
 * Change de tournée active. Voir l'ordre garanti en tête de fichier.
 * Renvoie quand les données de la nouvelle tournée sont chargées (ou
 * immédiatement si un changement plus récent l'a remplacé).
 */
export async function changerTournee(tourneeId: string): Promise<void> {
  if (!etat.tournees.some((t) => t.id === tourneeId)) {
    // Liste peut-être périmée (ex. tournée créée dans un autre onglet) :
    // relecture avant de conclure qu'elle n'existe pas.
    await chargerTournees();
    if (!etat.tournees.some((t) => t.id === tourneeId)) {
      throw new DataLayerError('tournee-introuvable', 'Cette tournée n’existe plus.');
    }
  }
  if (tourneeId === etat.activeId) return;
  const numero = ++sequenceChangement;
  for (const p of participants) p.avant();
  maj({ activeId: tourneeId });
  try {
    await setTourneeActiveId(tourneeId);
  } catch {
    // Mémorisation impossible (ex. base remplacée) : le choix reste valable
    // pour cette session ; il ne sera simplement pas retenu au redémarrage.
  }
  if (numero !== sequenceChangement) return; // remplacé par un changement plus récent
  await Promise.all([...participants].map((p) => p.apres()));
}

export async function creerTournee(nom: string): Promise<Tournee> {
  const t = await createTournee(nom);
  await chargerTournees();
  return t;
}

export async function renommerTournee(tourneeId: string, nom: string): Promise<Tournee> {
  const t = await renameTournee(tourneeId, nom);
  await chargerTournees();
  return t;
}

/**
 * Supprime une tournée (nom exact exigé par la couche de données). Si c'est
 * la tournée active, on bascule D'ABORD sur une autre tournée (caches vidés
 * puis rechargés) : aucun écran ne reste sur une tournée supprimée.
 * La dernière tournée ne peut pas être supprimée.
 */
export async function supprimerTournee(
  tourneeId: string,
  confirmationNom: string,
  attendu: EmpreintesAttendues,
) {
  if (etat.tournees.length <= 1) {
    throw new DataLayerError('derniere-tournee', 'Impossible de supprimer la dernière tournée.');
  }
  if (tourneeId === etat.activeId) {
    const autre = etat.tournees.find((t) => t.id !== tourneeId);
    if (autre) await changerTournee(autre.id);
  }
  // Empreintes revérifiées DANS la transaction de suppression.
  const resultat = await deleteTourneeVerifiee(tourneeId, confirmationNom, attendu);
  await chargerTournees();
  return resultat;
}

/**
 * Restauration complète sur base vierge : caches vidés, restauration
 * atomique, puis rechargement (la tournée active devient la première de la
 * sauvegarde par ordre alphabétique) et mémorisation de ce choix.
 */
export async function restaurerSauvegarde(donnees: DonneesCompletes): Promise<void> {
  for (const p of participants) p.avant();
  try {
    await restaurerSurBaseVierge(donnees);
    // Boîtes aux lettres (identifiants conservés, comme les destinataires).
    await restaurerBoites(donnees.boites ?? []);
    // Plan des boîtes (identifiants et clés conservés).
    await restaurerColonnesPlan(donnees.planColonnes ?? []);
    // Ancienne sauvegarde : mentions RFX / FSD converties en statuts.
    await migrerStatuts().catch(() => {});
  } finally {
    await chargerTournees().catch(() => {});
    if (etat.activeId) await setTourneeActiveId(etat.activeId).catch(() => {});
    await Promise.all([...participants].map((p) => p.apres()));
  }
}

/**
 * Restauration « à côté » (base non vierge) : nouvelles tournées, rien de
 * modifié dans l'existant ; la tournée active et ses données ne changent
 * pas, seule la liste des tournées est rechargée.
 */
export async function restaurerACoteSynced(
  donnees: DonneesCompletes,
  date = new Date(),
): Promise<TourneeRestauree[]> {
  const correspondances = {
    idTournee: new Map<string, string>(),
    idRue: new Map<string, string>(),
    idBoite: new Map<string, string>(),
    idDestinataire: new Map<string, string>(),
  };
  const resultat = await restaurerACote(donnees, date, correspondances);
  // Boîtes aux lettres : nouveaux identifiants, rattachées aux nouvelles tournées et rues.
  await restaurerBoites(
    (donnees.boites ?? []).map((b) => ({
      ...b,
      id: correspondances.idBoite.get(b.id) as string,
      tourneeId: correspondances.idTournee.get(b.tourneeId) as string,
      rueId: b.rueId === null ? null : (correspondances.idRue.get(b.rueId) ?? null),
    })),
  );
  // Plan des boîtes : rattaché aux nouvelles tournées, boîtes et destinataires
  // (mêmes positions physiques, nouvelles clés).
  const cleRestauree = (c: string | null): string | null => {
    if (c === null) return null;
    if (c.startsWith('implicite:')) {
      const p = correspondances.idDestinataire.get(c.slice('implicite:'.length));
      return p ? `implicite:${p}` : null;
    }
    return correspondances.idBoite.get(c) ?? null;
  };
  await restaurerColonnesPlan(
    (donnees.planColonnes ?? []).map((l) => {
      const tourneeId = correspondances.idTournee.get(l.tourneeId) as string;
      return { ...l, id: idPlanColonne(tourneeId, l.adresse, l.panneau, l.colonne), tourneeId, emplacements: l.emplacements.map(cleRestauree) };
    }),
  );
  await migrerStatuts().catch(() => {});
  await chargerTournees();
  return resultat;
}

/** Tests uniquement. */
export function __resetTourneeStoreForTests(): void {
  etat = ETAT_INITIAL;
  filtre = null;
  enCours = null;
  sequenceChangement = 0;
  ecouteurs.clear();
}
