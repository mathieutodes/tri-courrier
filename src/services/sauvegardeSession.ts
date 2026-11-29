import { useSyncExternalStore } from 'react';
import { getPersons, getRues, lireToutesLesDonnees } from '../db/database';
import { empreinte } from '../db/integrity';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';
import { empreinteDonnees, type ResumeSauvegarde } from './sauvegardeComplete';

/**
 * Preuves de sauvegarde de la SESSION en cours (mémoire uniquement), exigées
 * avant la suppression d'une tournée. Chaque preuve est une EMPREINTE du
 * contenu au moment de la sauvegarde : elle n'est valable que tant que les
 * données n'ont pas changé depuis (revérifié juste avant la suppression).
 */

export interface SauvegardeVerifiee {
  empreinte: string;
  le: string;
  nomFichier: string;
  resume: ResumeSauvegarde;
}

let derniereSauvegarde: SauvegardeVerifiee | null = null;
const exportsTournees = new Map<string, string>();
let version = 0;
const ecouteurs = new Set<() => void>();

function notifier(): void {
  version++;
  for (const e of ecouteurs) e();
}

export function enregistrerSauvegardeVerifiee(s: SauvegardeVerifiee): void {
  derniereSauvegarde = s;
  notifier();
}

export function getDerniereSauvegardeVerifiee(): SauvegardeVerifiee | null {
  return derniereSauvegarde;
}

/** Empreinte du contenu d'UNE tournée (tournée, rues, destinataires). */
export function empreinteTournee(tournee: Tournee, rues: Rue[], persons: Person[]): string {
  const parId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
  return empreinte({
    tournee: { id: tournee.id, nom: tournee.nom, creeLe: tournee.creeLe },
    rues: [...rues].sort(parId),
    destinataires: [...persons].sort(parId),
  });
}

export function enregistrerExportTournee(tourneeId: string, empreinteContenu: string): void {
  exportsTournees.set(tourneeId, empreinteContenu);
  notifier();
}

export function subscribeSauvegardeSession(e: () => void): () => void {
  ecouteurs.add(e);
  return () => {
    ecouteurs.delete(e);
  };
}

/** Hook : se met à jour à chaque nouvelle sauvegarde / export enregistré. */
export function useSauvegardeSession(): number {
  return useSyncExternalStore(subscribeSauvegardeSession, () => version, () => version);
}

export interface PrerequisSuppression {
  /** Copie de sécurité complète vérifiée ET toujours à jour. */
  sauvegardeOk: boolean;
  /** Export JSON de la tournée fait ET toujours à jour. */
  exportOk: boolean;
}

/**
 * Revérifie, à partir des données ACTUELLES, que la sauvegarde complète et
 * l'export de la tournée correspondent toujours au contenu (aucune
 * modification depuis). Lecture seule.
 */
export async function verifierPrerequisSuppression(tournee: Tournee): Promise<PrerequisSuppression> {
  const [toutes, rues, persons] = await Promise.all([
    lireToutesLesDonnees(),
    getRues(tournee.id),
    getPersons(tournee.id),
  ]);
  return {
    sauvegardeOk: derniereSauvegarde !== null && derniereSauvegarde.empreinte === empreinteDonnees(toutes),
    exportOk: exportsTournees.get(tournee.id) === empreinteTournee(tournee, rues, persons),
  };
}

/** Tests uniquement. */
export function __resetSauvegardeSessionForTests(): void {
  derniereSauvegarde = null;
  exportsTournees.clear();
  version = 0;
  ecouteurs.clear();
}
