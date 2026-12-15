import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import type { PlanColonne } from '../plan/modele';
import { extraireStatuts, normaliserPanneau, parseColonne, parseLogement, parsePanneau } from '../utils/emplacement';
import { normalizeText } from '../utils/normalizeText';
import {
  formatReexpeditionPeriode,
  getReexpeditionStatus,
  validateReexpeditionPeriode,
  type CivilDate,
} from '../utils/reexpedition';
import type { GroupeDoublons } from './detection';

/**
 * FUSION D'UN GROUPE DE DOUBLONS : aperçu de la fiche finale, SOURCE UNIQUE
 * (écran, fusion en masse, tests). Pure : rien n'est écrit ici.
 *
 * Règles (indépendantes de l'ordre des fiches) :
 *  - une valeur vide n'écrase jamais une valeur renseignée ; une valeur
 *    présente sur une seule fiche est conservée ; des valeurs identiques ne
 *    comptent qu'une fois ; des valeurs DIFFÉRENTES = conflit, tranché par
 *    l'ADMIN (jamais « la plus récente ») ;
 *  - RFX conservé s'il est activé sur au moins une fiche ; anciens
 *    marqueurs RFX / FSD convertis comme partout ailleurs ;
 *  - réexpédition : activée si une fiche l'a ; période commune conservée ;
 *    périodes différentes (ou datée / sans date) : choix de l'ADMIN, jamais
 *    de période inventée, jamais de réactivation d'une période expirée ;
 *  - remarques distinctes toutes conservées (seules les identiques sont
 *    réunies), jamais tronquées ;
 *  - boîte physique : celle de la seule fiche qui en a une, la boîte commune,
 *    sinon choix de l'ADMIN. Aucune boîte n'est fusionnée, déplacée ni
 *    supprimée ; les autres occupants et le plan ne changent pas.
 */

export const MAX_REMARQUE = 2000;
export const LIBRE = 'libre';

export type CleChamp = 'identite' | 'adresse' | 'panneau' | 'colonne' | 'logement' | 'reexpedition' | 'boite';

export const LIBELLES_CHAMPS: Record<CleChamp | 'rfx' | 'remarque', string> = {
  identite: 'Nom et prénom',
  adresse: 'Adresse',
  panneau: 'Panneau',
  colonne: 'Colonne',
  logement: 'Logement',
  reexpedition: 'Réexpédition',
  boite: 'Boîte physique',
  rfx: 'RFX',
  remarque: 'Remarque',
};

export interface OptionFusion {
  cle: string;
  libelle: string;
  /** Fiches portant cette valeur. */
  sources: string[];
}

export interface ChampFusion {
  champ: CleChamp;
  options: OptionFusion[];
  /** Option retenue d'office (valeur unique) ; null : conflit à trancher. */
  auto: string | null;
  /** Une autre valeur peut être saisie. */
  libre: boolean;
  message?: string;
}

export interface SaisieLibre {
  nom?: string;
  prenom?: string;
  panneau?: string;
  colonne?: string;
  logement?: string;
  debut?: string;
  fin?: string;
}

export interface Decisions {
  choix: Partial<Record<CleChamp, string>>;
  libre: SaisieLibre;
  /** Remarque finale corrigée par l'ADMIN. */
  remarque?: string;
  /** Fiches écartées de la fusion (groupes potentiels). */
  exclues: string[];
}

export const DECISIONS_VIDES: Decisions = { choix: {}, libre: {}, exclues: [] };

export interface ContexteFusion {
  /** Boîtes de la tournée (actives). */
  boites: Boite[];
  /** Plan des boîtes (toutes adresses de la tournée). */
  plans: PlanColonne[];
  /** Tous les destinataires de la tournée (occupants des boîtes). */
  occupants: Person[];
  today: CivilDate;
}

export interface PositionPlan {
  panneau: string;
  colonne: number;
  position: number;
  designation: string | null;
}

export interface Apercu {
  /** Fiches réellement fusionnées (exclusions retirées), triées par identifiant. */
  fiches: Person[];
  champs: ChampFusion[];
  /** Fiche conservée (identifiant existant). */
  conserve: string | null;
  retires: string[];
  /** Fiche finale, si tous les conflits sont tranchés et les saisies valides. */
  finale: Person | null;
  remarqueProposee: string | null;
  /** Champs dont la valeur finale vient d'une autre fiche que la conservée. */
  recuperes: (CleChamp | 'rfx' | 'remarque')[];
  /** Conflits encore à trancher. */
  aTrancher: CleChamp[];
  erreurs: string[];
  /** Groupe exact sans aucun conflit : fusion en masse possible. */
  automatique: boolean;
}

