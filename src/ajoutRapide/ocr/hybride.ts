import { analyserPhoto } from './analyse';
import { interpreterLigne, type Candidat } from './analyseNoms';
import { contrasteLocal, extraireLigne, extrait, liberer, pixels, preparerCouleurs, qualiteImage, type Qualite, type Reglages } from './image';
import {
  attribuerColonne,
  boite,
  estConnu,
  fusionnerLectures,
  harmoniserCasse,
  formeComparee,
  hauteurQuad,
  inclinaisonDominante,
  lectureSecondairePlausible,
  suggererCorrection,
  type Accord,
  type Existant,
  type Quad,
} from './lectures';
import { AnalyseAnnulee, SessionOcr } from './moteur';
import { paddleDisponible, ReservePaddle, telephoneModeste, type LigneDetectee, type ModeleLecture } from './paddle';

/**
 * RECONNAISSANCE HYBRIDE. Ordre de préférence, avec dégradation progressive
 * (aucun échec ne bloque : au pire, saisie manuelle) :
 *   1. PaddleOCR (détection tiny + lecture small) sur toute la photo ;
 *   2. PaddleOCR léger (lecture tiny) si le premier échoue ;
 *   3. Tesseract, chaîne historique par colonne.
 * Les moteurs ne tournent JAMAIS en même temps (mémoire des iPhone) : chaque
 * Worker est arrêté avant d'ouvrir le suivant.
 *
 * Lecture complémentaire : Tesseract relit, une par une, les étiquettes
 * isolées et redressées — seulement les lectures douteuses en mode
 * automatique, toutes en analyse approfondie (avec en plus une relecture
 * PaddleOCR sur image contrastée des étiquettes douteuses). Les désaccords
 * sont conservés et montrés, jamais tranchés sur un score.
 */

export type ModeAnalyse = 'auto' | 'approfondi';
export type MoteurUtilise = 'paddle' | 'paddle-leger' | 'tesseract';

export type Etape = 'moteur' | 'lecture' | 'complement' | 'standard';

export interface EtatHybride {
  etape: Etape;
  /** Avancement de l'étape (0 à 1), ou null si indéterminé. */
  progres: number | null;
  detail: string;
}

/** Côté maximal pour la détection (mesures : 1280 au moins aussi bon que 1920, plus rapide). */
const COTE_DETECTION = 1280;
/** En dessous (indice PaddleOCR, 0 à 1) : lecture vérifiée par un second moteur en mode automatique. */
const SCORE_SUR = 0.93;
/** En dessous : zone détectée mais illisible. */
const SCORE_ILLISIBLE = 0.45;

export interface Controle {
  annulee: boolean;
  /** Interrompt immédiatement le moteur en cours. */
  arreter: (() => void) | null;
}

let numero = 0;

interface Lecture {
  quad: Quad;
  paddle: string;
  score: number;
  casseModifiee: boolean;
  colonne: number;
  colonneSure: boolean;
  y: number;
  /** Relecture PaddleOCR sur image contrastée (analyse approfondie). */
  relecture?: string;
  tesseract?: string;
}

function verifierAnnulation(c: Controle): void {
  if (c.annulee) throw new AnalyseAnnulee();
}

/** Lecture douteuse : à confirmer par un second moteur. */
function douteuse(l: Lecture): boolean {
  if (l.score < SCORE_SUR || l.casseModifiee) return true;
  const i = interpreterLigne(l.paddle, l.score * 100);
  return i.incertain && !i.ecarte;
}

