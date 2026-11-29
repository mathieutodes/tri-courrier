import { beforeEach, describe, expect, it } from 'vitest';
import {
  personneBrute,
  redemarrerApplication,
  reinitialiserIndexedDB,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from './testSupport';
import { createTournee, getTourneeActiveId, setTourneeActiveId } from './database';
import {
  __resetPersonStoreForTests,
  getEtatPersons,
  refreshPersons,
  subscribePersons,
} from './personStore';
import { __resetRueStoreForTests, getRuesSnapshot, getRuesTourneeId, refreshRues, subscribeRues } from './rueStore';
import {
  changerTournee,
  chargerTournees,
  creerTournee,
  getEtatTournees,
  renommerTournee,
  subscribeTournees,
} from './tourneeStore';

/**
 * Store des tournées : mémorisation, changements rapides, opérations
 * asynchrones en cours, et AUCUN mélange de données entre tournées à
 * quelque instant que ce soit. Données fictives, fake-indexeddb.
 */

let A = '';
let B = '';
let C = '';

function reinitStores() {
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  reinitStores();
  A = await tourneePrincipale();
  B = (await createTournee('Tournée B')).id;
  C = (await createTournee('Tournée C')).id;
  await setTourneeActiveId(A);
  await seedPersonV3(A, personneBrute('pa', 'ALPHA'));
  await seedPersonV3(B, personneBrute('pb', 'BRAVO'));
  await seedPersonV3(C, personneBrute('pc', 'CHARLIE'));
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedRueV3(B, 'rb', 'Rue Bravo');
});

/** Tournée de chaque fiche fictive (identifiant -> tournée). */
const proprietaire = () => ({ pa: A, pb: B, pc: C }) as Record<string, string>;

/**
 * Observe CHAQUE notification des trois stores et vérifie qu'à aucun moment
 * des destinataires ou des rues d'une tournée ne sont exposés alors qu'une
 * autre tournée est active.
 */
function surveillerCoherence(): { violations: string[]; arreter: () => void } {
  const violations: string[] = [];
  const verifier = (source: string) => {
    const active = getEtatTournees().activeId;
    const persons = getEtatPersons();
    if (persons.statut === 'pret') {
      if (persons.tourneeId !== active) violations.push(`${source}: cache ${persons.tourneeId} ≠ active ${active}`);
      for (const p of persons.persons) {
        if (proprietaire()[p.id] !== active) violations.push(`${source}: ${p.nom} affiché sous ${active}`);
      }
    }
    if (getRuesTourneeId() !== null && getRuesTourneeId() !== active) {
      violations.push(`${source}: rues de ${getRuesTourneeId()} sous ${active}`);
    }
  };
  const desabonnements = [
    subscribeTournees(() => verifier('tournees')),
    subscribePersons(() => verifier('persons')),
    subscribeRues(() => verifier('rues')),
  ];
  return { violations, arreter: () => desabonnements.forEach((d) => d()) };
}

describe('Tournée active mémorisée', () => {
  it('au démarrage : la tournée mémorisée, sinon la première par ordre alphabétique', async () => {
    await chargerTournees();
    expect(getEtatTournees().activeId).toBe(A);

    await setTourneeActiveId(C);
    redemarrerApplication();
    await chargerTournees();
    expect(getEtatTournees().activeId).toBe(C);
  });

  it('le choix survit à la fermeture de l’application', async () => {
    await refreshPersons();
    await changerTournee(B);
    expect(await getTourneeActiveId()).toBe(B);

    redemarrerApplication();
    reinitStores();
    await refreshPersons();
    expect(getEtatTournees().activeId).toBe(B);
    expect(getEtatPersons().persons.map((p) => p.nom)).toEqual(['BRAVO']);
  });
});

describe('Changement de tournée', () => {
  it('données de la nouvelle tournée chargées immédiatement, ancienne jamais visible sous le nouveau nom', async () => {
    await Promise.all([refreshPersons(), refreshRues()]);
    const suivi = surveillerCoherence();

    await changerTournee(B);

    suivi.arreter();
    expect(suivi.violations).toEqual([]);
    expect(getEtatPersons()).toMatchObject({ tourneeId: B, statut: 'pret' });
    expect(getEtatPersons().persons.map((p) => p.nom)).toEqual(['BRAVO']);
    expect(getRuesSnapshot().map((r) => r.nom)).toEqual(['Rue Bravo']);
  });

  it('le cache est vidé AVANT que la nouvelle tournée ne devienne active', async () => {
    await refreshPersons();
    const vuAuMomentDuChangement: unknown[] = [];
    const stop = subscribeTournees(() => {
      vuAuMomentDuChangement.push({ ...getEtatPersons(), active: getEtatTournees().activeId });
    });
    const promesse = changerTournee(B);
    stop();
    expect(vuAuMomentDuChangement[0]).toMatchObject({ active: B, statut: 'chargement', persons: [] });
    await promesse;
  });

  it('changements rapides successifs : état final cohérent sur la dernière tournée choisie', async () => {
    await Promise.all([refreshPersons(), refreshRues()]);
    const suivi = surveillerCoherence();

    const p1 = changerTournee(B);
    const p2 = changerTournee(C);
    const p3 = changerTournee(B);
    await Promise.all([p1, p2, p3]);
    await Promise.all([refreshPersons(), refreshRues()]);

    suivi.arreter();
    expect(suivi.violations).toEqual([]);
    expect(getEtatTournees().activeId).toBe(B);
    expect(getEtatPersons()).toMatchObject({ tourneeId: B, statut: 'pret' });
    expect(getEtatPersons().persons.map((p) => p.nom)).toEqual(['BRAVO']);
    expect(await getTourneeActiveId()).toBe(B);
  });

  it('chargement en cours au moment du changement : son résultat obsolète n’est jamais affiché', async () => {
    await chargerTournees();
    const suivi = surveillerCoherence();

    const chargementDeA = refreshPersons(); // pas encore terminé
    await changerTournee(C);
    await chargementDeA;

    suivi.arreter();
    expect(suivi.violations).toEqual([]);
    expect(getEtatPersons().persons.map((p) => p.nom)).toEqual(['CHARLIE']);
  });

  it('tournée inexistante refusée, tournée active inchangée', async () => {
    await chargerTournees();
    await expect(changerTournee('inconnue')).rejects.toMatchObject({ code: 'tournee-introuvable' });
    expect(getEtatTournees().activeId).toBe(A);
  });
});

describe('Création et renommage', () => {
  it('la liste est mise à jour ; l’active reste la même', async () => {
    await chargerTournees();
    await creerTournee('Secteur Nord');
    expect(getEtatTournees().tournees.map((t) => t.nom)).toContain('Secteur Nord');
    await renommerTournee(A, 'Tournée 21');
    expect(getEtatTournees().tournees.find((t) => t.id === A)?.nom).toBe('Tournée 21');
    expect(getEtatTournees().activeId).toBe(A);
  });
});

describe('Liste des tournées périmée', () => {
  it('une tournée créée ailleurs (autre onglet) est retrouvée au moment du changement', async () => {
    await chargerTournees();
    const ailleurs = await createTournee('Créée ailleurs'); // sans passer par le store
    expect(getEtatTournees().tournees.some((t) => t.id === ailleurs.id)).toBe(false);

    await changerTournee(ailleurs.id);
    expect(getEtatTournees().activeId).toBe(ailleurs.id);
  });
});
