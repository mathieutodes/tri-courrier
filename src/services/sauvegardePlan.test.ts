import { beforeEach, describe, expect, it } from 'vitest';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, tourneePrincipale } from '../db/testSupport';
import { getPersons, type DonneesCompletes } from '../db/database';
import { enregistrerBoite, enregistrerColonnesPlan, lireToutesLesColonnesPlan, nouvelleBoite } from '../db/boiteStore';
import { restaurerACoteSynced, restaurerSauvegarde } from '../db/tourneeStore';
import { nouvelleColonnePlan, type PlanColonne } from '../plan/modele';
import { analyserSauvegarde, genererSauvegardeComplete, serialiserSauvegarde } from './sauvegardeComplete';

/** Sauvegarde complète et restauration du PLAN DES BOÎTES (données FICTIVES). */

const ADR = '37 Rue Fictive';
let A = '';
let B1 = '';
let colonne: PlanColonne;

beforeEach(async () => {
  reinitialiserIndexedDB();
  A = await tourneePrincipale();
  B1 = (await enregistrerBoite(nouvelleBoite(A, { adresse: ADR, panneau: 1, colonne: 2 }))).id;
  await seedPersonV3(A, { ...personneBrute('p1', 'MARTIN', { adresse: ADR, colonne: 2, panneau: 1 }), boiteId: B1 } as never);
  await seedPersonV3(A, personneBrute('p2', 'PETIT', { adresse: ADR, colonne: 2, panneau: 1 }));
  colonne = { ...nouvelleColonnePlan(A, ADR, 1, 2, 4, 'Hall A'), emplacements: ['implicite:p2', null, B1, null] };
  await enregistrerColonnesPlan([colonne, nouvelleColonnePlan(A, ADR, 1, 3, 0)]);
});

async function sauvegarde(): Promise<DonneesCompletes> {
  const s = await genererSauvegardeComplete();
  const a = analyserSauvegarde(s.json);
  expect(a.ok).toBe(true);
  return a.donnees as DonneesCompletes;
}

describe('Sauvegarde complète : plan des boîtes', () => {
  it('incluse et vérifiée (colonne retirée du plan non sauvegardée)', async () => {
    const d = await sauvegarde();
    expect(d.planColonnes).toEqual([colonne]);
  });

  it('fichier modifié refusé ; ancienne sauvegarde sans plan toujours acceptée, sans plan créé', async () => {
    const json = JSON.parse((await genererSauvegardeComplete()).json);
    json.planColonnes[0].emplacements = [null, null, null, null];
    expect(analyserSauvegarde(JSON.stringify(json)).erreurs.join(' ')).toMatch(/Empreinte du plan/);
    const ancienne = JSON.parse(serialiserSauvegarde({ tournees: [{ id: 'T9', nom: 'Ancienne', creeLe: '2026-01-01T00:00:00.000Z' }], rues: [], destinataires: [] }));
    expect(ancienne.planColonnes).toBeUndefined();
    const a = analyserSauvegarde(JSON.stringify(ancienne));
    expect(a.ok).toBe(true);
    expect(a.donnees?.planColonnes).toBeUndefined();
  });

  it('données invalides refusées', async () => {
    const json = JSON.parse((await genererSauvegardeComplete()).json);
    json.planColonnes[0].colonne = 17;
    expect(analyserSauvegarde(JSON.stringify(json)).erreurs.join(' ')).toMatch(/colonne invalide/);
  });

  it('restauration sur base vierge : positions et clés identiques', async () => {
    const d = await sauvegarde();
    reinitialiserIndexedDB();
    await tourneePrincipale();
    await restaurerSauvegarde(d);
    expect(await lireToutesLesColonnesPlan()).toEqual([colonne]);
  });

  it('restauration à côté : plan rattaché aux nouvelles boîtes et destinataires, existant intact', async () => {
    const d = await sauvegarde();
    const [restauree] = await restaurerACoteSynced(d);
    const plans = await lireToutesLesColonnesPlan();
    expect(plans.find((l) => l.id === colonne.id)).toEqual(colonne);
    const nouvelle = plans.find((l) => l.tourneeId === restauree.id) as PlanColonne;
    const personnes = await getPersons(restauree.id);
    const petit = personnes.find((p) => p.nom === 'PETIT');
    const martin = personnes.find((p) => p.nom === 'MARTIN');
    expect(nouvelle.emplacements).toEqual([`implicite:${petit?.id}`, null, martin?.boiteId, null]);
    expect(nouvelle.id).not.toBe(colonne.id);
  });
});
