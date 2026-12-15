import { lireToutesLesDonnees, type DonneesCompletes } from '../db/database';
import { lireToutesLesBoites, lireToutesLesColonnesPlan } from '../db/boiteStore';
import { MAX_DESIGNATION, MAX_EMPLACEMENTS_COLONNE } from '../plan/identifiant';
import type { PlanColonne } from '../plan/modele';
import { canonicalJSON, empreinte } from '../db/integrity';
import type { Boite, EtatBoite } from '../types/boite';
import { empreinteDonnees, trierDonnees as trier } from '../db/empreintes';
import { LONGUEUR_MAX_NOM_TOURNEE } from '../types/tournee';
import { MAX_COLONNE, MIN_COLONNE } from '../types/person';
import { estPanneauValide, normaliserPanneau } from '../utils/emplacement';
import { cleanStored, normalizeText } from '../utils/normalizeText';
import { cleDoublon } from '../utils/doublons';
import { isValidCivilDate } from '../utils/reexpedition';
import { horodatage } from './importExport';

/**
 * Sauvegarde COMPLÈTE (toutes les tournées, rues et destinataires, avec
 * leurs identifiants et leurs relations) dans un fichier JSON unique,
 * versionné, avec une empreinte de contrôle.
 *
 * Format v1 :
 * {
 *   format: 'tri-courrier-sauvegarde-complete', version: 1,
 *   sauvegardeLe: ISO 8601, application: 'Tri Courrier',
 *   tournees: [{ id, nom, creeLe }],
 *   rues: [{ id, nom, tourneeId }],
 *   destinataires: [{ id, tourneeId, nom, prenom, adresse, numeroRue, rueId,
 *     colonne, panneau, logement, reexpedition, reexpeditionDebut,
 *     reexpeditionFin, remarque }],
 *   empreinte: FNV-1a du contenu canonique (tournees + rues + destinataires,
 *     triés par identifiant)
 * }
 * Ajouts rétrocompatibles (contrôle par adresse), absents des anciens fichiers :
 *   destinataires[].boiteId (facultatif), destinataires[].rfx (facultatif,
 *   présent uniquement lorsqu'il est activé), boites: [{ id, tourneeId, adresse,
 *   numeroRue, rueId, panneau, colonne, logement, etat, verifieLe, signature,
 *   controleCompletLe, nbAjoutes, nbModifies, nbRetires }],
 *   empreinteBoites: FNV-1a des boîtes triées par identifiant.
 * Ajout rétrocompatible (plan des boîtes), présent seulement s'il existe un plan :
 *   planColonnes: [{ id, tourneeId, adresse, panneau, colonne, designation,
 *   emplacements: (clé de boîte | null)[] }], empreintePlans: FNV-1a des
 *   colonnes triées par identifiant. Ordre PHYSIQUE uniquement : les exports
 *   alphabétiques (PDF, Excel) ne l'utilisent pas.
 */
export const FORMAT_SAUVEGARDE_COMPLETE = 'tri-courrier-sauvegarde-complete';
export const VERSION_SAUVEGARDE_COMPLETE = 1;

export { empreinteDonnees };

export interface ResumeTournee {
  id: string;
  nom: string;
  destinataires: number;
  rues: number;
}

export interface ResumeSauvegarde {
  tournees: ResumeTournee[];
  totalDestinataires: number;
  totalRues: number;
}

export function resumer(d: DonneesCompletes): ResumeSauvegarde {
  return {
    tournees: d.tournees
      .map((t) => ({
        id: t.id,
        nom: t.nom,
        destinataires: d.destinataires.filter((p) => p.tourneeId === t.id).length,
        rues: d.rues.filter((r) => r.tourneeId === t.id).length,
      }))
      .sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true, sensitivity: 'base' })),
    totalDestinataires: d.destinataires.length,
    totalRues: d.rues.length,
  };
}