async function lirePaddle(
  reserve: ReservePaddle,
  modele: ModeleLecture,
  image: HTMLCanvasElement,
  contraste: boolean,
  approfondi: boolean,
  controle: Controle,
  onEtat: (e: EtatHybride) => void,
): Promise<{ lignes: LigneDetectee[]; relectures: Map<number, string> }> {
  controle.arreter = () => reserve.annuler();
  try {
    onEtat({ etape: 'moteur', progres: null, detail: 'Préparation du moteur de reconnaissance' });
    const s = await reserve.obtenir(modele);
    verifierAnnulation(controle);
    onEtat({ etape: 'lecture', progres: null, detail: 'Repérage et lecture des étiquettes' });
    let source = image;
    if (contraste) {
      source = document.createElement('canvas');
      source.width = image.width;
      source.height = image.height;
      source.getContext('2d')?.drawImage(image, 0, 0);
      contrasteLocal(source);
    }
    const donnees = pixels(source);
    if (source !== image) liberer(source);
    const lignes = await s.lire(donnees, COTE_DETECTION);
    verifierAnnulation(controle);
    const relectures = new Map<number, string>();
    if (approfondi) {
      // Étiquettes douteuses relues sur une version contrastée et agrandie.
      const indices = lignes.map((l, i) => ({ l, i })).filter(({ l }) => l.score < SCORE_SUR);
      if (indices.length) {
        onEtat({ etape: 'lecture', progres: null, detail: `Relecture de ${indices.length} étiquette${indices.length > 1 ? 's' : ''} douteuse${indices.length > 1 ? 's' : ''}` });
        const crops = indices.map(({ l }) => contrasteLocal(extraireLigne(image, l.quad, 48, 0.15)));
        const lectures = await s.relire(crops.map(pixels));
        liberer(...crops);
        lectures.forEach((r, k) => relectures.set(indices[k].i, r.texte));
      }
    }
    // Téléphone modeste : mémoire rendue tout de suite (au prix d'un moteur à rouvrir).
    if (telephoneModeste()) reserve.fermer();
    return { lignes, relectures };
  } catch (e) {
    reserve.fermer();
    throw e;
  } finally {
    controle.arreter = null;
  }
}

/** Lecture complémentaire Tesseract des étiquettes isolées (moteur ouvert APRÈS l'arrêt de PaddleOCR). */
async function completerTesseract(image: HTMLCanvasElement, lectures: Lecture[], controle: Controle, onEtat: (e: EtatHybride) => void): Promise<boolean> {
  if (lectures.length === 0) return true;
  const s = new SessionOcr();
  controle.arreter = () => s.annuler();
  try {
    onEtat({ etape: 'complement', progres: 0, detail: 'Lecture complémentaire' });
    await s.ouvrir();
    for (let k = 0; k < lectures.length; k++) {
      verifierAnnulation(controle);
      const l = lectures[k];
      const crop = extraireLigne(image, l.quad, 64, 0.3);
      try {
        l.tesseract = (await s.lireLigne(crop)).texte;
      } finally {
        liberer(crop);
      }
      onEtat({ etape: 'complement', progres: (k + 1) / lectures.length, detail: `Lecture complémentaire · ${k + 1} sur ${lectures.length}` });
    }
    return true;
  } catch (e) {
    if (e instanceof AnalyseAnnulee || controle.annulee) throw new AnalyseAnnulee();
    // Lecture complémentaire indisponible : les lectures principales restent valables.
    return false;
  } finally {
    await s.fermer();
    controle.arreter = null;
  }
}

const LIBELLE_ACCORD: Record<Accord, string | null> = {
  seul: null,
  concordant: 'Lectures concordantes',
  harmonise: 'Accents ou majuscules différents selon la lecture',
  desaccord: 'Désaccord entre les lectures',
};

/** Vote à trois lectures : une proposition lue deux fois passe en tête (sans devenir une certitude). */
const lettres = (s: string) => formeComparee(s).replace(/[.,;:]/g, '').replace(/\s+/g, ' ').trim();

function voter(propositions: string[], lectures: (string | undefined)[]): string[] {
  const compte = (p: string) => lectures.filter((l) => l && l.replace(/\s+/g, ' ').trim() === p).length;
  return [...propositions].sort((a, b) => compte(b) - compte(a));
}

