import { deplacerOccupants, type DeplacementOccupants } from '../db/database';
import { DataLayerError, isDataLayerError } from '../db/errors';
import { addPersonSynced, deletePersonSynced, deplacerOccupantsSynced, refreshPersons, updatePersonSynced } from '../db/personStore';
import { enregistrerBoite, lireBoites, nouvelleBoite, remplacerBoites } from '../db/boiteStore';
import { enregistrerRetrait, executerFusion } from '../sync/controleur';
import type { Boite, EtatBoite } from '../types/boite';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { normalizeText } from '../utils/normalizeText';

/**
 * Contrôle des boîtes aux lettres PAR ADRESSE.
 *
 * Une boîte = un enregistrement `Boite` (éventuellement vide) et/ou les
 * destinataires dont `boiteId` la désigne. Un destinataire SANS boîte forme
 * à lui seul une boîte « implicite » : rien n'est jamais regroupé
 * automatiquement ; le facteur rattache explicitement les occupants.
 */

export type EtatAffiche = EtatBoite;

export interface BoiteVue {
  /** Identifiant de la boîte réelle, ou `implicite:<idDestinataire>`. */
  cle: string;
  reelle: Boite | null;
  occupants: Person[];
  adresse: string;
  numeroRue: number | null;
  rueId: string | null;
  panneau: number | null;
  colonne: number | null;
  logement: string | null;
  etat: EtatAffiche;
  verifieLe: string | null;
}

export interface AdresseVue {
  cle: string;
  adresse: string;
  rue: string;
  numero: number | null;
  nbDestinataires: number;
  nbBoites: number;
  nbVerifiees: number;
  dernierControleComplet: string | null;
}

export const collateur = new Intl.Collator('fr', { sensitivity: 'base', ignorePunctuation: false, numeric: true });

export function cleAdresse(adresse: string): string {
  return normalizeText(adresse);
}

/** Tri alphabétique français : nom, puis prénom. */
export function comparerNoms(a: { nom: string; prenom: string | null }, b: { nom: string; prenom: string | null }): number {
  return collateur.compare(a.nom, b.nom) || collateur.compare(a.prenom ?? '', b.prenom ?? '');
}

const vide = (v: number | null) => v === null || v === undefined;

/** Ordre PHYSIQUE : panneau, colonne, logement (croissants ; non renseignés à la fin). */
export function comparerEmplacements(
  a: { panneau: number | null; colonne: number | null; logement: string | null },
  b: { panneau: number | null; colonne: number | null; logement: string | null },
): number {
  if (vide(a.panneau) !== vide(b.panneau)) return vide(a.panneau) ? 1 : -1;
  if ((a.panneau ?? 0) !== (b.panneau ?? 0)) return (a.panneau ?? 0) - (b.panneau ?? 0);
  if (vide(a.colonne) !== vide(b.colonne)) return vide(a.colonne) ? 1 : -1;
  if ((a.colonne ?? 0) !== (b.colonne ?? 0)) return (a.colonne ?? 0) - (b.colonne ?? 0);
  const la = a.logement ?? '';
  const lb = b.logement ?? '';
  if ((la === '') !== (lb === '')) return la === '' ? 1 : -1;
  return collateur.compare(la, lb);
}

