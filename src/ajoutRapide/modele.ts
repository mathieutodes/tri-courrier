import { MAX_COLONNE, MIN_COLONNE, type PersonInput } from '../types/person';
import { cleDoublon } from '../utils/doublons';
import { extraireStatuts, MAX_PANNEAU, parsePanneau } from '../utils/emplacement';
import { cleanStored, normalizeText } from '../utils/normalizeText';

/**
 * AJOUT RAPIDE — modèle PUR du brouillon (aucun accès aux données, aucun
 * effet de bord) : organisation du tri, saisie, navigation, conversion en
 * destinataires. Le brouillon ne contient QUE du texte (jamais d'image).
 *
 * Les destinataires d'un emplacement renvoient au panneau par son
 * IDENTIFIANT de brouillon : renommer un panneau se répercute donc sur tous
 * ses noms. Un panneau ou une colonne contenant des noms n'est jamais retiré
 * (refus explicite, jamais de suppression silencieuse).
 */

export type ModeTri = 'panneau' | 'colonne';
export type Etape = 1 | 2 | 3 | 4;

export const COLONNES_PAR_DEFAUT = 4;
export const MAX_PANNEAUX = 30;
export const MAX_NOM = 200;
export const MAX_LOGEMENT = 50;
export const MAX_REMARQUE = 2000;

export interface PanneauBrouillon {
  id: string;
  /** Désignation libre (1, G1, D2, Gauche…) : règles du panneau en texte libre. */
  nom: string;
  colonnes: number;
}

export interface EntreeBrouillon {
  id: string;
  nom: string;
  prenom: string;
  /** `null` en mode « par colonne ». */
  panneauId: string | null;
  colonne: number;
  logement: string;
  rfx: boolean;
  reexpedition: boolean;
  remarque: string;
  source: 'manuel' | 'photo';
  /**
   * PLAN DES BOÎTES (facultatif) : boîte physique dans la colonne, 1 = en
   * haut. Plusieurs noms à la même position : une seule boîte. Absent ou
   * `null` : position inconnue (« à positionner » dans le plan).
   */
  position?: number | null;
}

/** Plan des boîtes créé pendant l'ajout rapide (facultatif). */
export interface PlanBrouillon {
  actif: boolean;
  /** Boîtes par colonne par défaut. */
  defaut: number;
  /** Boîtes d'une colonne précise : clé `panneauId|colonne` (voir `cleColonneBrouillon`). */
  hauteurs: Record<string, number>;
  /** Un plan existait déjà pour l'adresse : il est complété, jamais recréé. */
  existant?: boolean;
  /**
   * Capacité PHYSIQUE des colonnes du plan existant (même clé que `hauteurs`) :
   * jamais modifiée par l'ajout rapide (seul CONFIGURER LE PLAN la change).
   */
  fixes?: Record<string, number>;
}

export interface AdresseBrouillon {
  /** Adresse complète enregistrée sur chaque destinataire. */
  adresse: string;
  numeroRue: number | null;
  rueId: string | null;
  /** Nom de la rue (nouvelle rue : créée à la validation, sans doublon). */
  rueNom: string | null;
  /** Adresse absente de la tournée au moment du choix. */
  nouvelle: boolean;
}

export interface SaisieEnCours {
  nom: string;
  prenom: string;
  logement: string;
  rfx: boolean;
  reexpedition: boolean;
  remarque: string;
  optionsOuvertes: boolean;
}

export interface Brouillon {
  version: 1;
  tourneeId: string;
  etape: Etape;
  adresse: AdresseBrouillon | null;
  mode: ModeTri;
  panneaux: PanneauBrouillon[];
  /** Nombre de colonnes en mode « par colonne ». */
  colonnes: number;
  entrees: EntreeBrouillon[];
  actif: {
    panneauId: string | null;
    colonne: number;
    /** Plan : prochaine boîte à remplir (absent : la suivante de la dernière remplie). */
    position?: number;
  };
  saisie: SaisieEnCours;
  /** Absent : brouillon antérieur, ou plan non demandé. */
  plan?: PlanBrouillon;
  majLe: string;
}