function versCandidat(l: Lecture, image: HTMLCanvasElement, existants: Existant[], moteur: MoteurUtilise): Candidat {
  const illisible = l.score < SCORE_ILLISIBLE || !l.paddle.trim();
  const seconde = l.tesseract && lectureSecondairePlausible(l.tesseract, l.paddle) ? l.tesseract : null;
  const fusion = fusionnerLectures(l.paddle, seconde);
  let propositions = fusion.propositions;
  let texte = fusion.texte;
  if (l.relecture && fusion.accord === 'desaccord') {
    const relu = harmoniserCasse(l.relecture).texte;
    propositions = voter([...new Set([...propositions, relu])], [l.paddle, seconde ?? undefined, relu]);
    // Le vote ne tranche que sur les LETTRES : sur une photo floue, les lectures
    // secondaires perdent souvent accents et ponctuation ensemble et ne doivent
    // pas l'emporter pour autant (Raphaël → Raphael). Les autres lectures
    // restent proposées au facteur.
    if (lettres(propositions[0]) !== lettres(texte)) texte = propositions[0];
  }
  const interp = interpreterLigne(texte, illisible ? 0 : l.score * 100);
  const raisons = [...interp.raisons];
  if (l.casseModifiee && fusion.accord === 'seul') raisons.push('Majuscules harmonisées');
  const libelle = LIBELLE_ACCORD[fusion.accord];
  if (libelle && fusion.accord !== 'concordant') raisons.push(libelle);
  if (!l.colonneSure) raisons.push('Colonne à confirmer');
  if (illisible) raisons.push('Zone détectée mais illisible');
  const suggestion = illisible || interp.ecarte ? null : suggererCorrection(interp.nom, interp.prenom, existants);
  const connu = !interp.ecarte && estConnu(interp.nom, interp.prenom, existants);
  const b = boite(l.quad);
  return {
    ...interp,
    texteBrut: l.paddle,
    nom: illisible ? '' : interp.nom,
    prenom: illisible ? '' : interp.prenom,
    raisons,
    incertain: raisons.length > 0 || fusion.accord === 'desaccord',
    id: `ocr-${++numero}`,
    colonne: l.colonne,
    confiance: Math.round(l.score * 100),
    // Jamais retenus d'office : illisibles et colonnes incertaines (le facteur confirme).
    selectionne: !interp.ecarte && !illisible && l.colonneSure,
    extrait: extrait(image, { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }),
    doublon: null,
    moteur,
    accord: fusion.accord,
    propositions: propositions.length > 1 ? propositions : undefined,
    suggestion,
    connu,
    colonneIncertaine: !l.colonneSure,
    illisible,
    quad: l.quad,
  };
}

export interface ResultatHybride {
  candidats: Candidat[];
  moteur: MoteurUtilise;
  /** Messages à montrer au facteur (repli de moteur, qualité de la photo). */
  avis: string[];
  qualite: Qualite;
  inclinaison: number | null;
}