const trierBoites = (b: Boite[] | undefined): Boite[] => [...(b ?? [])].sort((x, y) => x.id.localeCompare(y.id));
const trierPlans = (l: PlanColonne[] | undefined): PlanColonne[] => [...(l ?? [])].sort((x, y) => x.id.localeCompare(y.id));

export function empreintePlans(lignes: PlanColonne[]): string {
  return empreinte(trierPlans(lignes));
}

export function empreinteBoites(boites: Boite[]): string {
  return empreinte(trierBoites(boites));
}

export function serialiserSauvegarde(d: DonneesCompletes, date = new Date()): string {
  const t = trier(d);
  const boites = trierBoites(d.boites);
  const plans = trierPlans(d.planColonnes);
  return JSON.stringify(
    {
      format: FORMAT_SAUVEGARDE_COMPLETE,
      version: VERSION_SAUVEGARDE_COMPLETE,
      sauvegardeLe: date.toISOString(),
      application: 'Tri Courrier',
      tournees: t.tournees,
      rues: t.rues,
      destinataires: t.destinataires,
      boites,
      empreinte: empreinteDonnees(t),
      empreinteBoites: empreinteBoites(boites),
      ...(plans.length > 0 ? { planColonnes: plans, empreintePlans: empreintePlans(plans) } : {}),
    },
    null,
    2,
  );
}

export interface AnalyseSauvegarde {
  /** Restaurable : aucune erreur bloquante. */
  ok: boolean;
  erreurs: string[];
  avertissements: string[];
  sauvegardeLe: string | null;
  donnees: DonneesCompletes | null;
  resume: ResumeSauvegarde | null;
}

const MAX_ERREURS_AFFICHEES = 50;

/**
 * Vérification INTÉGRALE d'un fichier de sauvegarde complète, sans rien
 * écrire : format et version, empreinte, types de chaque champ,
 * identifiants uniques, noms de tournées uniques, relations (rue -> tournée,
 * destinataire -> tournée, destinataire -> rue de la MÊME tournée),
 * périodes de réexpédition. Renvoie des données normalisées prêtes à
 * restaurer, ou la liste des problèmes.
 */