/** Empreinte des occupants (identifiants + noms) : détecte une modification ultérieure. */
export function signatureOccupants(occupants: Person[]): string {
  const texte = occupants
    .map((p) => `${p.id}|${normalizeText(p.nom)}|${normalizeText(p.prenom ?? '')}`)
    .sort()
    .join(';');
  let h = 0x811c9dc5;
  for (let i = 0; i < texte.length; i++) {
    h ^= texte.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${occupants.length}-${h.toString(16)}`;
}

/** État affiché : une vérification n'est valable que si les occupants n'ont pas changé depuis. */
function etatDe(reelle: Boite | null, occupants: Person[]): EtatAffiche {
  if (!reelle || reelle.etat === 'a-verifier') return 'a-verifier';
  return reelle.signature === signatureOccupants(occupants) ? reelle.etat : 'a-verifier';
}

/** Boîtes d'UNE adresse (tournée donnée), dans l'ordre physique. */
export function boitesDeLAdresse(cle: string, persons: Person[], boites: Boite[]): BoiteVue[] {
  const occupantsParBoite = new Map<string, Person[]>();
  const implicites: Person[] = [];
  const boitesAdresse = boites.filter((b) => cleAdresse(b.adresse) === cle);
  const idsBoites = new Set(boites.map((b) => b.id));
  for (const p of persons) {
    if (cleAdresse(p.adresse) !== cle && !(p.boiteId && boitesAdresse.some((b) => b.id === p.boiteId))) continue;
    if (p.boiteId) {
      occupantsParBoite.set(p.boiteId, [...(occupantsParBoite.get(p.boiteId) ?? []), p]);
    } else {
      implicites.push(p);
    }
  }
  const vues: BoiteVue[] = [];
  for (const b of boitesAdresse) {
    const occupants = (occupantsParBoite.get(b.id) ?? []).sort(comparerNoms);
    vues.push({
      cle: b.id,
      reelle: b,
      occupants,
      adresse: b.adresse,
      numeroRue: b.numeroRue,
      rueId: b.rueId,
      panneau: b.panneau,
      colonne: b.colonne,
      logement: b.logement,
      etat: etatDe(b, occupants),
      verifieLe: b.verifieLe,
    });
    occupantsParBoite.delete(b.id);
  }
  // Occupants rattachés à une boîte encore inconnue de ce téléphone : boîte groupée sans fiche.
  for (const [id, occupants] of occupantsParBoite) {
    if (idsBoites.has(id)) continue;
    const p = occupants[0];
    vues.push({
      cle: id,
      reelle: null,
      occupants: occupants.sort(comparerNoms),
      adresse: p.adresse,
      numeroRue: p.numeroRue,
      rueId: p.rueId,
      panneau: p.panneau,
      colonne: p.colonne,
      logement: p.logement,
      etat: 'a-verifier',
      verifieLe: null,
    });
  }
  for (const p of implicites) {
    vues.push({
      cle: `implicite:${p.id}`,
      reelle: null,
      occupants: [p],
      adresse: p.adresse,
      numeroRue: p.numeroRue,
      rueId: p.rueId,
      panneau: p.panneau,
      colonne: p.colonne,
      logement: p.logement,
      etat: 'a-verifier',
      verifieLe: null,
    });
  }
  return vues.sort((a, b) => comparerEmplacements(a, b) || collateur.compare(a.occupants[0]?.nom ?? '', b.occupants[0]?.nom ?? ''));
}

function rueEtNumero(adresse: string, numeroRue: number | null, rueId: string | null, rues: Rue[]) {
  const rue = rueId ? rues.find((r) => r.id === rueId)?.nom : undefined;
  if (rue) return { rue, numero: numeroRue };
  const m = /^\s*(\d+)\s*(?:bis|ter|quater|[a-z])?\b[\s,]*(.*)$/i.exec(adresse);
  return m ? { rue: m[2] || adresse, numero: Number(m[1]) } : { rue: adresse, numero: numeroRue };
}

/** Toutes les adresses d'une tournée, triées par rue puis numéro croissant. */
export function adressesDeLaTournee(persons: Person[], boites: Boite[], rues: Rue[]): AdresseVue[] {
  const parCle = new Map<string, { adresse: string; numeroRue: number | null; rueId: string | null }>();
  for (const x of [...persons, ...boites]) {
    const k = cleAdresse(x.adresse);
    if (k === '' || parCle.has(k)) continue;
    parCle.set(k, { adresse: x.adresse.trim(), numeroRue: x.numeroRue, rueId: x.rueId });
  }
  const vues: AdresseVue[] = [];
  for (const [cle, a] of parCle) {
    const bs = boitesDeLAdresse(cle, persons, boites);
    const { rue, numero } = rueEtNumero(a.adresse, a.numeroRue, a.rueId, rues);
    const dates = bs.map((b) => b.reelle?.controleCompletLe).filter((d): d is string => !!d).sort();
    vues.push({
      cle,
      adresse: a.adresse,
      rue,
      numero,
      nbDestinataires: bs.reduce((n, b) => n + b.occupants.length, 0),
      nbBoites: bs.length,
      nbVerifiees: bs.filter((b) => b.etat !== 'a-verifier').length,
      dernierControleComplet: dates.at(-1) ?? null,
    });
  }
  return vues.sort(
    (a, b) => collateur.compare(a.rue, b.rue) || (a.numero ?? Infinity) - (b.numero ?? Infinity) || collateur.compare(a.adresse, b.adresse),
  );
}

// ---------- Actions (écritures locales, synchronisées automatiquement) ----------

const maintenant = () => new Date().toISOString();

function emplacementDe(v: BoiteVue | Boite) {
  return {
    adresse: v.adresse,
    numeroRue: v.numeroRue,
    rueId: v.rueId,
    panneau: v.panneau,
    colonne: v.colonne,
    logement: v.logement,
  };
}

/**
 * Boîte réelle pour cette vue (créée au besoin à partir de l'emplacement de
 * l'occupant). Les occupants d'une boîte implicite y sont rattachés.
 */
async function assurerBoite(tourneeId: string, v: BoiteVue): Promise<Boite> {
  if (v.reelle) return v.reelle;
  const id = v.cle.startsWith('implicite:') ? undefined : v.cle;
  const b = nouvelleBoite(tourneeId, { ...emplacementDe(v), ...(id ? { id } : {}) });
  await enregistrerBoite(b);
  for (const p of v.occupants) {
    if (p.boiteId !== b.id) await updatePersonSynced(tourneeId, { ...p, boiteId: b.id });
  }
  return b;
}

export async function confirmerBoite(tourneeId: string, v: BoiteVue): Promise<void> {
  const b = await assurerBoite(tourneeId, v);
  const occupants = v.occupants.map((p) => ({ ...p, boiteId: b.id }));
  await enregistrerBoite({ ...b, etat: 'confirme', verifieLe: maintenant(), signature: signatureOccupants(occupants) });
}

export interface OccupantSaisi {
  /** Absent : nouvel occupant. */
  id?: string;
  nom: string;
  prenom: string;
}

export interface EmplacementSaisi {
  panneau: number | null;
  colonne: number | null;
  logement: string | null;
}

function nettoyerNom(nom: string): string {
  return nom.trim().replace(/\s+/g, ' ').toLocaleUpperCase('fr');
}

function nettoyerPrenom(prenom: string): string | null {
  const p = prenom.trim().replace(/\s+/g, ' ');
  return p === '' ? null : p;
}

/**
 * ÉDITER : noms et prénoms, nouveaux occupants, rattachement de
 * destinataires existants, emplacement de la boîte. Remarques et
 * réexpéditions individuelles conservées. La boîte devient « modifiée »
 * (et vérifiée).
 */
export async function enregistrerEdition(
  tourneeId: string,
  v: BoiteVue,
  emplacement: EmplacementSaisi,
  occupants: OccupantSaisi[],
  aRattacher: Person[],
): Promise<void> {
  const base = await assurerBoite(tourneeId, v);
  const b: Boite = { ...base, ...emplacement };
  const loc = { ...emplacementDe(b), boiteId: b.id };
  let modifies = 0;
  let ajoutes = 0;
  const resultat: Person[] = [];
  for (const o of occupants) {
    const nom = nettoyerNom(o.nom);
    if (nom === '') continue;
    const prenom = nettoyerPrenom(o.prenom);
    const existant = o.id ? v.occupants.find((p) => p.id === o.id) : undefined;
    if (existant) {
      const maj: Person = { ...existant, nom, prenom, ...loc };
      const change =
        existant.nom !== nom || (existant.prenom ?? null) !== prenom ||
        existant.panneau !== loc.panneau || existant.colonne !== loc.colonne || (existant.logement ?? null) !== loc.logement;
      if (change || existant.boiteId !== b.id) await updatePersonSynced(tourneeId, maj);
      if (change) modifies++;
      resultat.push(maj);
    } else {
      const input: PersonInput = {
        nom,
        prenom,
        ...loc,
        reexpedition: false,
        reexpeditionDebut: null,
        reexpeditionFin: null,
        remarque: null,
      };
      resultat.push(await addPersonSynced(tourneeId, input));
      ajoutes++;
    }
  }
  for (const p of aRattacher) {
    const maj: Person = { ...p, ...loc };
    await updatePersonSynced(tourneeId, maj);
    resultat.push(maj);
    ajoutes++;
  }
  await enregistrerBoite({
    ...b,
    etat: 'modifie',
    verifieLe: maintenant(),
    signature: signatureOccupants(resultat),
    nbAjoutes: b.nbAjoutes + ajoutes,
    nbModifies: b.nbModifies + modifies,
  });
}

/**
 * SUPPRIMER (retrait) : UN occupant qui n'habite plus là. Passe par la
 * corbeille du serveur (jamais de suppression définitive). La boîte est
 * conservée, même vide.
 */
export async function retirerOccupant(tourneeId: string, v: BoiteVue, personId: string): Promise<void> {
  const p = v.occupants.find((x) => x.id === personId);
  if (!p) return;
  // Boîte conservée (même vide) ; l'occupant retiré n'y est pas rattaché.
  const b = v.reelle ?? (await enregistrerBoite(nouvelleBoite(tourneeId, emplacementDe(v))));
  await enregistrerRetrait(personId, p.boiteId ?? personId);
  await deletePersonSynced(tourneeId, personId);
  const restants = v.occupants.filter((x) => x.id !== personId);
  if (!v.reelle) {
    for (const o of restants) await updatePersonSynced(tourneeId, { ...o, boiteId: b.id });
  }
  await enregistrerBoite({
    ...b,
    etat: 'modifie',
    verifieLe: maintenant(),
    signature: signatureOccupants(restants.map((o) => ({ ...o, boiteId: b.id }))),
    nbRetires: b.nbRetires + 1,
  });
}

/** AJOUTER UNE BOÎTE (éventuellement vide) à une adresse. */
export async function ajouterBoite(
  tourneeId: string,
  adresse: { adresse: string; numeroRue: number | null; rueId: string | null },
  emplacement: EmplacementSaisi,
  occupants: OccupantSaisi[],
): Promise<void> {
  const b = nouvelleBoite(tourneeId, { ...adresse, ...emplacement });
  await enregistrerBoite(b);
  const vue: BoiteVue = { cle: b.id, reelle: b, occupants: [], ...adresse, ...emplacement, etat: 'a-verifier', verifieLe: null };
  await enregistrerEdition(tourneeId, vue, emplacement, occupants, []);
}

// ---------- Fusion et détachement ----------

/**
 * Les destinataires et les boîtes sont dans deux bases locales distinctes :
 * une opération est décrite dans ce journal AVANT d'être écrite, puis terminée
 * au démarrage suivant si l'application a été fermée entre les deux écritures.
 */
const CLE_JOURNAL = 'tri-courrier-fusion-en-cours';

interface OperationBoites {
  tourneeId: string;
  deplacement: DeplacementOccupants;
  ecrire: Boite[];
  retirer: string[];
}

function ecrireJournal(op: OperationBoites | null): void {
  try {
    if (op) localStorage.setItem(CLE_JOURNAL, JSON.stringify(op));
    else localStorage.removeItem(CLE_JOURNAL);
  } catch {
    // Stockage indisponible : l'opération se fait sans reprise automatique.
  }
}

const changeEntreTemps = () =>
  new DataLayerError('donnees-modifiees', 'Cette boîte a changé entre-temps : rien n’a été modifié. Recommencez.');

async function executerOperationBoites(
  tourneeId: string,
  fusions: Record<string, string>,
  preparer: (boites: Boite[]) => OperationBoites,
): Promise<void> {
  await executerFusion(fusions, async () => {
    // Boîtes relues ici : jamais une version périmée de l'écran.
    const op = preparer(await lireBoites(tourneeId));
    ecrireJournal(op);
    try {
      await deplacerOccupantsSynced(tourneeId, op.deplacement);
    } catch (e) {
      ecrireJournal(null); // transaction annulée : rien n'a changé
      throw e;
    }
    await remplacerBoites(op.ecrire, op.retirer);
    ecrireJournal(null);
  });
  await refreshPersons();
}

/** Au démarrage : termine une fusion ou un détachement interrompu. */
export async function reprendreOperationBoites(): Promise<void> {
  let op: OperationBoites | null = null;
  try {
    op = JSON.parse(localStorage.getItem(CLE_JOURNAL) ?? 'null') as OperationBoites | null;
  } catch {
    ecrireJournal(null);
  }
  if (!op) return;
  const { tourneeId, deplacement, ecrire, retirer } = op;
  const cible = deplacement.vers.boiteId;
  try {
    await executerFusion(Object.fromEntries(retirer.map((id) => [id, cible])), async () => {
      const locales = new Map((await lireBoites(tourneeId)).map((b) => [b.id, JSON.stringify(b)]));
      // Boîtes déjà écrites (une seule transaction) : opération terminée, rien à refaire.
      if (retirer.length > 0 ? !retirer.some((id) => locales.has(id)) : ecrire.every((b) => locales.get(b.id) === JSON.stringify(b))) {
        return;
      }
      await deplacerOccupants(tourneeId, deplacement, false);
      await remplacerBoites(ecrire, retirer);
    });
    ecrireJournal(null);
    await refreshPersons();
  } catch (e) {
    // La tournée n'est plus sur ce téléphone : plus rien à terminer.
    if (isDataLayerError(e) && e.code === 'tournee-introuvable') ecrireJournal(null);
  }
}

const A_VERIFIER = { etat: 'a-verifier', verifieLe: null, signature: null } as const;

/** Même panneau, colonne et logement : aucune question à poser. */
export function emplacementsIdentiques(a: EmplacementSaisi, b: EmplacementSaisi): boolean {
  return a.panneau === b.panneau && a.colonne === b.colonne && normalizeText(a.logement) === normalizeText(b.logement);
}

/**
 * FUSIONNER deux boîtes de la même adresse. Seules les boîtes sont fusionnées :
 * chaque fiche garde son identifiant, son nom, sa remarque et sa réexpédition.
 * La boîte conservée redevient « à vérifier » ; l'autre est retirée.
 */
export async function fusionnerBoites(
  tourneeId: string,
  a: BoiteVue,
  b: BoiteVue,
  emplacement: EmplacementSaisi,
): Promise<void> {
  const horsTournee = [a, b].some(
    (v) => (v.reelle && v.reelle.tourneeId !== tourneeId) || v.occupants.some((p) => p.tourneeId && p.tourneeId !== tourneeId),
  );
  if (a.cle === b.cle || horsTournee || cleAdresse(a.adresse) !== cleAdresse(b.adresse)) {
    throw new DataLayerError('hors-tournee', 'Seules deux boîtes de la même adresse et de la même tournée peuvent être fusionnées.');
  }
  const { panneau, colonne, logement } = emplacement;
  const lieu = { panneau, colonne, logement };
  const base = b.reelle ?? a.reelle ?? nouvelleBoite(tourneeId, emplacementDe(b));
  const retiree = a.reelle && a.reelle.id !== base.id ? a.reelle.id : null;
  await executerOperationBoites(tourneeId, retiree ? { [retiree]: base.id } : {}, (boites) => {
    const existante = boites.find((x) => x.id === base.id);
    const autre = boites.find((x) => x.id === retiree);
    if (((a.reelle || b.reelle) && !existante) || (retiree && !autre)) throw changeEntreTemps();
    const garde = existante ?? base;
    return {
      tourneeId,
      deplacement: {
        boitesEntieres: [...new Set([garde.id, ...[a, b].map((v) => v.cle).filter((c) => !c.startsWith('implicite:'))])],
        occupants: [a, b].flatMap((v) => v.occupants).map((p) => ({ id: p.id, boiteId: p.boiteId ?? null })),
        vers: { boiteId: garde.id, ...lieu },
      },
      ecrire: [
        {
          ...garde,
          ...lieu,
          ...A_VERIFIER,
          controleCompletLe: [garde.controleCompletLe, autre?.controleCompletLe].filter((d): d is string => !!d).sort().at(-1) ?? null,
          nbAjoutes: garde.nbAjoutes + (autre?.nbAjoutes ?? 0),
          nbModifies: garde.nbModifies + (autre?.nbModifies ?? 0),
          nbRetires: garde.nbRetires + (autre?.nbRetires ?? 0),
        },
      ],
      retirer: retiree ? [retiree] : [],
    };
  });
}

/** DÉTACHER un occupant : même fiche, placée dans une boîte distincte (à vérifier, comme l'ancienne). */
export async function detacherOccupant(
  tourneeId: string,
  v: BoiteVue,
  personId: string,
  emplacement: EmplacementSaisi,
): Promise<void> {
  const p = v.occupants.find((x) => x.id === personId);
  if (!p || v.occupants.length < 2) throw changeEntreTemps();
  const { panneau, colonne, logement } = emplacement;
  const lieu = { panneau, colonne, logement };
  const nouvelle = nouvelleBoite(tourneeId, { ...emplacementDe(v), ...lieu });
  await executerOperationBoites(tourneeId, {}, (boites) => {
    const ancienne = boites.find((x) => x.id === v.cle);
    return {
      tourneeId,
      deplacement: {
        boitesEntieres: [],
        occupants: [{ id: p.id, boiteId: p.boiteId ?? null }],
        vers: { boiteId: nouvelle.id, ...lieu },
      },
      ecrire: [nouvelle, ...(ancienne ? [{ ...ancienne, ...A_VERIFIER }] : [])],
      retirer: [],
    };
  });
}

/** Contrôle complet : date enregistrée sur toutes les boîtes de l'adresse. */
export async function terminerControle(boites: BoiteVue[]): Promise<void> {
  const date = maintenant();
  for (const v of boites) if (v.reelle) await enregistrerBoite({ ...v.reelle, controleCompletLe: date });
}

/** Nouveau contrôle : progression remise à zéro (données et dernier contrôle complet conservés). */
export async function nouveauControle(boites: BoiteVue[]): Promise<void> {
  for (const v of boites) {
    if (v.reelle) {
      await enregistrerBoite({ ...v.reelle, etat: 'a-verifier', nbAjoutes: 0, nbModifies: 0, nbRetires: 0 });
    }
  }
}
