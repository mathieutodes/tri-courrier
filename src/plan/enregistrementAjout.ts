import {
  emplacements,
  entreesDe,
  hauteurColonne,
  planActif,
  type Brouillon,
} from '../ajoutRapide/modele';
import { enregistrerBoite, enregistrerColonnesPlan, lireToutesLesColonnesPlan, nouvelleBoite } from '../db/boiteStore';
import { getPersons } from '../db/database';
import { updatePersonSynced } from '../db/personStore';
import { newId } from '../db/schema';
import { cleAdresse } from '../services/controle';
import { cleDoublon } from '../utils/doublons';
import { parsePanneau } from '../utils/emplacement';
import { planDepuisAjout } from './ajoutRapide';
import { lignesDeLAdresse } from './modele';

/**
 * Enregistre le plan demandé pendant l'AJOUT RAPIDE, APRÈS les destinataires
 * (déjà enregistrés et vérifiés). Chaque nom est retrouvé par la même clé que
 * l'import (nom + prénom + adresse). Renvoie le nombre de noms restés « à
 * positionner », ou `null` si aucun plan n'était demandé.
 */
export async function enregistrerPlanAjoutRapide(b: Brouillon, tourneeId: string): Promise<number | null> {
  if (!planActif(b) || !b.adresse) return null;
  const adresse = b.adresse;
  const persons = (await getPersons(tourneeId)).filter((p) => cleAdresse(p.adresse) === cleAdresse(adresse.adresse));
  const parCle = new Map(persons.map((p) => [cleDoublon(p.nom, p.prenom, p.adresse), p]));
  const nomsPanneaux = new Map(b.panneaux.map((p) => [p.id, parsePanneau(p.nom).value]));
  const colonnes = emplacements(b).map((e) => ({
    panneau: e.panneauId === null ? null : (nomsPanneaux.get(e.panneauId) ?? null),
    colonne: e.colonne,
    hauteur: hauteurColonne(b, e.panneauId, e.colonne),
    noms: entreesDe(b, e.panneauId, e.colonne).flatMap((x) => {
      const p = parCle.get(cleDoublon(x.nom, x.prenom === '' ? null : x.prenom, adresse.adresse));
      return p ? [{ personId: p.id, position: x.position ?? null }] : [];
    }),
  }));
  const existantes = lignesDeLAdresse(await lireToutesLesColonnesPlan(), tourneeId, cleAdresse(adresse.adresse));
  const r = planDepuisAjout({
    tourneeId,
    adresse: existantes[0]?.adresse ?? adresse.adresse,
    colonnes,
    existantes,
    boiteDe: new Map(persons.map((p) => [p.id, p.boiteId ?? null])),
    nouvelId: newId,
  });
  // Boîtes à plusieurs noms : boîte réelle, puis rattachement de ses occupants.
  for (const bx of r.boites) {
    await enregistrerBoite({
      ...nouvelleBoite(tourneeId, { adresse: adresse.adresse, numeroRue: adresse.numeroRue, rueId: adresse.rueId, panneau: bx.panneau, colonne: bx.colonne }),
      id: bx.id,
    });
    for (const pid of bx.personIds) {
      const p = persons.find((x) => x.id === pid);
      if (p) await updatePersonSynced(tourneeId, { ...p, boiteId: bx.id });
    }
  }
  await enregistrerColonnesPlan(r.lignes);
  return r.nonPlaces;
}
