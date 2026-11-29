import type { DonneesCompletes } from '../db/empreintes';
import { canonicalJSON } from '../db/integrity';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';

/**
 * Modèle de synchronisation partagé avec le serveur
 * (supabase/migrations/0001_tri_courrier.sql). Les lignes sont au format du
 * serveur (snake_case) ; seuls les champs SYNCHRONISÉS sont comparés.
 */

export type TableSync = 'tournees' | 'rues' | 'destinataires';
export const TABLES: TableSync[] = ['tournees', 'rues', 'destinataires'];

export type Ligne = Record<string, unknown> & { id: string };

/** Champs de données synchronisés (les métadonnées serveur sont exclues). */
export const CHAMPS: Record<TableSync, string[]> = {
  tournees: ['id', 'nom'],
  rues: ['id', 'tournee_id', 'nom'],
  destinataires: [
    'id',
    'tournee_id',
    'nom',
    'prenom',
    'adresse',
    'numero_rue',
    'rue_id',
    'colonne',
    'panneau',
    'logement',
    'reexpedition',
    'reexpedition_debut',
    'reexpedition_fin',
    'remarque',
  ],
};

/**
 * Groupes de champs traités ATOMIQUEMENT (identiques au serveur, voir
 * `tri.groupes`) : jamais une date de réexpédition d'un téléphone et l'autre
 * d'un autre téléphone, jamais une adresse et une rue incohérentes.
 */
export const GROUPES: Record<TableSync, Record<string, string[]>> = {
  tournees: { nom: ['nom'] },
  rues: { nom: ['nom'] },
  destinataires: {
    nom: ['nom'],
    prenom: ['prenom'],
    adresse: ['adresse', 'numero_rue', 'rue_id'],
    localisation: ['colonne', 'panneau', 'logement'],
    reexpedition: ['reexpedition', 'reexpedition_debut', 'reexpedition_fin'],
    remarque: ['remarque'],
  },
};

export function cle(table: TableSync, id: string): string {
  return `${table}:${id}`;
}

export function donneesSync(table: TableSync, ligne: Record<string, unknown>): Ligne {
  const out: Record<string, unknown> = {};
  for (const c of CHAMPS[table]) out[c] = ligne[c] ?? null;
  return out as Ligne;
}

export function egal(table: TableSync, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return canonicalJSON(donneesSync(table, a)) === canonicalJSON(donneesSync(table, b));
}

export function valeursGroupe(ligne: Record<string, unknown>, champs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of champs) out[c] = ligne[c] ?? null;
  return out;
}

export function groupeEgal(a: Record<string, unknown>, b: Record<string, unknown>, champs: string[]): boolean {
  return canonicalJSON(valeursGroupe(a, champs)) === canonicalJSON(valeursGroupe(b, champs));
}

/** Groupes dont la valeur diffère entre `a` et `b`. */
export function groupesModifies(table: TableSync, a: Record<string, unknown>, b: Record<string, unknown>): string[][] {
  return Object.values(GROUPES[table]).filter((champs) => !groupeEgal(a, b, champs));
}

/**
 * Rebasage après une réponse du serveur : pour chaque groupe, si l'utilisateur
 * ne l'a PAS modifié depuis la préparation de l'envoi (`prepare`), on prend la
 * valeur du serveur ; sinon on GARDE la saisie plus récente (elle sera envoyée
 * au cycle suivant). Aucune modification faite pendant une synchronisation
 * n'est donc perdue.
 */
export function rebaser(
  table: TableSync,
  actuelle: Record<string, unknown>,
  prepare: Record<string, unknown> | null,
  serveur: Record<string, unknown>,
): Ligne {
  const out: Record<string, unknown> = donneesSync(table, serveur);
  for (const champs of Object.values(GROUPES[table])) {
    const inchange = prepare !== null && groupeEgal(actuelle, prepare, champs);
    if (!inchange && prepare !== null) Object.assign(out, valeursGroupe(actuelle, champs));
  }
  return out as Ligne;
}

// ---------- Conversions données locales <-> lignes ----------

export function ligneTournee(t: Tournee): Ligne {
  return { id: t.id, nom: t.nom };
}

export function ligneRue(r: Rue & { tourneeId: string }): Ligne {
  return { id: r.id, tournee_id: r.tourneeId, nom: r.nom };
}

export function ligneDestinataire(p: Person & { tourneeId: string }): Ligne {
  return {
    id: p.id,
    tournee_id: p.tourneeId,
    nom: p.nom,
    prenom: p.prenom,
    adresse: p.adresse,
    numero_rue: p.numeroRue,
    rue_id: p.rueId,
    colonne: p.colonne,
    panneau: p.panneau,
    logement: p.logement,
    reexpedition: p.reexpedition,
    reexpedition_debut: p.reexpeditionDebut ?? null,
    reexpedition_fin: p.reexpeditionFin ?? null,
    remarque: p.remarque,
  };
}

export function tourneeDepuisLigne(l: Record<string, unknown>, creeLeParDefaut = new Date().toISOString()): Tournee {
  return { id: String(l.id), nom: String(l.nom), creeLe: typeof l.cree_le === 'string' ? l.cree_le : creeLeParDefaut };
}

export function rueDepuisLigne(l: Record<string, unknown>): Rue & { tourneeId: string } {
  return { id: String(l.id), nom: String(l.nom), tourneeId: String(l.tournee_id) };
}

export function destinataireDepuisLigne(l: Record<string, unknown>): Person & { tourneeId: string } {
  return {
    id: String(l.id),
    tourneeId: String(l.tournee_id),
    nom: String(l.nom),
    prenom: (l.prenom as string | null) ?? null,
    adresse: String(l.adresse),
    numeroRue: (l.numero_rue as number | null) ?? null,
    rueId: (l.rue_id as string | null) ?? null,
    colonne: (l.colonne as number | null) ?? null,
    panneau: (l.panneau as number | null) ?? null,
    logement: (l.logement as string | null) ?? null,
    reexpedition: l.reexpedition === true,
    reexpeditionDebut: (l.reexpedition_debut as string | null) ?? null,
    reexpeditionFin: (l.reexpedition_fin as string | null) ?? null,
    remarque: (l.remarque as string | null) ?? null,
  };
}

/** Toutes les lignes locales, indexées par clé `table:id`. */
export function lignesLocales(d: DonneesCompletes): Map<string, { table: TableSync; ligne: Ligne }> {
  const m = new Map<string, { table: TableSync; ligne: Ligne }>();
  for (const t of d.tournees) m.set(cle('tournees', t.id), { table: 'tournees', ligne: ligneTournee(t) });
  for (const r of d.rues) m.set(cle('rues', r.id), { table: 'rues', ligne: ligneRue(r) });
  for (const p of d.destinataires) {
    m.set(cle('destinataires', p.id), { table: 'destinataires', ligne: ligneDestinataire(p) });
  }
  return m;
}
