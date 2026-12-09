import type { Panneau, Person, PersonInput } from '../types/person';
import { cleDoublon } from '../utils/doublons';
import { normalizeText } from '../utils/normalizeText';
import {
  formatCivilDateFr,
  formatReexpeditionPeriode,
  getReexpeditionStatus,
  todayCivilDate,
} from '../utils/reexpedition';

/**
 * FUSION des doublons d'un import — SOURCE UNIQUE, utilisée par l'aperçu ET
 * revérifiée dans la transaction d'import (données changées entre-temps).
 *
 * Doublon strict : même nom, même prénom, même adresse (règles de
 * `cleDoublon`), dans la tournée de destination. Les lignes d'un même
 * destinataire (même fichier, plusieurs fichiers, fiche déjà présente) sont
 * FUSIONNÉES au lieu d'être ignorées :
 *  - panneau, colonne, logement : chaque information renseignée complète les
 *    autres ; une valeur vide n'efface jamais rien ; deux valeurs DIFFÉRENTES
 *    pour le même champ = CONFLIT signalé, jamais de choix arbitraire ;
 *  - RFX et réexpédition : activés si une ligne les demande, jamais
 *    désactivés ; dates jamais inventées ni modifiées ;
 *  - fiche existante : identifiant, remarque, boîte aux lettres et autres
 *    données conservés ; seuls les champs VIDES sont complétés ;
 *  - plusieurs fiches existantes pour la même identité (doublons historiques) :
 *    rien n'est fusionné, le cas est signalé.
 * Résultat INDÉPENDANT de l'ordre des lignes et des fichiers.
 */

export type TypeConflit = 'emplacement' | 'periode' | 'reexpedition-expiree' | 'fiches-multiples' | 'remarque';

export interface ConflitImport {
  type: TypeConflit;
  /** « NOM Prénom — adresse ». */
  destinataire: string;
  detail: string;
}

export interface Enrichissement {
  id: string;
  /** Champs complétés (uniquement des champs vides, statuts activés, remarque ajoutée). */
  patch: Partial<Person>;
}

export interface ResultatFusion {
  /** Nouveaux destinataires (une fiche par identité). */
  nouveaux: PersonInput[];
  /** Index des lignes représentant un nouveau destinataire (les autres sont fusionnées). */
  lignesRetenues: Set<number>;
  enrichissements: Enrichissement[];
  /** Lignes fusionnées dans une autre ligne ou dans une fiche existante. */
  doublonsFusionnes: number;
  rfxActives: number;
  reexpeditionsActivees: number;
  /** Fiches existantes dont la réexpédition est expirée alors que l'import la demande. */
  reexpeditionsExpirees: number;
  conflits: ConflitImport[];
}

export interface OptionsFusion {
  /**
   * Réexpédition expirée d'une fiche existante + import demandant la
   * réexpédition : la réactiver, SANS inventer de dates (période de
   * l'import si elle est en cours ou à venir, sinon réexpédition sans date).
   */
  reactiverExpirees?: boolean;
  today?: string;
}

const MAX_REMARQUE = 2000;

type Lieu = 'panneau' | 'colonne' | 'logement';
const LIEUX: Lieu[] = ['panneau', 'colonne', 'logement'];

interface Valeur<T> {
  cle: string;
  valeur: T;
}

function cleLieu(v: Panneau | number | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const c = normalizeText(String(v));
  return c === '' ? null : c;
}

/** Valeurs DISTINCTES (comparaison normalisée), représentant déterministe. */
function distinctes<T>(valeurs: T[], cle: (v: T) => string | null): Valeur<T>[] {
  const m = new Map<string, T[]>();
  for (const v of valeurs) {
    const c = cle(v);
    if (c === null) continue;
    m.set(c, [...(m.get(c) ?? []), v]);
  }
  return [...m.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([c, vs]) => ({ cle: c, valeur: [...vs].sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0))[0] }));
}

const LIBELLE: Record<Lieu, string> = { panneau: 'panneau', colonne: 'colonne', logement: 'logement' };

function periodeTexte(debut: string | null, fin: string | null): string {
  return formatReexpeditionPeriode(debut, fin) ?? 'sans date';
}

function nomComplet(p: { nom: string; prenom: string | null; adresse: string }): string {
  return `${p.nom}${p.prenom ? ` ${p.prenom}` : ''} — ${p.adresse}`;
}

