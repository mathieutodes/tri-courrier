import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { reinitialiserIndexedDB, tourneePrincipale } from '../db/testSupport';
import { addPerson, createTournee, getPersons, listTournees, updatePerson } from '../db/database';
import { listerCopiesSecurite } from '../db/backupStore';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { MoteurSync } from './moteur';
import { depotIndexedDB, metaIndexedDB } from './adaptateursIndexedDB';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
import { Telephone, TransportPglite, uuid } from './test/simulation';
import type { PersonInput } from '../types/person';

/**
 * Bout en bout : un téléphone sur la VRAIE base IndexedDB de l'application
 * (fake-indexeddb) synchronisé, via le vrai SQL (PGlite), avec un second
 * téléphone simulé. Données fictives.
 */

let s: ServeurPglite;

function fiche(nom: string, extra: Partial<PersonInput> = {}): PersonInput {
  return {
    nom,
    prenom: null,
    adresse: '1 Rue Test',
    numeroRue: null,
    rueId: null,
    colonne: 2,
    panneau: null,
    logement: null,
    reexpedition: false,
    remarque: null,
    ...extra,
  };
}

async function telephoneReel(): Promise<{ moteur: MoteurSync; reseau: TransportPglite }> {
  const reseau = new TransportPglite(s, uuid('a'));
  expect(await reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
  return { moteur: new MoteurSync({ serveur: reseau, depot: depotIndexedDB, meta: metaIndexedDB }), reseau };
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  reinitialiserIndexedDB();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
});

describe('Téléphone réel (IndexedDB de l’application)', () => {
  it('première liaison : la tournée existante reste locale ; une tournée créée ensuite est partagée', async () => {
    const principale = await tourneePrincipale();
    await addPerson(principale, fiche('LOCAL'));
    const { moteur, reseau } = await telephoneReel();
    await moteur.synchroniser();
    expect(reseau.appelsEnvoi).toBe(0);

    const t21 = await createTournee('Tournée 21');
    await addPerson(t21.id, fiche('PARTAGE', { reexpedition: true, reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30' }));
    await moteur.synchroniser();
    expect(moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    expect(await s.admin('select nom, reexpedition_fin::text as fin from tri.destinataires')).toEqual([{ nom: 'PARTAGE', fin: '2027-06-30' }]);
  });

  it('modifications d’un autre téléphone appliquées dans IndexedDB, cloisonnement contrôlé', async () => {
    await tourneePrincipale();
    const { moteur } = await telephoneReel();
    await moteur.synchroniser();
    const t21 = await createTournee('Tournée 21');
    const p = await addPerson(t21.id, fiche('DUPONT'));
    await moteur.synchroniser();

    const autre = new Telephone(s, uuid('a'));
    expect(await autre.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
    await autre.sync();
    autre.depot.modifier(p.id, { remarque: 'Depuis l’autre téléphone' });
    autre.depot.ajouter(uuid('d'), t21.id, { nom: 'NOUVEAU' });
    await autre.sync();

    await moteur.synchroniser();
    const persons = await getPersons(t21.id);
    expect(persons.map((x) => x.nom).sort()).toEqual(['DUPONT', 'NOUVEAU']);
    expect(persons.find((x) => x.id === p.id)?.remarque).toBe('Depuis l’autre téléphone');
  });

  it('modification locale non envoyée jamais écrasée par une réception', async () => {
    await tourneePrincipale();
    const { moteur, reseau } = await telephoneReel();
    await moteur.synchroniser();
    const t21 = await createTournee('Tournée 21');
    const p = await addPerson(t21.id, fiche('DUPONT', { remarque: 'Origine' }));
    await moteur.synchroniser();

    const autre = new Telephone(s, uuid('a'));
    await autre.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await autre.sync();
    autre.depot.modifier(p.id, { colonne: 9 });
    await autre.sync();

    reseau.horsLigne = true;
    await updatePerson(t21.id, { ...p, remarque: 'Saisie locale' });
    await moteur.synchroniser(); // hors connexion : rien ne part, rien n'est perdu
    reseau.horsLigne = false;
    await moteur.synchroniser();
    const [apres] = await getPersons(t21.id);
    expect(apres).toMatchObject({ remarque: 'Saisie locale', colonne: 9 });
  });

  it('suppressions massives reçues : copie de sécurité vérifiée dans le stockage séparé avant application', async () => {
    await tourneePrincipale();
    const { moteur } = await telephoneReel();
    await moteur.synchroniser();
    const t21 = await createTournee('Tournée 21');
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push((await addPerson(t21.id, fiche(`F${i}`))).id);
    await moteur.synchroniser();

    const autre = new Telephone(s, uuid('a'));
    await autre.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await autre.sync();
    for (const id of ids.slice(0, 22)) autre.depot.supprimer(id);
    await autre.sync();
    await autre.moteur.confirmerSuppressionMassive(t21.id);

    await moteur.synchroniser();
    expect(await getPersons(t21.id)).toHaveLength(3);
    const [copie] = await listerCopiesSecurite();
    expect(copie).toMatchObject({ type: 'avant-synchronisation', resume: { destinataires: 25 } });
  });

  it('tournée partagée supprimée ailleurs : la tournée locale non partagée subsiste', async () => {
    await tourneePrincipale();
    const { moteur } = await telephoneReel();
    await moteur.synchroniser();
    const t21 = await createTournee('Tournée 21');
    await moteur.synchroniser();
    const autre = new Telephone(s, uuid('a'));
    await autre.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await autre.sync();
    autre.depot.supprimerTournee(t21.id);
    await autre.sync();
    await moteur.synchroniser();
    expect((await listTournees()).map((t) => t.nom)).toEqual(['Tournée principale']);
  });
});