export async function analyserHybride(options: {
  photo: HTMLCanvasElement;
  reglages: Reglages;
  separateurs: number[];
  colonnes: number[];
  mode: ModeAnalyse;
  existants: Existant[];
  reserve: ReservePaddle;
  controle: Controle;
  onEtat: (e: EtatHybride) => void;
  /** Lecture complémentaire par un second moteur (par défaut : oui). Désactivable pour les mesures comparatives. */
  complement?: boolean;
}): Promise<ResultatHybride> {
  const { photo, reglages, separateurs, colonnes, mode, existants, reserve, controle, onEtat } = options;
  const approfondi = mode === 'approfondi';
  const avis: string[] = [];
  const image = preparerCouleurs(photo, reglages);
  try {
    const qualite = qualiteImage(image);
    // Contraste local seulement quand la photo le justifie (ou à la demande).
    const sombre = qualite.luminosite < 80 || qualite.contraste < 12;
    // Contraste local sur toute la photo : seulement si elle est sombre ou terne.
    // Sur une photo nette ou floue il abîme les accents (mesuré sur le banc) ;
    // l'analyse approfondie l'applique aux seules étiquettes relues.
    const contraste = sombre;
    if (qualite.reflets > 0.02) avis.push('Reflets détectés : si des noms manquent, reprenez la photo légèrement de biais.');
    if (qualite.nettete < 300 && !sombre) avis.push('Photo peu nette : vérifiez attentivement les accents et les lettres proches (O/D, I/L).');

    // 1 et 2 : moteur avancé, puis sa variante légère.
    const ordre: ModeleLecture[] = telephoneModeste() && !approfondi ? ['tiny'] : ['small', 'tiny'];
    let resultat: { lignes: LigneDetectee[]; relectures: Map<number, string> } | null = null;
    let moteur: MoteurUtilise = 'tesseract';
    for (const modele of ordre) {
      // Uniquement s'il est déjà sur le téléphone : jamais de téléchargement surprise.
      if (!(await paddleDisponible(modele))) continue;
      try {
        resultat = await lirePaddle(reserve, modele, image, contraste, approfondi, controle, onEtat);
        moteur = modele === 'small' ? 'paddle' : 'paddle-leger';
        if (modele !== ordre[0]) avis.push('Le moteur de reconnaissance principal n’a pas pu fonctionner sur ce téléphone : modèle léger utilisé.');
        break;
      } catch (e) {
        if (e instanceof AnalyseAnnulee || controle.annulee) throw new AnalyseAnnulee();
      }
    }

    // 3 : chaîne historique (Tesseract par colonne).
    if (!resultat) {
      avis.push(
        (await paddleDisponible('small')) || (await paddleDisponible('tiny'))
          ? 'Reconnaissance avancée indisponible sur ce téléphone : lecture standard utilisée.'
          : 'Reconnaissance avancée non téléchargée : lecture standard utilisée.',
      );
      const s = new SessionOcr();
      controle.arreter = () => s.annuler();
      try {
        onEtat({ etape: 'standard', progres: null, detail: 'Chargement du moteur de reconnaissance' });
        await s.ouvrir();
        verifierAnnulation(controle);
        const candidats = await analyserPhoto({
          photo,
          reglages,
          separateurs,
          colonnes,
          session: s,
          onEtat: (e) => onEtat({ etape: 'standard', progres: e.progres, detail: `Colonne ${e.colonne} (${e.zone + 1} sur ${e.total})` }),
        });
        return {
          candidats: candidats.map((c) => {
            const suggestion = c.ecarte ? null : suggererCorrection(c.nom, c.prenom, existants);
            return { ...c, moteur: 'tesseract', suggestion, connu: !c.ecarte && estConnu(c.nom, c.prenom, existants) };
          }),
          moteur: 'tesseract',
          avis,
          qualite,
          inclinaison: null,
        };
      } finally {
        await s.fermer();
        controle.arreter = null;
      }
    }

    const dims = { largeur: image.width, hauteur: image.height };
    const inclinaison = inclinaisonDominante(resultat.lignes.map((l) => l.quad));
    const angle = inclinaison !== null && Math.abs(inclinaison) >= 1.5 ? inclinaison : 0;
    if (Math.abs(angle) >= 4) avis.push(`Photo inclinée d’environ ${Math.round(Math.abs(angle))}° : inclinaison corrigée pour chaque étiquette et pour les colonnes.`);
    const lectures: Lecture[] = resultat.lignes.map((l, i) => {
      const casse = harmoniserCasse(l.texte.trim());
      const a = attribuerColonne(l.quad, dims, separateurs, colonnes, angle);
      return {
        quad: l.quad,
        paddle: casse.texte,
        score: l.score,
        casseModifiee: casse.modifie,
        colonne: a.colonne,
        colonneSure: a.sure,
        y: a.y,
        relecture: resultat.relectures.get(i),
      };
    });

    // Lecture complémentaire : douteuses seulement (auto) ou toutes (approfondi).
    const aCompleter = options.complement === false ? [] : lectures.filter((l) => hauteurQuad(l.quad) >= 6 && (approfondi || douteuse(l)));
    const complement = await completerTesseract(image, aCompleter, controle, onEtat);
    if (!complement) avis.push('Lecture complémentaire indisponible : une seule lecture par étiquette.');

    // Ordre physique : colonne (ordre du panneau), puis de haut en bas.
    const rang = new Map(colonnes.map((c, i) => [c, i]));
    lectures.sort((a, b) => (rang.get(a.colonne) ?? 0) - (rang.get(b.colonne) ?? 0) || a.y - b.y);
    return {
      // Hauteur relative (inclinaison corrigée) : proposition de position dans
      // la colonne pour le PLAN DES BOÎTES. Aucune incidence sur la lecture.
      candidats: lectures.map((l) => ({ ...versCandidat(l, image, existants, moteur), yRelatif: l.y / dims.hauteur })),
      moteur,
      avis,
      qualite,
      inclinaison: angle || null,
    };
  } finally {
    liberer(image);
  }
}