export function analyserSauvegarde(texte: string): AnalyseSauvegarde {
  const erreurs: string[] = [];
  const avertissements: string[] = [];
  const echec = (message: string): AnalyseSauvegarde => ({
    ok: false,
    erreurs: [message],
    avertissements: [],
    sauvegardeLe: null,
    donnees: null,
    resume: null,
  });

  let brut: unknown;
  try {
    brut = JSON.parse(texte);
  } catch {
    return echec('Le fichier est illisible ou incomplet (JSON invalide).');
  }
  if (!brut || typeof brut !== 'object' || Array.isArray(brut)) {
    return echec('Ce fichier n’est pas une sauvegarde complète de Tri Courrier.');
  }
  const o = brut as Record<string, unknown>;
  if (o.format !== FORMAT_SAUVEGARDE_COMPLETE) {
    return echec('Ce fichier n’est pas une sauvegarde complète de Tri Courrier.');
  }
  if (o.version !== VERSION_SAUVEGARDE_COMPLETE) {
    return echec(`Version de sauvegarde non prise en charge (${String(o.version)}).`);
  }
  if (!Array.isArray(o.tournees) || !Array.isArray(o.rues) || !Array.isArray(o.destinataires)) {
    return echec('Sauvegarde incomplète : tournées, rues ou destinataires manquants.');
  }
  const sauvegardeLe =
    typeof o.sauvegardeLe === 'string' && !Number.isNaN(Date.parse(o.sauvegardeLe)) ? o.sauvegardeLe : null;
  if (!sauvegardeLe) erreurs.push('Date de sauvegarde absente ou invalide.');

  const estId = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
  const objet = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const texteOuNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
  const entier = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

  // ---- Tournées ----
  const tournees: DonneesCompletes['tournees'] = [];
  const idsTournees = new Set<string>();
  const nomsTournees = new Map<string, string>();
  o.tournees.forEach((v, i) => {
    const t = objet(v);
    const ref = `Tournée n°${i + 1}`;
    if (!t || !estId(t.id)) return void erreurs.push(`${ref} : identifiant manquant.`);
    if (idsTournees.has(t.id)) return void erreurs.push(`${ref} : identifiant en double.`);
    const nom = typeof t.nom === 'string' ? cleanStored(t.nom) : '';
    if (nom === '' || nom.length > LONGUEUR_MAX_NOM_TOURNEE) return void erreurs.push(`${ref} : nom invalide.`);
    if (nom !== t.nom) return void erreurs.push(`${ref} : nom mal formé (espaces superflus).`);
    const norm = normalizeText(nom);
    if (nomsTournees.has(norm)) erreurs.push(`Tournées « ${nomsTournees.get(norm)} » et « ${nom} » : même nom.`);
    if (typeof t.creeLe !== 'string') return void erreurs.push(`${ref} : date de création invalide.`);
    idsTournees.add(t.id);
    nomsTournees.set(norm, nom);
    tournees.push({ id: t.id, nom, creeLe: t.creeLe });
  });
  if (o.tournees.length === 0) erreurs.push('La sauvegarde ne contient aucune tournée.');

  // ---- Rues ----
  const rues: DonneesCompletes['rues'] = [];
  const rueTournee = new Map<string, string>();
  o.rues.forEach((v, i) => {
    const r = objet(v);
    const ref = `Rue n°${i + 1}`;
    if (!r || !estId(r.id)) return void erreurs.push(`${ref} : identifiant manquant.`);
    if (rueTournee.has(r.id)) return void erreurs.push(`${ref} : identifiant en double.`);
    if (typeof r.nom !== 'string' || r.nom.trim() === '') return void erreurs.push(`${ref} : nom manquant.`);
    if (!estId(r.tourneeId) || !idsTournees.has(r.tourneeId)) {
      return void erreurs.push(`Rue « ${r.nom} » : rattachée à aucune tournée de la sauvegarde.`);
    }
    rueTournee.set(r.id, r.tourneeId);
    rues.push({ id: r.id, nom: r.nom, tourneeId: r.tourneeId });
  });

  // ---- Destinataires ----
  const destinataires: DonneesCompletes['destinataires'] = [];
  const idsDest = new Set<string>();
  const cles = new Map<string, number>();
  o.destinataires.forEach((v, i) => {
    const p = objet(v);
    const ref = `Destinataire n°${i + 1}`;
    if (!p || !estId(p.id)) return void erreurs.push(`${ref} : identifiant manquant.`);
    if (idsDest.has(p.id) || rueTournee.has(p.id)) return void erreurs.push(`${ref} : identifiant en double.`);
    const nomAff = typeof p.nom === 'string' ? `« ${p.nom} »` : ref;
    const err = (m: string) => erreurs.push(`Destinataire ${nomAff} : ${m}`);
    let valide = true;
    const exiger = (cond: boolean, m: string) => {
      if (!cond) {
        err(m);
        valide = false;
      }
    };
    exiger(estId(p.tourneeId) && idsTournees.has(p.tourneeId as string), 'rattaché à aucune tournée de la sauvegarde.');
    exiger(typeof p.nom === 'string' && p.nom.trim() !== '', 'nom manquant.');
    exiger(typeof p.adresse === 'string' && p.adresse.trim() !== '', 'adresse manquante.');
    exiger(texteOuNull(p.prenom), 'prénom invalide.');
    exiger(p.numeroRue === null || (entier(p.numeroRue) && p.numeroRue >= 1), 'numéro de rue invalide.');
    exiger(texteOuNull(p.rueId), 'référence de rue invalide.');
    exiger(
      p.colonne === null || (entier(p.colonne) && p.colonne >= MIN_COLONNE && p.colonne <= MAX_COLONNE),
      'colonne invalide.',
    );
    exiger(estPanneauValide(p.panneau), 'panneau invalide.');
    exiger(texteOuNull(p.logement), 'logement invalide.');
    exiger(p.rfx === undefined || typeof p.rfx === 'boolean', 'statut RFX invalide.');
    exiger(typeof p.reexpedition === 'boolean', 'réexpédition invalide.');
    exiger(p.reexpeditionDebut === null || isValidCivilDate(p.reexpeditionDebut), 'date de début de réexpédition invalide.');
    exiger(p.reexpeditionFin === null || isValidCivilDate(p.reexpeditionFin), 'date de fin de réexpédition invalide.');
    exiger(texteOuNull(p.remarque), 'remarque invalide.');
    exiger(p.boiteId === undefined || texteOuNull(p.boiteId), 'boîte aux lettres invalide.');
    if (!valide) return;
    const debut = p.reexpeditionDebut as string | null;
    const fin = p.reexpeditionFin as string | null;
    if (debut !== null && fin !== null && fin < debut) {
      return void err('période de réexpédition incohérente (fin avant début).');
    }
    const rueId = p.rueId as string | null;
    if (rueId !== null) {
      if (!rueTournee.has(rueId)) {
        avertissements.push(`Destinataire ${nomAff} : rue référencée introuvable (conservée telle quelle).`);
      } else if (rueTournee.get(rueId) !== p.tourneeId) {
        return void err('associé à une rue d’une autre tournée.');
      }
    }
    const cle = `${String(p.tourneeId)}|${cleDoublon(p.nom as string, p.prenom as string | null, p.adresse as string)}`;
    cles.set(cle, (cles.get(cle) ?? 0) + 1);
    if (cles.get(cle) === 2) avertissements.push(`Destinataire ${nomAff} : présent plusieurs fois à la même adresse.`);
    idsDest.add(p.id);
    destinataires.push({
      id: p.id,
      tourneeId: p.tourneeId as string,
      nom: p.nom as string,
      prenom: p.prenom as string | null,
      adresse: p.adresse as string,
      numeroRue: p.numeroRue as number | null,
      rueId,
      colonne: p.colonne as number | null,
      panneau: normaliserPanneau(p.panneau),
      logement: p.logement as string | null,
      // Présent uniquement s'il est activé (anciennes sauvegardes : absent).
      ...(p.rfx === true ? { rfx: true } : {}),
      reexpedition: p.reexpedition as boolean,
      reexpeditionDebut: debut,
      reexpeditionFin: fin,
      remarque: p.remarque as string | null,
      ...(typeof p.boiteId === 'string' && p.boiteId !== '' ? { boiteId: p.boiteId } : {}),
    });
  });

  // Boîtes aux lettres (facultatives : absentes des anciennes sauvegardes).
  const boites: Boite[] = [];
  const boiteTournee = new Map<string, string>();
  if (o.boites !== undefined && !Array.isArray(o.boites)) erreurs.push('Boîtes aux lettres illisibles.');
  const ETATS: EtatBoite[] = ['a-verifier', 'confirme', 'modifie'];
  const dateOuNull = (v: unknown) => v === null || (typeof v === 'string' && !Number.isNaN(Date.parse(v)));
  const entierPositifOuZero = (v: unknown) => entier(v) && v >= 0;
  (Array.isArray(o.boites) ? o.boites : []).forEach((v, i) => {
    const b = objet(v);
    const ref = `Boîte n°${i + 1}`;
    if (!b || !estId(b.id)) return void erreurs.push(`${ref} : identifiant manquant.`);
    if (boiteTournee.has(b.id)) return void erreurs.push(`${ref} : identifiant en double.`);
    const problemes = [
      estId(b.tourneeId) && idsTournees.has(b.tourneeId as string) ? null : 'rattachée à aucune tournée de la sauvegarde',
      typeof b.adresse === 'string' && b.adresse.trim() !== '' ? null : 'adresse manquante',
      b.numeroRue === null || (entier(b.numeroRue) && b.numeroRue >= 1) ? null : 'numéro de rue invalide',
      texteOuNull(b.rueId) ? null : 'référence de rue invalide',
      estPanneauValide(b.panneau) ? null : 'panneau invalide',
      b.colonne === null || (entier(b.colonne) && b.colonne >= MIN_COLONNE && b.colonne <= MAX_COLONNE) ? null : 'colonne invalide',
      texteOuNull(b.logement) ? null : 'logement invalide',
      ETATS.includes(b.etat as EtatBoite) ? null : 'état de vérification invalide',
      dateOuNull(b.verifieLe) ? null : 'date de vérification invalide',
      texteOuNull(b.signature) ? null : 'signature invalide',
      dateOuNull(b.controleCompletLe) ? null : 'date de contrôle complet invalide',
      entierPositifOuZero(b.nbAjoutes) && entierPositifOuZero(b.nbModifies) && entierPositifOuZero(b.nbRetires)
        ? null
        : 'compteurs de contrôle invalides',
    ].filter(Boolean);
    if (problemes.length > 0) return void erreurs.push(`${ref} : ${problemes.join(', ')}.`);
    const rueId = b.rueId as string | null;
    if (rueId !== null && rueTournee.has(rueId) && rueTournee.get(rueId) !== b.tourneeId) {
      return void erreurs.push(`${ref} : associée à une rue d’une autre tournée.`);
    }
    boiteTournee.set(b.id, b.tourneeId as string);
    boites.push({
      id: b.id,
      tourneeId: b.tourneeId as string,
      adresse: b.adresse as string,
      numeroRue: b.numeroRue as number | null,
      rueId,
      panneau: normaliserPanneau(b.panneau),
      colonne: b.colonne as number | null,
      logement: b.logement as string | null,
      etat: b.etat as EtatBoite,
      verifieLe: b.verifieLe as string | null,
      signature: b.signature as string | null,
      controleCompletLe: b.controleCompletLe as string | null,
      nbAjoutes: b.nbAjoutes as number,
      nbModifies: b.nbModifies as number,
      nbRetires: b.nbRetires as number,
    });
  });
  // Plan des boîtes (facultatif : absent des anciennes sauvegardes).
  const plans: PlanColonne[] = [];
  const idsPlans = new Set<string>();
  if (o.planColonnes !== undefined && !Array.isArray(o.planColonnes)) erreurs.push('Plan des boîtes illisible.');
  (Array.isArray(o.planColonnes) ? o.planColonnes : []).forEach((v, i) => {
    const l = objet(v);
    const ref = `Colonne de plan n°${i + 1}`;
    if (!l || !estId(l.id)) return void erreurs.push(`${ref} : identifiant manquant.`);
    if (idsPlans.has(l.id)) return void erreurs.push(`${ref} : identifiant en double.`);
    const emplacementsOk =
      Array.isArray(l.emplacements) &&
      l.emplacements.length <= MAX_EMPLACEMENTS_COLONNE &&
      l.emplacements.every((e) => e === null || (typeof e === 'string' && e.length >= 1 && e.length <= 80));
    const problemes = [
      estId(l.tourneeId) && idsTournees.has(l.tourneeId as string) ? null : 'rattachée à aucune tournée de la sauvegarde',
      typeof l.adresse === 'string' && l.adresse.trim() !== '' ? null : 'adresse manquante',
      estPanneauValide(l.panneau) ? null : 'panneau invalide',
      entier(l.colonne) && l.colonne >= MIN_COLONNE && l.colonne <= MAX_COLONNE ? null : 'colonne invalide',
      l.designation === null || (typeof l.designation === 'string' && l.designation.length <= MAX_DESIGNATION) ? null : 'désignation invalide',
      emplacementsOk ? null : 'emplacements invalides',
    ].filter(Boolean);
    if (problemes.length > 0) return void erreurs.push(`${ref} : ${problemes.join(', ')}.`);
    idsPlans.add(l.id);
    plans.push({
      id: l.id,
      tourneeId: l.tourneeId as string,
      adresse: l.adresse as string,
      panneau: normaliserPanneau(l.panneau),
      colonne: l.colonne as number,
      designation: l.designation as string | null,
      emplacements: l.emplacements as (string | null)[],
    });
  });

  for (const p of destinataires) {
    const t = p.boiteId ? boiteTournee.get(p.boiteId) : undefined;
    if (t !== undefined && t !== p.tourneeId) {
      erreurs.push(`Destinataire « ${p.nom} » : rattaché à une boîte d’une autre tournée.`);
    }
  }

  // ---- Empreinte : fichier modifié ou tronqué ? ----
  if (erreurs.length === 0) {
    const donnees = { tournees, rues, destinataires };
    if (typeof o.empreinte !== 'string' || o.empreinte !== empreinteDonnees(donnees)) {
      erreurs.push('Empreinte de contrôle incorrecte : le fichier a été modifié ou est incomplet.');
    }
    if (o.boites !== undefined && o.empreinteBoites !== empreinteBoites(boites)) {
      erreurs.push('Empreinte des boîtes aux lettres incorrecte : le fichier a été modifié ou est incomplet.');
    }
    if (o.planColonnes !== undefined && o.empreintePlans !== empreintePlans(plans)) {
      erreurs.push('Empreinte du plan des boîtes incorrecte : le fichier a été modifié ou est incomplet.');
    }
  }

  const ok = erreurs.length === 0;
  const donnees = ok
    ? { ...trier({ tournees, rues, destinataires }), boites: trierBoites(boites), ...(plans.length > 0 ? { planColonnes: trierPlans(plans) } : {}) }
    : null;
  return {
    ok,
    erreurs: erreurs.slice(0, MAX_ERREURS_AFFICHEES),
    avertissements,
    sauvegardeLe,
    donnees,
    resume: donnees ? resumer(donnees) : null,
  };
}

