import { normalizeText } from '../utils/normalizeText';
import type { ConflitLocal, EntreeBase } from './contrats';
import { CHAMPS, cle, type TableSync } from './modele';

/**
 * Situation d'une anomalie, comparée à la dernière version connue du SERVEUR
 * (jamais à la seule copie du téléphone) :
 *  - 'resolue' : la valeur écartée est déjà enregistrée sur le serveur ;
 *  - 'obsolete' : plus rien à récupérer (fiche disparue, aucune valeur) ;
 *  - 'non-synchronisee' : contient une saisie absente du serveur. Dans le
 *    doute, c'est toujours ce classement qui est retenu.
 */
export type SituationAnomalie = 'resolue' | 'obsolete' | 'non-synchronisee';

export interface AnomalieClassee extends ConflitLocal {
  situation: SituationAnomalie;
}

const texte = (v: unknown): string =>
  v === null || v === undefined || v === false ? '' : Array.isArray(v) ? JSON.stringify(v) : String(v);
const memeValeur = (a: unknown, b: unknown) => {
  if (texte(a) === texte(b)) return true;
  const [x, y] = [texte(a), texte(b)];
  return /^\d{4}-\d\d-\d\dT/.test(x) && /^\d{4}-\d\d-\d\dT/.test(y) && Date.parse(x) === Date.parse(y);
};

/** Même contenu, quels que soient l'identifiant et la rue liée. */
function empreinte(table: TableSync, v: Record<string, unknown>): string {
  const champs =
    table === 'destinataires'
      ? ['adresse', 'nom', 'prenom', 'panneau', 'colonne', 'logement', 'rfx', 'remarque', 'reexpedition', 'reexpedition_debut', 'reexpedition_fin']
      : ['nom'];
  // `rfx` absent (ligne antérieure à ce champ) = désactivé.
  return JSON.stringify([table, ...champs.map((c) => normalizeText(c === 'rfx' ? (v[c] === true ? 'oui' : '') : texte(v[c])))]);
}

export function classerAnomalies(conflits: ConflitLocal[], base: Record<string, EntreeBase>): AnomalieClassee[] {
  const connues = new Set<string>();
  for (const b of Object.values(base)) {
    if (b.table === 'boites' || b.table === 'plan_colonnes') continue;
    const e = empreinte(b.table, b.ligne);
    connues.add(e);
    connues.add(`${texte(b.ligne.tournee_id)} ${e}`);
  }

  return conflits.map((c) => ({ ...c, situation: situation(c) }));

  function situation(c: ConflitLocal): SituationAnomalie {
    const table = c.table as TableSync;
    const brut = c.valeurEcartee as Record<string, unknown> | null | undefined;
    if (!brut || typeof brut !== 'object' || !(table in CHAMPS)) return 'obsolete';
    const serveur = base[cle(table, c.enregistrementId)]?.ligne;
    // Refus du serveur : l'opération complète est conservée.
    const type = 'op_id' in brut && typeof brut.type === 'string' ? brut.type : null;
    if (type === 'supprimer') return serveur ? 'non-synchronisee' : 'resolue';
    const v = (type === 'creer' ? brut.valeurs : type === 'modifier' ? brut.apres : brut) as Record<string, unknown> | undefined;
    if (!v || typeof v !== 'object') return 'obsolete';
    const champs = CHAMPS[table].filter((k) => k in v);
    if (serveur && champs.every((k) => memeValeur(v[k], serveur[k]))) return 'resolue';
    if (serveur) return 'non-synchronisee';
    // Fiche inconnue du serveur : complète, elle reste récupérable.
    const complete = typeof v.nom === 'string' && (table !== 'destinataires' || 'adresse' in v);
    if (table === 'boites' || table === 'plan_colonnes') return 'adresse' in v ? 'non-synchronisee' : 'obsolete';
    if (!complete) return 'obsolete';
    // Même tournée exigée, sauf si cette tournée n'existe pas sur le serveur.
    const t = texte(v.tournee_id) || (c.tourneeId ?? '');
    const prefixe = table !== 'tournees' && base[cle('tournees', t)] ? `${t} ` : '';
    return connues.has(prefixe + empreinte(table, v)) ? 'resolue' : 'non-synchronisee';
  }
}