/**
 * Relecture APPROFONDIE d'une seule étiquette (sans recommencer le
 * panneau) : PaddleOCR sur l'étiquette isolée (originale puis contrastée),
 * puis Tesseract. Renvoie les propositions distinctes, la plus souvent lue
 * en tête.
 */
export async function relireEtiquette(options: {
  photo: HTMLCanvasElement;
  reglages: Reglages;
  quad: Quad;
  reserve: ReservePaddle;
  controle: Controle;
}): Promise<{ propositions: string[]; accord: Accord }> {
  const { photo, reglages, quad, reserve, controle } = options;
  const image = preparerCouleurs(photo, reglages);
  const lues: string[] = [];
  try {
    for (const modele of ['small', 'tiny'] as ModeleLecture[]) {
      if (!(await paddleDisponible(modele))) continue;
      controle.arreter = () => reserve.annuler();
      try {
        const s = await reserve.obtenir(modele);
        verifierAnnulation(controle);
        const crops = [extraireLigne(image, quad, 48, 0.15), extraireLigne(image, quad, 96, 0.15), contrasteLocal(extraireLigne(image, quad, 48, 0.15))];
        const lectures = await s.relire(crops.map(pixels));
        liberer(...crops);
        for (const r of lectures) if (r?.texte.trim()) lues.push(harmoniserCasse(r.texte.trim()).texte);
        break;
      } catch (e) {
        if (e instanceof AnalyseAnnulee || controle.annulee) throw new AnalyseAnnulee();
        reserve.fermer();
      } finally {
        controle.arreter = null;
      }
    }
    const tess = new SessionOcr();
    controle.arreter = () => tess.annuler();
    try {
      await tess.ouvrir();
      for (const h of [64, 96]) {
        verifierAnnulation(controle);
        const crop = extraireLigne(image, quad, h, 0.3);
        try {
          const t = (await tess.lireLigne(crop)).texte;
          if (t) lues.push(t);
        } finally {
          liberer(crop);
        }
      }
    } catch (e) {
      if (e instanceof AnalyseAnnulee || controle.annulee) throw new AnalyseAnnulee();
    } finally {
      await tess.fermer();
      controle.arreter = null;
    }
    const brutes = lues.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => /\p{L}.*\p{L}/u.test(t));
    // Lectures parasites (guillemets, barres, mots sans rapport) écartées :
    // elles fabriqueraient un faux désaccord.
    const reference = brutes.find((t) => lectureSecondairePlausible(t, t)) ?? '';
    const nettes = brutes.filter((t) => lectureSecondairePlausible(t, reference));
    const distinctes = voter([...new Set(nettes)], nettes);
    if (distinctes.length === 0) return { propositions: [], accord: 'seul' };
    if (distinctes.length === 1) return { propositions: distinctes, accord: nettes.length > 1 ? 'concordant' : 'seul' };
    const f = fusionnerLectures(distinctes[0], distinctes[1]);
    return { propositions: [...new Set([f.texte, ...distinctes])], accord: f.accord };
  } finally {
    liberer(image);
  }
}
