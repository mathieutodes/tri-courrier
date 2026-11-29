import type { AvertissementIntegrite } from './schema';

/**
 * Contrôles d'intégrité PURS (sans IndexedDB) : comparaison champ par champ
 * et validité des relations tournée / rue / destinataire.
 */

type Enregistrement = Record<string, unknown>;

/** JSON canonique : clés triées récursivement, `undefined` ignoré. */
export function canonicalJSON(value: unknown): string {
  return JSON.stringify(trier(value));
}

function trier(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(trier);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Enregistrement).sort()) {
      const v = (value as Enregistrement)[key];
      if (v !== undefined) out[key] = trier(v);
    }
    return out;
  }
  return value;
}

/** Empreinte courte (FNV-1a 32 bits) d'un contenu, pour affichage/diagnostic. */
export function empreinte(value: unknown): string {
  const s = canonicalJSON(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compare deux ensembles d'enregistrements par `id`, CHAMP PAR CHAMP.
 * Renvoie la liste des différences (vide si identiques).
 */
export function comparerEnregistrements(
  libelle: string,
  attendus: Enregistrement[],
  obtenus: Enregistrement[],
): string[] {
  const diffs: string[] = [];
  if (attendus.length !== obtenus.length) {
    diffs.push(`${libelle} : ${attendus.length} attendu(s), ${obtenus.length} obtenu(s)`);
  }
  const parId = new Map<unknown, Enregistrement>();
  for (const o of obtenus) parId.set(o.id, o);
  const vus = new Set<unknown>();
  for (const a of attendus) {
    vus.add(a.id);
    const o = parId.get(a.id);
    if (!o) {
      diffs.push(`${libelle} ${String(a.id)} : absent`);
      continue;
    }
    if (canonicalJSON(a) !== canonicalJSON(o)) {
      const champs = new Set([...Object.keys(a), ...Object.keys(o)]);
      const differents = [...champs].filter(
        (k) => canonicalJSON(a[k] ?? null) !== canonicalJSON(o[k] ?? null),
      );
      diffs.push(`${libelle} ${String(a.id)} : champ(s) modifié(s) ${differents.join(', ')}`);
    }
  }
  for (const o of obtenus) {
    if (!vus.has(o.id)) diffs.push(`${libelle} ${String(o.id)} : inattendu`);
  }
  return diffs;
}

export type CodeAnomalie =
  | 'identifiant-invalide'
  | 'aucune-tournee'
  | 'destinataire-orphelin'
  | 'rue-orpheline'
  | 'relation-inter-tournees'
  | 'journal-migration-absent'
  | 'migration-incomplete';

export interface Anomalie {
  code: CodeAnomalie;
  id?: string;
  detail: string;
}

export interface RapportIntegrite {
  erreurs: Anomalie[];
  avertissements: AvertissementIntegrite[];
}

/**
 * Vérifie les relations :
 * - toute tournée, rue et personne a un identifiant texte non vide ;
 * - au moins une tournée existe ;
 * - toute rue / personne appartient à une tournée EXISTANTE (sinon : orphelin,
 *   SIGNALÉ — jamais rattaché silencieusement) ;
 * - une personne ne référence jamais une rue d'une AUTRE tournée.
 * Une référence vers une rue inexistante est un simple AVERTISSEMENT : c'est
 * un état déjà possible en V1 (suppression d'une rue encore utilisée),
 * toléré par l'application, que l'on ne doit pas transformer en blocage.
 */
export function verifierRelations(donnees: {
  tournees: Enregistrement[];
  persons: Enregistrement[];
  rues: Enregistrement[];
}): RapportIntegrite {
  const erreurs: Anomalie[] = [];
  const avertissements: AvertissementIntegrite[] = [];
  const idValide = (v: unknown): v is string => typeof v === 'string' && v !== '';

  const tourneeIds = new Set<string>();
  for (const t of donnees.tournees) {
    if (!idValide(t.id)) erreurs.push({ code: 'identifiant-invalide', detail: 'Tournée sans identifiant valide' });
    else tourneeIds.add(t.id);
  }
  if (donnees.tournees.length === 0) {
    erreurs.push({ code: 'aucune-tournee', detail: 'Aucune tournée enregistrée' });
  }

  const rueTournee = new Map<string, unknown>();
  for (const r of donnees.rues) {
    if (!idValide(r.id)) {
      erreurs.push({ code: 'identifiant-invalide', detail: 'Rue sans identifiant valide' });
      continue;
    }
    rueTournee.set(r.id, r.tourneeId);
    if (!idValide(r.tourneeId) || !tourneeIds.has(r.tourneeId)) {
      erreurs.push({
        code: 'rue-orpheline',
        id: r.id,
        detail: `Rue « ${String(r.nom)} » rattachée à aucune tournée existante`,
      });
    }
  }

  for (const p of donnees.persons) {
    if (!idValide(p.id)) {
      erreurs.push({ code: 'identifiant-invalide', detail: 'Destinataire sans identifiant valide' });
      continue;
    }
    if (!idValide(p.tourneeId) || !tourneeIds.has(p.tourneeId)) {
      erreurs.push({
        code: 'destinataire-orphelin',
        id: p.id,
        detail: `Destinataire « ${String(p.nom)} » rattaché à aucune tournée existante`,
      });
      continue;
    }
    const rueId = p.rueId;
    if (rueId === null || rueId === undefined) continue;
    if (!rueTournee.has(String(rueId))) {
      avertissements.push({
        code: 'rue-introuvable',
        id: p.id,
        detail: `Destinataire « ${String(p.nom)} » : rue référencée introuvable`,
      });
    } else if (rueTournee.get(String(rueId)) !== p.tourneeId) {
      erreurs.push({
        code: 'relation-inter-tournees',
        id: p.id,
        detail: `Destinataire « ${String(p.nom)} » associé à une rue d'une autre tournée`,
      });
    }
  }

  return { erreurs, avertissements };
}