function joindreRemarques(parties: (string | null | undefined)[]): string | null {
  const t = parties.filter((x): x is string => !!x && x.trim() !== '').join('\n');
  return t === '' ? null : t;
}

export function fusionnerImport(lignes: PersonInput[], existants: Person[], options: OptionsFusion = {}): ResultatFusion {
  const today = options.today ?? todayCivilDate();
  const groupes = new Map<string, number[]>();
  lignes.forEach((l, i) => {
    const k = cleDoublon(l.nom, l.prenom, l.adresse);
    groupes.set(k, [...(groupes.get(k) ?? []), i]);
  });
  const parCle = new Map<string, Person[]>();
  for (const p of existants) {
    const k = cleDoublon(p.nom, p.prenom, p.adresse);
    parCle.set(k, [...(parCle.get(k) ?? []), p]);
  }

  const r: ResultatFusion = {
    nouveaux: [],
    lignesRetenues: new Set(),
    enrichissements: [],
    doublonsFusionnes: 0,
    rfxActives: 0,
    reexpeditionsActivees: 0,
    reexpeditionsExpirees: 0,
    conflits: [],
  };

  for (const [k, indices] of groupes) {
    const ls = indices.map((i) => lignes[i]);
    const ex = parCle.get(k) ?? [];
    // Identité affichée / enregistrée : choix déterministe (indépendant de l'ordre).
    const identite = [...ls].sort((a, b) => {
      const ca = JSON.stringify([a.nom, a.prenom, a.adresse]);
      const cb = JSON.stringify([b.nom, b.prenom, b.adresse]);
      return ca < cb ? -1 : ca > cb ? 1 : 0;
    })[0];
    const qui = nomComplet(ex.length === 1 ? ex[0] : identite);
    const conflit = (type: TypeConflit, detail: string) => r.conflits.push({ type, destinataire: qui, detail });

    if (ex.length > 1) {
      r.doublonsFusionnes += ls.length;
      conflit('fiches-multiples', `${ex.length} fiches existent déjà pour ce destinataire : rien n’est fusionné, vérification nécessaire.`);
      continue;
    }

    const lieux = Object.fromEntries(
      LIEUX.map((c) => [c, distinctes(ls.map((l) => l[c] as Panneau | null), cleLieu)]),
    ) as Record<Lieu, Valeur<Panneau | null>[]>;
    const rfx = ls.some((l) => l.rfx === true);
    const reexpedition = ls.some((l) => l.reexpedition);
    const periodes = distinctes(
      ls.map((l) => [l.reexpeditionDebut ?? null, l.reexpeditionFin ?? null] as const),
      ([d, f]) => (d === null && f === null ? null : `${d}|${f}`),
    );
    const remarques = distinctes(ls.map((l) => l.remarque), (v) => cleLieu(v)).map((v) => v.valeur as string);

    if (ex.length === 0) {
      // ---- Nouveau destinataire : une seule fiche pour toutes ses lignes ----
      const notes: string[] = [];
      const lieu = {} as Record<Lieu, Panneau | null>;
      for (const c of LIEUX) {
        const vs = lieux[c];
        lieu[c] = vs.length === 1 ? vs[0].valeur : null;
        if (vs.length > 1) {
          const choix = vs.map((v) => String(v.valeur)).join(' ou ');
          notes.push(`${LIBELLE[c]} ${choix}`);
          conflit('emplacement', `${LIBELLE[c]} différent selon les lignes (${choix}) : laissé vide, à préciser.`);
        }
      }
      let debut: string | null = null;
      let fin: string | null = null;
      if (periodes.length === 1) [debut, fin] = periodes[0].valeur;
      if (periodes.length > 1) {
        const choix = periodes.map((p) => periodeTexte(p.valeur[0], p.valeur[1])).join(' ou ');
        conflit('periode', `périodes de réexpédition différentes (${choix}) : aucune date enregistrée, à préciser.`);
        notes.push(`réexpédition ${choix}`);
      }
      let remarque = joindreRemarques([...remarques, notes.length > 0 ? `À préciser : ${notes.join(' ; ')}` : null]);
      if (remarque !== null && remarque.length > MAX_REMARQUE) {
        conflit('remarque', 'remarques trop longues une fois réunies : seule la première est conservée.');
        remarque = remarques[0]?.slice(0, MAX_REMARQUE) ?? null;
      }
      r.nouveaux.push({
        nom: identite.nom,
        prenom: identite.prenom,
        adresse: identite.adresse,
        numeroRue: null,
        rueId: null,
        colonne: lieu.colonne as number | null,
        panneau: lieu.panneau,
        logement: lieu.logement as string | null,
        ...(rfx ? { rfx: true } : {}),
        reexpedition,
        reexpeditionDebut: debut,
        reexpeditionFin: fin,
        remarque,
      });
      r.lignesRetenues.add(indices[0]);
      r.doublonsFusionnes += ls.length - 1;
      if (rfx) r.rfxActives++;
      if (reexpedition) r.reexpeditionsActivees++;
      continue;
    }

    // ---- Fiche existante : seuls les champs vides sont complétés ----
    const e = ex[0];
    r.doublonsFusionnes += ls.length;
    const patch: Partial<Person> = {};
    for (const c of LIEUX) {
      const vs = lieux[c];
      if (vs.length === 0) continue;
      const actuel = cleLieu(e[c]);
      const differents = vs.filter((v) => v.cle !== actuel);
      if (differents.length === 0) continue;
      if (e.boiteId) {
        conflit('emplacement', `${LIBELLE[c]} ${vs.map((v) => String(v.valeur)).join(' ou ')} dans l’import, mais la fiche est rattachée à une boîte aux lettres : à vérifier dans Vérification d’adresse.`);
      } else if (actuel !== null) {
        conflit('emplacement', `${LIBELLE[c]} ${String(e[c])} sur la fiche, ${differents.map((v) => String(v.valeur)).join(' ou ')} dans l’import : fiche conservée.`);
      } else if (vs.length > 1) {
        conflit('emplacement', `${LIBELLE[c]} différent selon les lignes (${vs.map((v) => String(v.valeur)).join(' ou ')}) : non complété.`);
      } else {
        (patch as Record<Lieu, unknown>)[c] = vs[0].valeur;
      }
    }
    if (rfx && e.rfx !== true) {
      patch.rfx = true;
      r.rfxActives++;
    }
    if (reexpedition) {
      const aDesDates = !!(e.reexpeditionDebut || e.reexpeditionFin);
      const statut = getReexpeditionStatus({ ...e, reexpedition: true }, today);
      if (statut === 'expiree') {
        r.reexpeditionsExpirees++;
        if (options.reactiverExpirees) {
          const utilisable = periodes.length === 1 &&
            getReexpeditionStatus({ reexpedition: true, reexpeditionDebut: periodes[0].valeur[0], reexpeditionFin: periodes[0].valeur[1] }, today) !== 'expiree';
          patch.reexpedition = true;
          patch.reexpeditionDebut = utilisable ? periodes[0].valeur[0] : null;
          patch.reexpeditionFin = utilisable ? periodes[0].valeur[1] : null;
          r.reexpeditionsActivees++;
        } else {
          conflit(
            'reexpedition-expiree',
            `réexpédition terminée le ${formatCivilDateFr(e.reexpeditionFin)} ; l’import la demande à nouveau (FSD). Cochez « Réactiver les réexpéditions expirées » pour la réactiver sans date.`,
          );
        }
      } else if (!e.reexpedition) {
        patch.reexpedition = true;
        r.reexpeditionsActivees++;
        if (!aDesDates && periodes.length === 1) {
          [patch.reexpeditionDebut, patch.reexpeditionFin] = periodes[0].valeur;
        } else if (!aDesDates && periodes.length > 1) {
          conflit('periode', `périodes de réexpédition différentes (${periodes.map((p) => periodeTexte(p.valeur[0], p.valeur[1])).join(' ou ')}) : réexpédition activée sans date.`);
        }
      }
    }
    const actuelle = normalizeText(e.remarque ?? '');
    const nouvelles = remarques.filter((t) => !actuelle.includes(normalizeText(t)));
    if (nouvelles.length > 0) {
      const remarque = joindreRemarques([e.remarque, ...nouvelles]);
      if (remarque !== null && remarque.length <= MAX_REMARQUE) patch.remarque = remarque;
      else conflit('remarque', 'remarque de l’import non ajoutée (longueur maximale atteinte).');
    }
    if (Object.keys(patch).length > 0) r.enrichissements.push({ id: e.id, patch });
  }
  return r;
}
