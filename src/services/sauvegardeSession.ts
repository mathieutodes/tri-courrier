import { useSyncExternalStore } from 'react';
import { getPersons, getRues, lireToutesLesDonnees, type EmpreintesAttendues } from '../db/database';
import { empreinteDonnees, empreinteTournee } from '../db/empreintes';
import { enregistrerCopieSecuriteVerifiee, lireCopieSecurite, type CopieSecurite } from '../db/backupStore';
import type { Tournee } from '../types/tournee';
import { analyserSauvegarde, genererSauvegardeComplete } from './sauvegardeComplete';

/**
 * Preuves exigées avant la suppression d'une tournée (mémoire de session).
 *
 * 1. COPIE DE SÉCURITÉ LOCALE : sauvegarde complète enregistrée dans la base
 *    séparée `tri-courrier-sauvegardes` (store `copies`), relue et vérifiée.
 *    Contrairement à un téléchargement (dont on ne peut pas savoir si le
 *    fichier a réellement été conservé), elle est récupérable à tout moment
 *    depuis « Sauvegarde et restauration ». Jamais supprimée.
 * 2. EXPORT DE LA TOURNÉE : fichier JSON téléchargé + confirmation explicite
 *    de l'utilisateur qu'il l'a bien enregistré (attestation, dans l'écran).
 *
 * Chaque preuve porte une EMPREINTE : la suppression compare ces empreintes
 * aux données DANS SA PROPRE TRANSACTION (voir `deleteTourneeVerifiee`).
 */

interface PreuveCopie {
  copieId: string;
  empreinte: string;
}

const copies = new Map<string, PreuveCopie>(); // tourneeId -> copie locale
const exportsTournees = new Map<string, string>(); // tourneeId -> empreinte
let version = 0;
const ecouteurs = new Set<() => void>();

function notifier(): void {
  version++;
  for (const e of ecouteurs) e();
}

export { empreinteTournee };

export function enregistrerExportTournee(tourneeId: string, empreinteContenu: string): void {
  exportsTournees.set(tourneeId, empreinteContenu);
  notifier();
}

/**
 * Crée la copie de sécurité locale vérifiée préalable à la suppression de
 * `tournee` : sauvegarde complète générée et contrôlée, puis enregistrée et
 * relue dans le stockage séparé. Lève une erreur au moindre échec.
 */
export async function creerCopieAvantSuppression(tournee: Tournee): Promise<CopieSecurite> {
  const s = await genererSauvegardeComplete();
  const copie = await enregistrerCopieSecuriteVerifiee({
    type: 'avant-suppression',
    json: s.json,
    empreinte: s.empreinte,
    contexte: { tourneeId: tournee.id, nomTournee: tournee.nom },
    resume: {
      tournees: s.resume.tournees.length,
      destinataires: s.resume.totalDestinataires,
      rues: s.resume.totalRues,
    },
  });
  copies.set(tournee.id, { copieId: copie.id, empreinte: copie.empreinte });
  notifier();
  return copie;
}

export function subscribeSauvegardeSession(e: () => void): () => void {
  ecouteurs.add(e);
  return () => {
    ecouteurs.delete(e);
  };
}

/** Hook : se met à jour à chaque nouvelle copie / export enregistré. */
export function useSauvegardeSession(): number {
  return useSyncExternalStore(subscribeSauvegardeSession, () => version, () => version);
}

export interface PrerequisSuppression {
  /** Copie locale présente, relisible, valide ET correspondant aux données actuelles. */
  copieOk: boolean;
  /** Export JSON de la tournée correspondant à son contenu actuel. */
  exportOk: boolean;
}

/**
 * Revérifie les preuves à partir des données ACTUELLES (lecture seule). La
 * copie est RELUE dans le stockage séparé et réanalysée intégralement.
 */
export async function verifierPrerequisSuppression(tournee: Tournee): Promise<PrerequisSuppression> {
  const [toutes, rues, persons] = await Promise.all([
    lireToutesLesDonnees(),
    getRues(tournee.id),
    getPersons(tournee.id),
  ]);
  const preuve = copies.get(tournee.id);
  let copieOk = false;
  if (preuve && preuve.empreinte === empreinteDonnees(toutes)) {
    const copie = await lireCopieSecurite(preuve.copieId).catch(() => undefined);
    const analyse = copie ? analyserSauvegarde(copie.json) : null;
    copieOk =
      !!copie &&
      !!analyse?.ok &&
      !!analyse.donnees &&
      copie.empreinte === preuve.empreinte &&
      empreinteDonnees(analyse.donnees) === preuve.empreinte;
  }
  return {
    copieOk,
    exportOk: exportsTournees.get(tournee.id) === empreinteTournee(tournee, rues, persons),
  };
}

/** Empreintes à revérifier dans la transaction de suppression (ou `null`). */
export function empreintesAttendues(tourneeId: string): EmpreintesAttendues | null {
  const copie = copies.get(tourneeId);
  const exp = exportsTournees.get(tourneeId);
  return copie && exp ? { base: copie.empreinte, tournee: exp } : null;
}

/** Tests uniquement. */
export function __resetSauvegardeSessionForTests(): void {
  copies.clear();
  exportsTournees.clear();
  version = 0;
  ecouteurs.clear();
}