export const SAISIE_VIDE: SaisieEnCours = {
  nom: '',
  prenom: '',
  logement: '',
  rfx: false,
  reexpedition: false,
  remarque: '',
  optionsOuvertes: false,
};

let compteur = 0;
/** Identifiant local au brouillon (jamais enregistré dans la base). */
export function idLocal(): string {
  compteur += 1;
  const alea = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${alea}-${compteur}`;
}

export function brouillonVide(tourneeId: string): Brouillon {
  const p: PanneauBrouillon = { id: idLocal(), nom: '1', colonnes: COLONNES_PAR_DEFAUT };
  return {
    version: 1,
    tourneeId,
    etape: 1,
    adresse: null,
    mode: 'panneau',
    panneaux: [p],
    colonnes: COLONNES_PAR_DEFAUT,
    entrees: [],
    actif: { panneauId: p.id, colonne: 1 },
    saisie: { ...SAISIE_VIDE },
    majLe: new Date().toISOString(),
  };
}

/** Le brouillon contient-il une information qui mérite d'être reprise ? */
export function brouillonSignificatif(b: Brouillon): boolean {
  return b.adresse !== null || b.entrees.length > 0 || b.saisie.nom.trim() !== '' || b.saisie.prenom.trim() !== '';
}

export type Resultat = { brouillon: Brouillon; erreur?: undefined } | { brouillon?: undefined; erreur: string };

const ok = (brouillon: Brouillon): Resultat => ({ brouillon });
const refus = (erreur: string): Resultat => ({ erreur });

function borne(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(n)));
}

// ---------------------------------------------------------------------------
// Organisation du tri
// ---------------------------------------------------------------------------

/** Panneaux réellement utilisés selon le mode (aucun en mode « par colonne »). */
export function panneauxActifs(b: Brouillon): PanneauBrouillon[] {
  return b.mode === 'panneau' ? b.panneaux : [];
}

/** Nombre de colonnes de l'emplacement (panneau donné ou mode colonne). */
export function colonnesDe(b: Brouillon, panneauId: string | null): number {
  if (b.mode === 'colonne' || panneauId === null) return b.colonnes;
  return b.panneaux.find((p) => p.id === panneauId)?.colonnes ?? 0;
}

export function entreesDe(b: Brouillon, panneauId: string | null, colonne: number): EntreeBrouillon[] {
  const pid = b.mode === 'colonne' ? null : panneauId;
  return b.entrees.filter((e) => e.panneauId === pid && e.colonne === colonne);
}

function nomLibrePourPanneau(b: Brouillon): string {
  const pris = new Set(b.panneaux.map((p) => normalizeText(p.nom)));
  for (let i = b.panneaux.length + 1; ; i++) if (!pris.has(String(i))) return String(i);
}

export function changerMode(b: Brouillon, mode: ModeTri): Resultat {
  if (mode === b.mode) return ok(b);
  if (b.entrees.length > 0) {
    return refus('Des noms sont déjà saisis : l’organisation du tri ne peut plus changer de mode. Ajustez plutôt les panneaux ou les colonnes.');
  }
  const premier = b.panneaux[0]?.id ?? null;
  return ok({ ...b, mode, actif: { panneauId: mode === 'panneau' ? premier : null, colonne: 1 } });
}

export function ajouterPanneau(b: Brouillon, nom?: string): Resultat {
  if (b.panneaux.length >= MAX_PANNEAUX) return refus(`${MAX_PANNEAUX} panneaux au maximum.`);
  const p: PanneauBrouillon = { id: idLocal(), nom: nom ?? nomLibrePourPanneau(b), colonnes: COLONNES_PAR_DEFAUT };
  return ok({ ...b, panneaux: [...b.panneaux, p] });
}

/** Retire le DERNIER panneau, uniquement s'il ne contient aucun nom. */
export function retirerDernierPanneau(b: Brouillon): Resultat {
  if (b.panneaux.length <= 1) return refus('Au moins un panneau est nécessaire.');
  const dernier = b.panneaux[b.panneaux.length - 1];
  const n = b.entrees.filter((e) => e.panneauId === dernier.id).length;
  if (n > 0) return refus(`Le panneau « ${dernier.nom || 'sans nom'} » contient ${n} nom${n > 1 ? 's' : ''} : déplacez-les ou retirez-les d’abord.`);
  const panneaux = b.panneaux.slice(0, -1);
  const actif = b.actif.panneauId === dernier.id ? { panneauId: panneaux[panneaux.length - 1].id, colonne: 1 } : b.actif;
  return ok({ ...b, panneaux, actif });
}

export function definirNombrePanneaux(b: Brouillon, n: number): Resultat {
  const cible = borne(n, 1, MAX_PANNEAUX);
  let courant: Resultat = ok(b);
  while (courant.brouillon && courant.brouillon.panneaux.length < cible) courant = ajouterPanneau(courant.brouillon);
  while (courant.brouillon && courant.brouillon.panneaux.length > cible) courant = retirerDernierPanneau(courant.brouillon);
  return courant;
}

export function renommerPanneau(b: Brouillon, panneauId: string, nom: string): Brouillon {
  return { ...b, panneaux: b.panneaux.map((p) => (p.id === panneauId ? { ...p, nom: nom.slice(0, MAX_PANNEAU) } : p)) };
}

/**
 * Nombre de colonnes d'un panneau (ou du mode colonne). Une réduction qui
 * retirerait une colonne contenant des noms est REFUSÉE.
 */
export function definirColonnes(b: Brouillon, panneauId: string | null, n: number): Resultat {
  const cible = borne(n, MIN_COLONNE, MAX_COLONNE);
  const pid = b.mode === 'colonne' ? null : panneauId;
  const horsLimite = b.entrees.filter((e) => e.panneauId === pid && e.colonne > cible);
  if (horsLimite.length > 0) {
    const col = Math.max(...horsLimite.map((e) => e.colonne));
    return refus(`La colonne ${col} contient des noms : déplacez-les ou retirez-les avant de réduire le nombre de colonnes.`);
  }
  const actif = b.actif.panneauId === pid && b.actif.colonne > cible ? { ...b.actif, colonne: cible } : b.actif;
  if (pid === null) return ok({ ...b, colonnes: cible, actif });
  return ok({ ...b, panneaux: b.panneaux.map((p) => (p.id === pid ? { ...p, colonnes: cible } : p)), actif });
}

/** « Appliquer le même nombre à tous » : nombre de colonnes du PREMIER panneau. */
export function appliquerMemeNombre(b: Brouillon): Resultat {
  const n = b.panneaux[0]?.colonnes ?? COLONNES_PAR_DEFAUT;
  let courant: Resultat = ok(b);
  for (const p of b.panneaux) {
    if (!courant.brouillon) break;
    courant = definirColonnes(courant.brouillon, p.id, n);
  }
  return courant;
}

/** Erreur de désignation d'un panneau (`null` : valide). */
export function erreurNomPanneau(b: Brouillon, panneauId: string): string | null {
  const p = b.panneaux.find((x) => x.id === panneauId);
  if (!p) return null;
  const nom = cleanStored(p.nom);
  if (nom === '') return 'Désignation obligatoire.';
  if (!parsePanneau(nom).ok) return `${MAX_PANNEAU} caractères au maximum.`;
  const cle = normalizeText(nom);
  if (b.panneaux.some((x) => x.id !== panneauId && normalizeText(cleanStored(x.nom)) === cle)) {
    return 'Deux panneaux portent la même désignation.';
  }
  return null;
}

/** Configuration incohérente : message à afficher (`null` : prête). */
export function erreurOrganisation(b: Brouillon): string | null {
  if (b.mode === 'colonne') {
    return b.colonnes >= MIN_COLONNE && b.colonnes <= MAX_COLONNE ? null : `De ${MIN_COLONNE} à ${MAX_COLONNE} colonnes.`;
  }
  if (b.panneaux.length === 0) return 'Au moins un panneau est nécessaire.';
  for (const p of b.panneaux) {
    const e = erreurNomPanneau(b, p.id);
    if (e) return `Panneau ${b.panneaux.indexOf(p) + 1} : ${e}`;
    if (p.colonnes < MIN_COLONNE || p.colonnes > MAX_COLONNE) return `De ${MIN_COLONNE} à ${MAX_COLONNE} colonnes par panneau.`;
  }
  return null;
}

export function totalColonnes(b: Brouillon): number {
  return b.mode === 'colonne' ? b.colonnes : b.panneaux.reduce((n, p) => n + p.colonnes, 0);
}

/** « 3 panneaux · 12 colonnes au total ». */
export function resumeOrganisation(b: Brouillon): string {
  const c = totalColonnes(b);
  const col = `${c} colonne${c > 1 ? 's' : ''}`;
  if (b.mode === 'colonne') return col;
  const n = b.panneaux.length;
  return `${n} panneau${n > 1 ? 'x' : ''} · ${col} au total`;
}

/** Après l'organisation : emplacement actif valide (premier si besoin). */
export function normaliserActif(b: Brouillon): Brouillon {
  if (b.mode === 'colonne') {
    return { ...b, actif: { panneauId: null, colonne: borne(b.actif.colonne, 1, b.colonnes) } };
  }
  const p = b.panneaux.find((x) => x.id === b.actif.panneauId) ?? b.panneaux[0];
  return { ...b, actif: { panneauId: p.id, colonne: borne(b.actif.colonne, 1, p.colonnes) } };
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export interface Emplacement {
  panneauId: string | null;
  colonne: number;
}

/** Tous les emplacements dans l'ordre physique (panneau puis colonne). */
export function emplacements(b: Brouillon): Emplacement[] {
  if (b.mode === 'colonne') return Array.from({ length: b.colonnes }, (_, i) => ({ panneauId: null, colonne: i + 1 }));
  return b.panneaux.flatMap((p) => Array.from({ length: p.colonnes }, (_, i) => ({ panneauId: p.id, colonne: i + 1 })));
}

function indexActif(b: Brouillon): number {
  return emplacements(b).findIndex((e) => e.panneauId === (b.mode === 'colonne' ? null : b.actif.panneauId) && e.colonne === b.actif.colonne);
}

export function emplacementSuivant(b: Brouillon): Emplacement | null {
  const tous = emplacements(b);
  return tous[indexActif(b) + 1] ?? null;
}

export function emplacementPrecedent(b: Brouillon): Emplacement | null {
  const i = indexActif(b);
  return i > 0 ? emplacements(b)[i - 1] : null;
}

export function panneauSuivant(b: Brouillon): PanneauBrouillon | null {
  if (b.mode === 'colonne') return null;
  const i = b.panneaux.findIndex((p) => p.id === b.actif.panneauId);
  return b.panneaux[i + 1] ?? null;
}

export function allerA(b: Brouillon, e: Emplacement): Brouillon {
  const max = colonnesDe(b, e.panneauId);
  // Changement de colonne : la prochaine boîte est recalculée pour cette colonne.
  return { ...b, actif: { panneauId: b.mode === 'colonne' ? null : e.panneauId, colonne: borne(e.colonne, 1, Math.max(1, max)) } };
}

/** « PANNEAU G1 · COLONNE 2 » / « COLONNE 2 ». */
export function libelleEmplacement(b: Brouillon, e: Emplacement): string {
  const col = `COLONNE ${e.colonne}`;
  if (b.mode === 'colonne' || e.panneauId === null) return col;
  const p = b.panneaux.find((x) => x.id === e.panneauId);
  return `PANNEAU ${cleanStored(p?.nom ?? '') || '?'} · ${col}`;
}

// ---------------------------------------------------------------------------
// Saisie des noms
// ---------------------------------------------------------------------------

export interface DonneesNom {
  nom: string;
  prenom: string;
  logement?: string;
  rfx?: boolean;
  reexpedition?: boolean;
  remarque?: string;
}

/** Contrôle d'un nom (mêmes limites que le serveur). `null` : valide. */
export function erreurNom(d: DonneesNom): string | null {
  const nom = cleanStored(d.nom);
  if (nom === '') return 'Le NOM est obligatoire.';
  if (nom.length > MAX_NOM) return `Le NOM ne peut pas dépasser ${MAX_NOM} caractères.`;
  if (cleanStored(d.prenom).length > MAX_NOM) return `Le prénom ne peut pas dépasser ${MAX_NOM} caractères.`;
  if (cleanStored(d.logement ?? '').length > MAX_LOGEMENT) return `Le logement ne peut pas dépasser ${MAX_LOGEMENT} caractères.`;
  if ((d.remarque ?? '').trim().length > MAX_REMARQUE) return `La remarque ne peut pas dépasser ${MAX_REMARQUE} caractères.`;
  return null;
}

function nouvelleEntree(d: DonneesNom, e: Emplacement, source: EntreeBrouillon['source']): EntreeBrouillon {
  return {
    id: idLocal(),
    nom: cleanStored(d.nom),
    prenom: cleanStored(d.prenom),
    panneauId: e.panneauId,
    colonne: e.colonne,
    logement: cleanStored(d.logement ?? ''),
    rfx: d.rfx === true,
    reexpedition: d.reexpedition === true,
    remarque: (d.remarque ?? '').trim(),
    source,
  };
}

/**
 * Saisie manuelle : ajoute le nom à l'emplacement ACTIF, à la suite des
 * noms déjà saisis (ordre physique), puis vide la saisie (options comprises).
 */
export function ajouterNomSaisi(b: Brouillon): Resultat {
  const erreur = erreurNom(b.saisie);
  if (erreur) return refus(erreur);
  const lieu = { panneauId: b.mode === 'colonne' ? null : b.actif.panneauId, colonne: b.actif.colonne };
  const e = nouvelleEntree(b.saisie, lieu, 'manuel');
  if (!planActif(b)) return ok({ ...b, entrees: [...b.entrees, e], saisie: { ...SAISIE_VIDE, optionsOuvertes: b.saisie.optionsOuvertes } });
  // Plan : le nom prend la boîte courante, puis on passe à la boîte du dessous.
  const position = positionCourante(b);
  const n = hauteurColonne(b, lieu.panneauId, lieu.colonne);
  return ok({
    ...b,
    entrees: [...b.entrees, { ...e, position: position <= n ? position : null }],
    actif: { ...b.actif, position: Math.min(n + 1, position + 1) },
    saisie: { ...SAISIE_VIDE, optionsOuvertes: b.saisie.optionsOuvertes },
  });
}

// ---------------------------------------------------------------------------
// Plan des boîtes (facultatif)
// ---------------------------------------------------------------------------

export const MAX_BOITES_COLONNE = 40;
export const cleColonneBrouillon = (panneauId: string | null, colonne: number) => `${panneauId ?? ''}|${colonne}`;
export const planActif = (b: Brouillon) => b.plan?.actif === true;

export function hauteurColonne(b: Brouillon, panneauId: string | null, colonne: number): number {
  if (!b.plan) return 0;
  const k = cleColonneBrouillon(b.mode === 'colonne' ? null : panneauId, colonne);
  return b.plan.fixes?.[k] ?? b.plan.hauteurs[k] ?? b.plan.defaut;
}

/** Colonne d'un plan existant : sa capacité physique n'est pas modifiable ici. */
export function capaciteFixe(b: Brouillon, panneauId: string | null, colonne: number): boolean {
  return b.plan?.fixes?.[cleColonneBrouillon(b.mode === 'colonne' ? null : panneauId, colonne)] !== undefined;
}

export function activerPlan(b: Brouillon, actif: boolean): Brouillon {
  return { ...b, plan: { defaut: 5, hauteurs: {}, ...b.plan, actif } };
}

/** Même nombre de boîtes pour toutes les colonnes. */
export function definirHauteurParDefaut(b: Brouillon, n: number): Brouillon {
  return { ...b, plan: { actif: true, ...b.plan, defaut: borne(n, 1, MAX_BOITES_COLONNE), hauteurs: {} } };
}

export function definirHauteur(b: Brouillon, panneauId: string | null, colonne: number, n: number): Brouillon {
  const plan = b.plan ?? { actif: true, defaut: 5, hauteurs: {} };
  if (capaciteFixe(b, panneauId, colonne)) return b;
  return { ...b, plan: { ...plan, hauteurs: { ...plan.hauteurs, [cleColonneBrouillon(panneauId, colonne)]: borne(n, 1, MAX_BOITES_COLONNE) } } };
}

/** Positions déjà attribuées dans la colonne active. */
function positionsDeLaColonne(b: Brouillon): number[] {
  return entreesDe(b, b.mode === 'colonne' ? null : b.actif.panneauId, b.actif.colonne)
    .map((e) => e.position)
    .filter((p): p is number => typeof p === 'number');
}

/** Boîte à remplir par le prochain nom (1 = en haut). */
export function positionCourante(b: Brouillon): number {
  if (typeof b.actif.position === 'number') return b.actif.position;
  const deja = positionsDeLaColonne(b);
  return deja.length > 0 ? Math.max(...deja) + 1 : 1;
}

/** Boîte suivante (boîte vide : on la passe) ou précédente (correction). */
export function changerBoiteCourante(b: Brouillon, sens: -1 | 1): Brouillon {
  const n = hauteurColonne(b, b.actif.panneauId, b.actif.colonne);
  return { ...b, actif: { ...b.actif, position: borne(positionCourante(b) + sens, 1, n + 1) } };
}

/** Le prochain nom ira dans la même boîte que le nom précédent de la colonne. */
export function memeBoiteQuePrecedent(b: Brouillon): Brouillon {
  const lieu = b.mode === 'colonne' ? null : b.actif.panneauId;
  const derniere = [...entreesDe(b, lieu, b.actif.colonne)].reverse().find((e) => typeof e.position === 'number');
  return derniere ? { ...b, actif: { ...b.actif, position: derniere.position as number } } : b;
}

/** Corrige la position d'un nom (`null` : à positionner plus tard). */
export function definirPositionEntree(b: Brouillon, id: string, position: number | null): Brouillon {
  return { ...b, entrees: b.entrees.map((e) => (e.id === id ? { ...e, position } : e)) };
}

/** Noms validés après la reconnaissance photographique (ordre conservé). */
export function ajouterNomsDetectes(b: Brouillon, noms: (DonneesNom & Emplacement & { position?: number | null })[]): Resultat {
  for (const n of noms) {
    const erreur = erreurNom(n);
    if (erreur) return refus(`${n.nom || '(sans nom)'} : ${erreur}`);
    if (n.colonne < 1 || n.colonne > colonnesDe(b, n.panneauId)) return refus(`${n.nom} : colonne ${n.colonne} inexistante.`);
  }
  const ajout = noms.map((n) => ({
    ...nouvelleEntree(n, { panneauId: b.mode === 'colonne' ? null : n.panneauId, colonne: n.colonne }, 'photo'),
    // Position CONFIRMÉE sur la vérification de la photo (jamais une proposition incertaine).
    ...(planActif(b) && typeof n.position === 'number' ? { position: n.position } : {}),
  }));
  return ok({ ...b, entrees: [...b.entrees, ...ajout] });
}

export function modifierEntree(b: Brouillon, id: string, d: DonneesNom): Resultat {
  const erreur = erreurNom(d);
  if (erreur) return refus(erreur);
  return ok({
    ...b,
    entrees: b.entrees.map((e) =>
      e.id === id
        ? {
            ...e,
            nom: cleanStored(d.nom),
            prenom: cleanStored(d.prenom),
            logement: cleanStored(d.logement ?? e.logement),
            rfx: d.rfx ?? e.rfx,
            reexpedition: d.reexpedition ?? e.reexpedition,
            remarque: (d.remarque ?? e.remarque).trim(),
          }
        : e,
    ),
  });
}

export function retirerEntree(b: Brouillon, id: string): Brouillon {
  return { ...b, entrees: b.entrees.filter((e) => e.id !== id) };
}

/** Change l'emplacement d'un nom (placé à la fin de sa nouvelle colonne). */
export function deplacerEntree(b: Brouillon, id: string, vers: Emplacement): Resultat {
  const pid = b.mode === 'colonne' ? null : vers.panneauId;
  if (vers.colonne < 1 || vers.colonne > colonnesDe(b, pid)) return refus('Cette colonne n’existe pas.');
  const e = b.entrees.find((x) => x.id === id);
  if (!e || (e.panneauId === pid && e.colonne === vers.colonne)) return ok(b);
  // Nouvelle colonne : sa position dans l'ancienne n'a plus de sens.
  return ok({ ...b, entrees: [...b.entrees.filter((x) => x.id !== id), { ...e, panneauId: pid, colonne: vers.colonne, ...(e.position !== undefined ? { position: null } : {}) }] });
}

/** Monte / descend un nom dans sa colonne (ordre physique). */
export function decalerEntree(b: Brouillon, id: string, sens: -1 | 1): Brouillon {
  const e = b.entrees.find((x) => x.id === id);
  if (!e) return b;
  const memeLieu = b.entrees.filter((x) => x.panneauId === e.panneauId && x.colonne === e.colonne);
  const i = memeLieu.findIndex((x) => x.id === id);
  const autre = memeLieu[i + sens];
  if (!autre) return b;
  const entrees = [...b.entrees];
  const a = entrees.findIndex((x) => x.id === id);
  const c = entrees.findIndex((x) => x.id === autre.id);
  [entrees[a], entrees[c]] = [entrees[c], entrees[a]];
  return { ...b, entrees };
}

// ---------------------------------------------------------------------------
// Doublons du brouillon et conversion en destinataires
// ---------------------------------------------------------------------------

/** Clé de doublon STRICTE (mêmes règles que l'import : nom + prénom + adresse). */
export function cleEntree(b: Brouillon, e: Pick<EntreeBrouillon, 'nom' | 'prenom'>): string {
  return cleDoublon(e.nom, e.prenom === '' ? null : e.prenom, b.adresse?.adresse ?? '');
}

/** Groupes de noms saisis plusieurs fois (strictement identiques). */
export function doublonsDuBrouillon(b: Brouillon): EntreeBrouillon[][] {
  const m = new Map<string, EntreeBrouillon[]>();
  for (const e of b.entrees) {
    const k = cleEntree(b, e);
    m.set(k, [...(m.get(k) ?? []), e]);
  }
  return [...m.values()].filter((g) => g.length > 1);
}

/** Entrées dans l'ordre physique : panneau, colonne, puis ordre de saisie. */
export function entreesOrdonnees(b: Brouillon): EntreeBrouillon[] {
  return emplacements(b).flatMap((e) => entreesDe(b, e.panneauId, e.colonne));
}

/**
 * Destinataires à enregistrer. Règles existantes appliquées : panneau en
 * texte libre conservé tel quel, logement « RFX » -> statut RFX, panneau
 * « FSD » -> réexpédition sans date (`extraireStatuts`).
 */
export function versDestinataires(b: Brouillon): PersonInput[] {
  if (!b.adresse) return [];
  const adresse = b.adresse;
  const nomsPanneaux = new Map(b.panneaux.map((p) => [p.id, parsePanneau(p.nom).value]));
  return entreesOrdonnees(b).map((e) => {
    const st = extraireStatuts({
      panneau: e.panneauId === null ? null : (nomsPanneaux.get(e.panneauId) ?? null),
      logement: e.logement === '' ? null : e.logement,
      rfx: e.rfx,
      reexpedition: e.reexpedition,
    });
    return {
      nom: e.nom,
      prenom: e.prenom === '' ? null : e.prenom,
      adresse: adresse.adresse,
      numeroRue: adresse.numeroRue,
      rueId: adresse.rueId,
      colonne: e.colonne,
      panneau: st.panneau,
      logement: st.logement,
      ...(st.rfx ? { rfx: true } : {}),
      reexpedition: st.reexpedition,
      reexpeditionDebut: null,
      reexpeditionFin: null,
      remarque: e.remarque === '' ? null : e.remarque,
    };
  });
}