// ---------------------------------------------------------------- outils

const diacritiques = (s: string) => s.normalize('NFD').length - s.length;
const nomComplet = (nom: string, prenom: string | null) => `${nom}${prenom ? ` ${prenom}` : ''}`;

/** Fiche avec les anciens marqueurs RFX / FSD convertis en statuts. */
function normaliser(p: Person): Person {
  const s = extraireStatuts({ ...p });
  const { rfxDetecte, fsdDetecte, ...reste } = s;
  return {
    ...(reste as Person),
    rfx: p.rfx === true || rfxDetecte || undefined,
    reexpedition: p.reexpedition || fsdDetecte,
  };
}

function trier(fiches: Person[]): Person[] {
  return [...fiches].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Variante retenue parmi des écritures équivalentes : la plus fréquente, puis la plus accentuée. */
function meilleure<T>(valeurs: T[], texte: (v: T) => string): T {
  const comptes = new Map<string, number>();
  for (const v of valeurs) comptes.set(texte(v), (comptes.get(texte(v)) ?? 0) + 1);
  return [...valeurs].sort((a, b) => {
    const ta = texte(a);
    const tb = texte(b);
    return (comptes.get(tb) ?? 0) - (comptes.get(ta) ?? 0) || diacritiques(tb) - diacritiques(ta) || (ta < tb ? -1 : ta > tb ? 1 : 0);
  })[0];
}

/** Regroupe les valeurs non vides par clé de comparaison. */
function regrouper<T>(fiches: Person[], valeur: (p: Person) => T | null, cle: (v: T) => string) {
  const groupes = new Map<string, { valeurs: T[]; sources: string[] }>();
  for (const p of fiches) {
    const v = valeur(p);
    if (v === null) continue;
    const k = cle(v);
    const g = groupes.get(k) ?? { valeurs: [], sources: [] };
    g.valeurs.push(v);
    g.sources.push(p.id);
    groupes.set(k, g);
  }
  return [...groupes.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function champ(nom: CleChamp, options: OptionFusion[], libre: boolean, message?: string): ChampFusion {
  return { champ: nom, options, auto: options.length <= 1 ? (options[0]?.cle ?? null) : null, libre, message };
}

/** Position d'une fiche dans le plan des boîtes de son adresse (sa boîte, ou elle-même). */
export function positionDansPlan(p: Person, plans: PlanColonne[]): PositionPlan | null {
  const adresse = normalizeText(p.adresse);
  const cles = [p.boiteId, `implicite:${p.id}`].filter((c): c is string => !!c);
  for (const l of plans) {
    if (l.tourneeId !== p.tourneeId || normalizeText(l.adresse) !== adresse) continue;
    const i = l.emplacements.findIndex((e) => e !== null && cles.includes(e));
    if (i >= 0) return { panneau: String(l.panneau ?? ''), colonne: l.colonne, position: i + 1, designation: l.designation };
  }
  return null;
}

export function libellePosition(pos: PositionPlan): string {
  return `Plan : ${pos.designation ? `${pos.designation} · ` : ''}panneau ${pos.panneau}, colonne ${pos.colonne}, boîte ${pos.position}`;
}

function libellePeriode(p: Person, today: CivilDate): string {
  const periode = formatReexpeditionPeriode(p.reexpeditionDebut, p.reexpeditionFin);
  if (!periode) return 'Réexpédition sans date (permanente)';
  const statut = getReexpeditionStatus(p, today);
  const etat = statut === 'expiree' ? ' — expirée' : statut === 'a_venir' ? ' — à venir' : ' — en cours';
  return `${periode}${etat}`;
}

export function libelleBoite(b: Boite | undefined, occupants: number): string {
  if (!b) return `Boîte groupée (${occupants} occupant${occupants > 1 ? 's' : ''})`;
  const lieu = [
    b.panneau !== null ? `panneau ${b.panneau}` : null,
    b.colonne !== null ? `colonne ${b.colonne}` : null,
    b.logement ? `logement ${b.logement}` : null,
  ].filter(Boolean);
  return `Boîte ${lieu.length ? lieu.join(', ') : 'sans emplacement'} · ${occupants} occupant${occupants > 1 ? 's' : ''}`;
}

// ---------------------------------------------------------------- aperçu

/** Options de chaque champ (conflits compris) pour les fiches données. */
export function champsDeFusion(fiches: Person[], ctx: ContexteFusion): ChampFusion[] {
  // Identité : un nom sans prénom est absorbé par le même nom avec prénom.
  const avecPrenom = new Set(fiches.filter((p) => p.prenom && p.prenom.trim()).map((p) => normalizeText(p.nom)));
  const identites = regrouper(
    fiches,
    (p) => (!(p.prenom && p.prenom.trim()) && avecPrenom.has(normalizeText(p.nom)) ? null : { nom: p.nom, prenom: p.prenom && p.prenom.trim() ? p.prenom : null }),
    (v) => `${normalizeText(v.nom)}|${normalizeText(v.prenom)}`,
  ).map(([cle, g]) => {
    const v = meilleure(g.valeurs, (x) => nomComplet(x.nom, x.prenom));
    return { cle, libelle: nomComplet(v.nom, v.prenom), sources: g.sources };
  });
  // Fiches absorbées (sans prénom) : sources de l'identité de même nom.
  for (const p of fiches) {
    if (identites.some((o) => o.sources.includes(p.id))) continue;
    const o = identites.find((x) => x.cle.startsWith(`${normalizeText(p.nom)}|`));
    if (o) o.sources.push(p.id);
  }

  const adresses = regrouper(fiches, (p) => p, (p) => normalizeText(p.adresse)).map(([cle, g]) => {
    const v = [...g.valeurs].sort((a, b) => Number(!!b.rueId) - Number(!!a.rueId) || Number(b.numeroRue !== null) - Number(a.numeroRue !== null))[0];
    return { cle, libelle: v.adresse, sources: g.sources };
  });

  const panneaux = regrouper(fiches, (p) => (p.panneau === null ? null : String(p.panneau)), (v) => normalizeText(v).toUpperCase()).map(
    ([cle, g]) => ({ cle, libelle: meilleure(g.valeurs, (x) => x), sources: g.sources }),
  );
  const colonnes = regrouper(fiches, (p) => p.colonne, (v) => String(v)).map(([cle, g]) => ({ cle, libelle: cle, sources: g.sources }));
  const logements = regrouper(fiches, (p) => (p.logement && p.logement.trim() ? p.logement.trim() : null), (v) => normalizeText(v)).map(
    ([cle, g]) => ({ cle, libelle: meilleure(g.valeurs, (x) => x), sources: g.sources }),
  );

  const periodes = regrouper(
    fiches,
    (p) => (p.reexpedition ? p : null),
    (p) => `${p.reexpeditionDebut ?? ''}|${p.reexpeditionFin ?? ''}`,
  ).map(([cle, g]) => ({ cle, libelle: libellePeriode(g.valeurs[0], ctx.today), sources: g.sources }));
  let messageReexp: string | undefined;
  if (periodes.length > 1) {
    const sansDate = periodes.some((o) => o.cle === '|');
    messageReexp = sansDate
      ? 'Une fiche a une réexpédition sans date, une autre une période datée : la fusion change la durée d’application. Choisissez la période à conserver.'
      : 'Périodes de réexpédition différentes : choisissez ou corrigez la période finale (aucune période n’est déduite automatiquement).';
  }

  const boites: OptionFusion[] = [];
  for (const p of fiches) {
    if (p.boiteId) {
      const o = boites.find((x) => x.cle === `boite:${p.boiteId}`);
      if (o) o.sources.push(p.id);
      else {
        const b = ctx.boites.find((x) => x.id === p.boiteId);
        const n = ctx.occupants.filter((x) => x.boiteId === p.boiteId).length;
        const pos = positionDansPlan(p, ctx.plans);
        boites.push({ cle: `boite:${p.boiteId}`, libelle: `${libelleBoite(b, n)}${pos ? ` · ${libellePosition(pos)}` : ''}`, sources: [p.id] });
      }
    } else {
      const pos = positionDansPlan(p, ctx.plans);
      if (pos) boites.push({ cle: `implicite:${p.id}`, libelle: `Boîte individuelle · ${libellePosition(pos)}`, sources: [p.id] });
    }
  }

  return [
    champ('identite', identites, true),
    champ('adresse', adresses, false),
    champ('panneau', panneaux, true),
    champ('colonne', colonnes, true),
    champ('logement', logements, true),
    champ('reexpedition', periodes, true, messageReexp),
    champ(
      'boite',
      boites,
      false,
      boites.length > 1 ? 'Fiches associées à des boîtes différentes : choisissez la bonne association (aucune boîte n’est fusionnée ni déplacée).' : undefined,
    ),
  ];
}

/** Remarques distinctes, chacune une seule fois (seules les identiques sont réunies). */
export function remarquesFusionnees(fiches: Person[]): string | null {
  const vues: string[] = [];
  for (const p of fiches) {
    const r = (p.remarque ?? '').trim();
    if (r !== '' && !vues.includes(r)) vues.push(r);
  }
  return vues.length ? vues.join('\n') : null;
}

function nbRenseignes(p: Person): number {
  return [p.prenom, p.panneau, p.colonne, p.logement, p.remarque, p.rueId, p.boiteId].filter((v) => v !== null && v !== undefined && v !== '').length
    + (p.rfx ? 1 : 0) + (p.reexpedition ? 1 : 0);
}

export function apercuFusion(groupe: GroupeDoublons, d: Decisions, ctx: ContexteFusion): Apercu {
  const fiches = trier(groupe.fiches.filter((p) => !d.exclues.includes(p.id)).map(normaliser));
  const champs = champsDeFusion(fiches, ctx);
  const erreurs: string[] = [];
  const aTrancher: CleChamp[] = [];
  const valeur = (c: CleChamp): string | null => {
    const ch = champs.find((x) => x.champ === c) as ChampFusion;
    const v = d.choix[c] ?? ch.auto;
    if (v === LIBRE && ch.libre) return LIBRE;
    if (v !== null && ch.options.some((o) => o.cle === v)) return v;
    if (ch.options.length > 0) aTrancher.push(c);
    return null;
  };
  const remarqueProposee = remarquesFusionnees(fiches);
  const vide: Apercu = {
    fiches,
    champs,
    conserve: null,
    retires: [],
    finale: null,
    remarqueProposee,
    recuperes: [],
    aTrancher,
    erreurs,
    automatique: false,
  };
  if (fiches.length < 2) {
    erreurs.push('Au moins deux fiches sont nécessaires pour une fusion.');
    return vide;
  }
  if (new Set(fiches.map((p) => p.tourneeId)).size > 1) {
    erreurs.push('Fiches de tournées différentes : fusion impossible.');
    return vide;
  }

  const vIdentite = valeur('identite');
  const vAdresse = valeur('adresse');
  const vPanneau = valeur('panneau');
  const vColonne = valeur('colonne');
  const vLogement = valeur('logement');
  const vReexp = valeur('reexpedition');
  const vBoite = valeur('boite');

  // Fiche conservée : celle qui porte la boîte retenue, sinon la plus complète.
  let conserve: Person;
  if (vBoite?.startsWith('implicite:')) {
    conserve = fiches.find((p) => p.id === vBoite.slice('implicite:'.length)) as Person;
  } else if (vBoite?.startsWith('boite:')) {
    conserve = fiches.find((p) => p.boiteId === vBoite.slice('boite:'.length)) as Person;
  } else {
    conserve = [...fiches].sort((a, b) => nbRenseignes(b) - nbRenseignes(a) || (a.id < b.id ? -1 : 1))[0];
  }
  const option = (c: CleChamp, v: string | null) => champs.find((x) => x.champ === c)?.options.find((o) => o.cle === v);
  const source = (c: CleChamp, v: string | null) => fiches.find((p) => p.id === option(c, v)?.sources[0]);

  // Identité
  let nom = conserve.nom;
  let prenom = conserve.prenom;
  if (vIdentite === LIBRE) {
    nom = (d.libre.nom ?? '').trim();
    prenom = (d.libre.prenom ?? '').trim() || null;
    if (!nom) erreurs.push('Nom final obligatoire.');
  } else if (vIdentite) {
    const o = option('identite', vIdentite) as OptionFusion;
    const porteurs = fiches.filter((p) => o.sources.includes(p.id) && normalizeText(p.prenom) === vIdentite.split('|')[1]);
    const v = meilleure(porteurs.length ? porteurs : fiches.filter((p) => o.sources.includes(p.id)), (p) => nomComplet(p.nom, p.prenom));
    nom = v.nom;
    prenom = v.prenom && v.prenom.trim() ? v.prenom : null;
  }
  // Adresse (numéro et rue de la même fiche)
  const fa = vAdresse ? (source('adresse', vAdresse) as Person) : conserve;
  const candidatsAdresse = fiches.filter((p) => normalizeText(p.adresse) === normalizeText(fa.adresse));
  const adresseRetenue = [...candidatsAdresse].sort((a, b) => Number(!!b.rueId) - Number(!!a.rueId) || Number(b.numeroRue !== null) - Number(a.numeroRue !== null) || (a.id < b.id ? -1 : 1))[0];

  // Emplacement
  let panneau = vPanneau ? normaliserPanneau(option('panneau', vPanneau)?.libelle ?? null) : null;
  let colonne = vColonne ? Number(vColonne) : null;
  let logement = vLogement ? (option('logement', vLogement)?.libelle ?? null) : null;
  if (vPanneau === LIBRE) {
    const r = parsePanneau(d.libre.panneau ?? '');
    if (!r.ok) erreurs.push('Panneau final invalide.');
    panneau = r.value;
  }
  if (vColonne === LIBRE) {
    const brut = (d.libre.colonne ?? '').trim();
    colonne = brut === '' ? null : parseColonne(brut);
    if (brut !== '' && colonne === null) erreurs.push('Colonne finale invalide (1 à 16).');
  }
  if (vLogement === LIBRE) logement = parseLogement(d.libre.logement ?? '');

  // Réexpédition : jamais inventée, jamais réactivée d'office.
  let reexpedition = false;
  let debut: CivilDate | null = null;
  let fin: CivilDate | null = null;
  if (vReexp === LIBRE) {
    const r = validateReexpeditionPeriode(d.libre.debut ?? '', d.libre.fin ?? '');
    if (!r.ok) erreurs.push(`Réexpédition : ${r.errors.debut ?? r.errors.fin ?? 'période invalide'}`);
    reexpedition = true;
    debut = r.debut;
    fin = r.fin;
  } else if (vReexp !== null) {
    const p = source('reexpedition', vReexp) as Person;
    reexpedition = true;
    debut = p.reexpeditionDebut ?? null;
    fin = p.reexpeditionFin ?? null;
  }

  // Boîte
  const boiteId = vBoite?.startsWith('boite:') ? vBoite.slice('boite:'.length) : null;

  // Remarque : jamais tronquée.
  const remarqueTexte = d.remarque !== undefined ? d.remarque : (remarqueProposee ?? '');
  const remarque = remarqueTexte.trim() === '' ? null : remarqueTexte.trim();
  if (remarque && remarque.length > MAX_REMARQUE) {
    erreurs.push(`Remarque finale trop longue (${remarque.length} caractères, ${MAX_REMARQUE} au plus) : raccourcissez-la avant de fusionner. Rien n’est tronqué automatiquement.`);
  }

  const rfx = fiches.some((p) => p.rfx === true);
  const finale: Person = {
    id: conserve.id,
    tourneeId: conserve.tourneeId,
    nom,
    prenom,
    adresse: adresseRetenue.adresse,
    numeroRue: adresseRetenue.numeroRue,
    rueId: adresseRetenue.rueId,
    panneau,
    colonne,
    logement,
    ...(rfx ? { rfx: true } : {}),
    reexpedition,
    reexpeditionDebut: debut,
    reexpeditionFin: fin,
    remarque,
    boiteId,
  };

  const recuperes: Apercu['recuperes'] = [];
  const diff = (a: unknown, b: unknown) => (a ?? null) !== (b ?? null);
  if (diff(nomComplet(finale.nom, finale.prenom), nomComplet(conserve.nom, conserve.prenom))) recuperes.push('identite');
  if (diff(finale.adresse, conserve.adresse)) recuperes.push('adresse');
  if (diff(finale.panneau, conserve.panneau)) recuperes.push('panneau');
  if (diff(finale.colonne, conserve.colonne)) recuperes.push('colonne');
  if (diff(finale.logement, conserve.logement)) recuperes.push('logement');
  if (rfx && conserve.rfx !== true) recuperes.push('rfx');
  if (diff(finale.reexpedition, conserve.reexpedition) || diff(finale.reexpeditionDebut, conserve.reexpeditionDebut) || diff(finale.reexpeditionFin, conserve.reexpeditionFin)) {
    recuperes.push('reexpedition');
  }
  if (diff(finale.remarque, (conserve.remarque ?? '').trim() || null)) recuperes.push('remarque');
  if (diff(finale.boiteId, conserve.boiteId)) recuperes.push('boite');

  const ok = aTrancher.length === 0 && erreurs.length === 0;
  return {
    ...vide,
    conserve: conserve.id,
    retires: fiches.filter((p) => p.id !== conserve.id).map((p) => p.id),
    finale: ok ? finale : null,
    recuperes,
    automatique:
      ok &&
      groupe.type === 'exact' &&
      d.exclues.length === 0 &&
      champs.every((c) => c.options.length <= 1),
  };
}
