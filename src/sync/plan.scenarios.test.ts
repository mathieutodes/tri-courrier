import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deplacer, nouvelleColonnePlan, type PlanColonne } from '../plan/modele';
import type { PageChangements } from './contrats';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
import { Telephone, uuid } from './test/simulation';

/**
 * PLAN DES BOÎTES : moteur de synchronisation réel, serveur = vrai schéma SQL
 * (PostgreSQL en mémoire). Données fictives uniquement.
 */

let s: ServeurPglite;
let A: Telephone;
let B: Telephone;
let T1 = '';
const ADR = '37 Rue Fictive';

async function nouveauTelephone(): Promise<Telephone> {
  const t = new Telephone(s, uuid('a'));
  expect(await t.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
  return t;
}

const colonnes = (t: Telephone) => t.depot.donnees.planColonnes ?? [];
const colonne = (t: Telephone, id: string) => colonnes(t).find((c) => c.id === id);
function ecrire(t: Telephone, c: PlanColonne) {
  t.depot.donnees.planColonnes = [...colonnes(t).filter((x) => x.id !== c.id), c];
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  A = await nouveauTelephone();
  B = await nouveauTelephone();
  await A.sync();
  await B.sync();
  T1 = uuid('b');
  A.depot.ajouterTournee(T1, 'Tournée 27');
  await A.sync();
  await B.sync();
});

describe('Plan des boîtes : synchronisation', () => {
  it('16 colonnes × 5 créées hors connexion : toutes reçues à l’identique (80 emplacements)', async () => {
    A.reseau.horsLigne = true;
    for (let c = 1; c <= 16; c++) ecrire(A, nouvelleColonnePlan(T1, ADR, 1, c, 5, 'Hall'));
    await A.sync().catch(() => undefined);
    A.reseau.horsLigne = false;
    await A.sync();
    await B.sync();
    expect(colonnes(B)).toHaveLength(16);
    expect(colonnes(B).reduce((n, c) => n + c.emplacements.length, 0)).toBe(80);
    expect(colonnes(B).every((c) => c.designation === 'Hall' && c.panneau === 1)).toBe(true);
  });

  it('déplacement hors connexion : jamais perdu, ordre complet transmis', async () => {
    const c = { ...nouvelleColonnePlan(T1, ADR, null, 3, 5), emplacements: ['MARTIN', 'DUPONT', 'PETIT', 'ROBERT', 'DURAND'] };
    ecrire(A, c);
    await A.sync();
    await B.sync();
    A.reseau.horsLigne = true;
    ecrire(A, { ...c, emplacements: deplacer(c.emplacements, 1, 3) });
    await A.sync().catch(() => undefined);
    A.redemarrer(); // application relancée avant le retour du réseau
    A.reseau.horsLigne = false;
    await A.sync();
    await B.sync();
    expect(colonne(B, c.id)?.emplacements).toEqual(['MARTIN', 'PETIT', 'ROBERT', 'DUPONT', 'DURAND']);
  });

  it('même colonne réordonnée sur deux téléphones : les deux convergent vers UN ordre complet, l’autre est conservé', async () => {
    const c = { ...nouvelleColonnePlan(T1, ADR, null, 1, 3), emplacements: ['A', 'B', 'C'] };
    ecrire(A, c);
    await A.sync();
    await B.sync();
    ecrire(A, { ...c, emplacements: ['B', 'A', 'C'] });
    ecrire(B, { ...c, emplacements: ['A', 'C', 'B'] });
    await A.sync();
    await B.sync();
    await A.sync();
    expect(colonne(A, c.id)?.emplacements).toEqual(['A', 'C', 'B']);
    expect(colonne(B, c.id)?.emplacements).toEqual(['A', 'C', 'B']);
    const historique = await A.moteur.historiqueConflits();
    expect(historique).toContainEqual(expect.objectContaining({ table: 'plan_colonnes', valeurEcartee: { emplacements: ['B', 'A', 'C'] } }));
  });

  it('colonnes différentes modifiées en même temps : aucune interférence', async () => {
    const c1 = { ...nouvelleColonnePlan(T1, ADR, null, 1, 2), emplacements: ['A', 'B'] };
    const c2 = { ...nouvelleColonnePlan(T1, ADR, null, 2, 2), emplacements: ['C', 'D'] };
    ecrire(A, c1);
    ecrire(A, c2);
    await A.sync();
    await B.sync();
    ecrire(A, { ...c1, emplacements: ['B', 'A'] });
    ecrire(B, { ...c2, emplacements: ['D', 'C'] });
    await A.sync();
    await B.sync();
    await A.sync();
    for (const t of [A, B]) {
      expect(colonne(t, c1.id)?.emplacements).toEqual(['B', 'A']);
      expect(colonne(t, c2.id)?.emplacements).toEqual(['D', 'C']);
    }
    expect(A.moteur.etat.conflitsNonLus).toBe(0);
  });

  it('mise à jour depuis une version sans plan : relecture complète unique, plans déjà créés récupérés', async () => {
    // B tourne encore l'ancienne version (lecture v3, sans plan).
    const v4 = B.reseau.changementsDepuis.bind(B.reseau);
    B.reseau.changementsDepuis = (curseur: number, limite: number, perimetre: string) =>
      (B.reseau as unknown as { rpc: <T>(f: string, a: unknown[]) => Promise<T> }).rpc<PageChangements>('changements_depuis_v3', [
        curseur,
        limite,
        perimetre,
      ]);
    const c = { ...nouvelleColonnePlan(T1, ADR, null, 1, 2), emplacements: ['A', null] };
    ecrire(A, c);
    await A.sync();
    await B.sync();
    expect(colonnes(B)).toEqual([]);
    const etat = await B.meta.charger();
    delete etat.lecturePlans; // état enregistré par l'ancienne version
    await B.meta.enregistrer(etat);
    B.reseau.changementsDepuis = v4;
    B.redemarrer();
    await B.sync();
    expect(colonne(B, c.id)?.emplacements).toEqual(['A', null]);
    expect((await B.meta.charger()).lecturePlans).toBe(true);
    expect(B.depot.donnees.tournees.map((t) => t.nom)).toEqual(['Tournée 27']);
  });
});
