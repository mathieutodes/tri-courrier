import type { DonneesCompletes } from '../db/empreintes';
import { canonicalJSON } from '../db/integrity';
import type { PlanColonne } from '../plan/modele';
import type { Boite, EtatBoite } from '../types/boite';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';
import { normaliserPanneau } from '../utils/emplacement';

/**
 * Modèle de synchronisation partagé avec le serveur
 * (supabase/migrations/0001_tri_courrier.sql). Les lignes sont au format du
 * serveur (snake_case) ; seuls les champs SYNCHRONISÉS sont comparés.
 */

export type TableSync = 'tournees' | 'rues' | 'destinataires' | 'boites' | 'plan_colonnes';
export const TABLES: TableSync[] = ['tournees', 'rues', 'boites', 'destinataires', 'plan_colonnes'];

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
    'rfx',
    'reexpedition',
    'reexpedition_debut',
    'reexpedition_fin',
    'remarque',
    'boite_id',
  ],
  boites: [
    'id',
    'tournee_id',
    'adresse',
    'numero_rue',
    'rue_id',
    'panneau',
    'colonne',
    'logement',
    'etat',
    'verifie_le',
    'signature',
    'controle_complet_le',
    'nb_ajoutes',
    'nb_modifies',
    'nb_retires',
  ],
  plan_colonnes: ['id', 'tournee_id', 'adresse', 'panneau', 'colonne', 'designation', 'emplacements'],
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
    // Statut indépendant de l'emplacement, groupe à part : les téléphones à
    // l'ancienne version ne l'envoient jamais, donc ne l'écrasent jamais.
    rfx: ['rfx'],
    reexpedition: ['reexpedition', 'reexpedition_debut', 'reexpedition_fin'],
    remarque: ['remarque'],
    // Groupe à part : les téléphones à l'ancienne version ne l'écrasent jamais.
    boite: ['boite_id'],
  },
  boites: {
    adresse: ['adresse', 'numero_rue', 'rue_id'],
    localisation: ['colonne', 'panneau', 'logement'],
    verification: ['etat', 'verifie_le', 'signature', 'nb_ajoutes', 'nb_modifies', 'nb_retires'],
    controle: ['controle_complet_le'],
  },
  // Plan des boîtes : l'ORDRE PHYSIQUE complet d'une colonne est un seul
  // groupe. Un déplacement remplace tout l'ordre de la colonne : jamais deux
  // boîtes à la même position, jamais un ordre mêlant deux téléphones.
  plan_colonnes: {
    adresse: ['adresse'],
    emplacement: ['panneau', 'colonne'],
    designation: ['designation'],
    emplacements: ['emplacements'],
  },
};

export function cle(table: TableSync, id: string): string {
  return `${table}:${id}`;
}

const CHAMPS_DATE_HEURE = new Set(['verifie_le', 'controle_complet_le']);

/**
 * Valeur comparable d'un champ. `rfx` : booléen strict — une ligne de base
 * antérieure à ce champ (absent) vaut `false`, jamais une différence.
 */
function valeurChamp(ligne: Record<string, unknown>, c: string): unknown {
  return c === 'rfx' ? ligne[c] === true : (ligne[c] ?? null);
}

export function donneesSync(table: TableSync, ligne: Record<string, unknown>): Ligne {
  const out: Record<string, unknown> = {};
  for (const c of CHAMPS[table]) {
    if (c === 'panneau') out[c] = normaliserPanneau(ligne[c]);
    else if (c === 'emplacements') out[c] = emplacementsDepuis(ligne[c]);
    else out[c] = table === 'boites' && CHAMPS_DATE_HEURE.has(c) ? dateIso(ligne[c]) : valeurChamp(ligne, c);
  }
  return out as Ligne;
}

export function egal(table: TableSync, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return canonicalJSON(donneesSync(table, a)) === canonicalJSON(donneesSync(table, b));
}