export interface SauvegardeGeneree {
  json: string;
  empreinte: string;
  nomFichier: string;
  resume: ResumeSauvegarde;
}

/**
 * Génère la sauvegarde complète et la VÉRIFIE avant de la proposer : le
 * fichier produit est réanalysé (mêmes contrôles qu'une restauration) et
 * doit redonner exactement les données lues. Sinon : erreur, pas de fichier.
 */
export async function genererSauvegardeComplete(date = new Date()): Promise<SauvegardeGeneree> {
  const [base, boites, plans] = await Promise.all([lireToutesLesDonnees(), lireToutesLesBoites(), lireToutesLesColonnesPlan()]);
  // Colonnes vides (retirées du plan) : rien à sauvegarder.
  const actives = trierPlans(plans.filter((l) => l.emplacements.length > 0));
  const donnees: DonneesCompletes = { ...trier(base), boites: trierBoites(boites), ...(actives.length > 0 ? { planColonnes: actives } : {}) };
  const json = serialiserSauvegarde(donnees, date);
  const verif = analyserSauvegarde(json);
  if (!verif.ok || !verif.donnees || canonicalJSON(verif.donnees) !== canonicalJSON(donnees)) {
    throw new Error(
      `La sauvegarde générée n’a pas passé la vérification : ${verif.erreurs.slice(0, 3).join(' ; ') || 'contenu différent'}`,
    );
  }
  return {
    json,
    empreinte: empreinteDonnees(donnees),
    nomFichier: `tri-courrier_sauvegarde-complete_${horodatage(date)}.json`,
    resume: resumer(donnees),
  };
}