export function valeursGroupe(ligne: Record<string, unknown>, champs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of champs) out[c] = valeurChamp(ligne, c);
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
    rfx: p.rfx === true,
    reexpedition: p.reexpedition,
    reexpedition_debut: p.reexpeditionDebut ?? null,
    reexpedition_fin: p.reexpeditionFin ?? null,
    remarque: p.remarque,
    boite_id: p.boiteId ?? null,
  };
}

export function ligneBoite(b: Boite): Ligne {
  return {
    id: b.id,
    tournee_id: b.tourneeId,
    adresse: b.adresse,
    numero_rue: b.numeroRue,
    rue_id: b.rueId,
    panneau: b.panneau,
    colonne: b.colonne,
    logement: b.logement,
    etat: b.etat,
    verifie_le: b.verifieLe,
    signature: b.signature,
    controle_complet_le: b.controleCompletLe,
    nb_ajoutes: b.nbAjoutes,
    nb_modifies: b.nbModifies,
    nb_retires: b.nbRetires,
  };
}

export function lignePlanColonne(l: PlanColonne): Ligne {
  return {
    id: l.id,
    tournee_id: l.tourneeId,
    adresse: l.adresse,
    panneau: l.panneau,
    colonne: l.colonne,
    designation: l.designation,
    emplacements: l.emplacements,
  };
}

/** Emplacements reçus : tableau de clés (texte) ou `null`, toujours. */
function emplacementsDepuis(v: unknown): (string | null)[] {
  if (!Array.isArray(v)) return [];
  return v.map((e) => (typeof e === 'string' && e !== '' ? e : null));
}

export function planColonneDepuisLigne(l: Record<string, unknown>): PlanColonne {
  return {
    id: String(l.id),
    tourneeId: String(l.tournee_id),
    adresse: String(l.adresse ?? ''),
    panneau: normaliserPanneau(l.panneau),
    colonne: Number(l.colonne),
    designation: typeof l.designation === 'string' && l.designation !== '' ? l.designation : null,
    emplacements: emplacementsDepuis(l.emplacements),
  };
}

const ETATS_BOITE: EtatBoite[] = ['a-verifier', 'confirme', 'modifie'];

/** Dates serveur (timestamptz) normalisées en ISO pour comparaison stable. */
function dateIso(v: unknown): string | null {
  if (typeof v !== 'string' || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function boiteDepuisLigne(l: Record<string, unknown>): Boite {
  const etat = ETATS_BOITE.includes(l.etat as EtatBoite) ? (l.etat as EtatBoite) : 'a-verifier';
  return {
    id: String(l.id),
    tourneeId: String(l.tournee_id),
    adresse: String(l.adresse ?? ''),
    numeroRue: (l.numero_rue as number | null) ?? null,
    rueId: (l.rue_id as string | null) ?? null,
    panneau: normaliserPanneau(l.panneau),
    colonne: (l.colonne as number | null) ?? null,
    logement: (l.logement as string | null) ?? null,
    etat,
    verifieLe: dateIso(l.verifie_le),
    signature: (l.signature as string | null) ?? null,
    controleCompletLe: dateIso(l.controle_complet_le),
    nbAjoutes: Number(l.nb_ajoutes ?? 0),
    nbModifies: Number(l.nb_modifies ?? 0),
    nbRetires: Number(l.nb_retires ?? 0),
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
    panneau: normaliserPanneau(l.panneau),
    logement: (l.logement as string | null) ?? null,
    ...(l.rfx === true ? { rfx: true } : {}),
    reexpedition: l.reexpedition === true,
    reexpeditionDebut: (l.reexpedition_debut as string | null) ?? null,
    reexpeditionFin: (l.reexpedition_fin as string | null) ?? null,
    remarque: (l.remarque as string | null) ?? null,
    ...(typeof l.boite_id === 'string' && l.boite_id ? { boiteId: l.boite_id } : {}),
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
  for (const b of d.boites ?? []) m.set(cle('boites', b.id), { table: 'boites', ligne: ligneBoite(b) });
  for (const l of d.planColonnes ?? []) {
    m.set(cle('plan_colonnes', l.id), { table: 'plan_colonnes', ligne: lignePlanColonne(l) });
  }
  return m;
}
