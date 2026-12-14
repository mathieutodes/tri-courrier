import { beforeEach, describe, expect, it } from 'vitest';
import { lireBrut, reinitialiserIndexedDB, tourneePrincipale } from '../db/testSupport';
import { addPerson, addRue, createTournee, getPersons, getRues, setTourneeActiveId } from '../db/database';
import { __resetPersonStoreForTests, ajoutRapideSynced } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { changerTournee } from '../db/tourneeStore';
import { __migrationTestHooks } from '../db/testHooks';
import {
  ajouterNomSaisi,
  ajouterNomsDetectes,
  allerA,
  brouillonVide,
  definirNombrePanneaux,
  renommerPanneau,
  versDestinataires,
  type Brouillon,
} from './modele';
import { __resetBrouillonsForTests, enregistrerBrouillon, lireBrouillon, supprimerBrouillon } from './stockageBrouillon';

/**
 * AJOUT RAPIDE : enregistrement par le moteur d'import existant, brouillons
 * isolés par tournée. IndexedDB simulé, données FICTIVES uniquement.
 */

let A = '';
let B = '';

function sur(r: { brouillon?: Brouillon; erreur?: string }): Brouillon {
  if (!r.brouillon) throw new Error(r.erreur);
  return r.brouillon;
}

function saisir(b: Brouillon, nom: string, prenom = '', extra: Partial<Brouillon['saisie']> = {}): Brouillon {
  return sur(ajouterNomSaisi({ ...b, saisie: { ...b.saisie, nom, prenom, ...extra } }));
}

/** Deux panneaux G1 / D2 à « 8 Rue Fictive » (rue absente de la tournée). */
function brouillonG1D2(tourneeId: string): Brouillon {
  let b: Brouillon = {
    ...brouillonVide(tourneeId),
    adresse: { adresse: '8 Rue Fictive', numeroRue: 8, rueId: null, rueNom: 'Rue Fictive', nouvelle: true },
  };
  b = sur(definirNombrePanneaux(b, 2));
  b = renommerPanneau(renommerPanneau(b, b.panneaux[0].id, 'G1'), b.panneaux[1].id, 'D2');
  return b;
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  __resetBrouillonsForTests();
  A = await tourneePrincipale();
  B = (await createTournee('Tournée 22')).id;
  await setTourneeActiveId(A);
  await changerTournee(A);
});

describe('Enregistrement de l’ajout rapide', () => {
  it('nouvelle adresse : rue créée UNE fois dans la tournée, destinataires ajoutés, autre tournée intacte', async () => {
    let b = brouillonG1D2(A);
    b = saisir(allerA(b, { panneauId: b.panneaux[0].id, colonne: 1 }), 'DUPONT', 'Jean');
    b = saisir(b, 'MARTIN');
    b = saisir(allerA(b, { panneauId: b.panneaux[1].id, colonne: 3 }), 'DURAND');
    const r = await ajoutRapideSynced(A, versDestinataires(b));
    expect(r).toMatchObject({ count: 3, ruesCreated: 1, enrichies: 0 });
    const rues = await getRues(A);
    expect(rues.map((x) => x.nom)).toEqual(['Rue Fictive']);
    const persons = await getPersons(A);
    // Ordre de lecture = ordre des identifiants (aléatoires) : comparaison triée.
    expect(persons.map((p) => [p.nom, p.panneau, p.colonne, p.numeroRue, p.rueId]).sort()).toEqual([
      ['DUPONT', 'G1', 1, 8, rues[0].id],
      ['DURAND', 'D2', 3, 8, rues[0].id],
      ['MARTIN', 'G1', 1, 8, rues[0].id],
    ]);
    expect(await getPersons(B)).toEqual([]);
    expect(await getRues(B)).toEqual([]);
    // Aucune boîte aux lettres créée automatiquement.
    expect(persons.every((p) => !p.boiteId)).toBe(true);
  });

  it('rue déjà existante (casse différente) : aucune rue en double', async () => {
    await addRue(A, 'rue fictive');
    let b = brouillonG1D2(A);
    b = saisir(b, 'PETIT');
    const r = await ajoutRapideSynced(A, versDestinataires(b));
    expect(r.ruesCreated).toBe(0);
    expect((await getRues(A)).length).toBe(1);
  });

  it('doublons : fiche existante enrichie (jamais écrasée), conflit d’emplacement signalé, aucune suppression', async () => {
    const existante = await addPerson(A, {
      nom: 'DUPONT', prenom: 'Jean', adresse: '8 Rue Fictive', numeroRue: null, rueId: null,
      colonne: 2, panneau: null, logement: null, reexpedition: false, remarque: 'Boîte au fond', boiteId: null,
    });
    const absente = await addPerson(A, {
      nom: 'ANCIEN', prenom: null, adresse: '8 Rue Fictive', numeroRue: null, rueId: null,
      colonne: 1, panneau: 'G1', logement: null, reexpedition: false, remarque: null,
    });
    let b = brouillonG1D2(A);
    b = saisir(allerA(b, { panneauId: b.panneaux[0].id, colonne: 3 }), 'dupont', 'jean', { logement: 'A12', reexpedition: true });
    b = saisir(b, 'MARTIN');
    // Photographies qui se chevauchent : MARTIN détecté une 2ᵉ fois au même endroit.
    b = sur(ajouterNomsDetectes(b, [{ nom: 'MARTIN', prenom: '', panneauId: b.panneaux[0].id, colonne: 3 }]));
    const r = await ajoutRapideSynced(A, versDestinataires(b));
    expect(r.count).toBe(1); // MARTIN, une seule fois
    expect(r.enrichies).toBe(1);
    expect(r.fusion.conflits.map((c) => c.type)).toEqual(['emplacement']);
    const persons = await getPersons(A);
    expect(persons).toHaveLength(3);
    const dupont = persons.find((p) => p.id === existante.id)!;
    // Colonne existante conservée (conflit), champs vides complétés, remarque conservée.
    expect(dupont).toMatchObject({ colonne: 2, panneau: 'G1', logement: 'A12', reexpedition: true, remarque: 'Boîte au fond' });
    expect(persons.some((p) => p.id === absente.id)).toBe(true);
  });

  it('atomique : une panne pendant l’enregistrement n’écrit RIEN (ni rue ni destinataire)', async () => {
    let b = brouillonG1D2(A);
    b = saisir(b, 'DUPONT');
    __migrationTestHooks.failDuringImport = true;
    await expect(ajoutRapideSynced(A, versDestinataires(b))).rejects.toThrow();
    delete __migrationTestHooks.failDuringImport;
    expect(await lireBrut('persons')).toEqual([]);
    expect(await lireBrut('rues')).toEqual([]);
  });

  it('tournée active changée entre-temps : refusé, rien écrit', async () => {
    let b = brouillonG1D2(A);
    b = saisir(b, 'DUPONT');
    await changerTournee(B);
    await expect(ajoutRapideSynced(A, versDestinataires(b))).rejects.toMatchObject({ code: 'tournee-changee' });
    expect(await lireBrut('persons')).toEqual([]);
  });
});

describe('Brouillons', () => {
  it('sauvegardés, repris, isolés par tournée, supprimés explicitement', async () => {
    let a = brouillonG1D2(A);
    a = saisir(a, 'DUPONT');
    a = { ...a, etape: 3, saisie: { ...a.saisie, nom: 'MART' } };
    await enregistrerBrouillon(a);
    await enregistrerBrouillon({ ...brouillonVide(B), etape: 2 });
    const repris = await lireBrouillon(A);
    expect(repris).toMatchObject({ tourneeId: A, etape: 3, saisie: { nom: 'MART' }, entrees: [{ nom: 'DUPONT' }] });
    expect((await lireBrouillon(B))?.entrees).toEqual([]);
    await supprimerBrouillon(A);
    expect(await lireBrouillon(A)).toBeNull();
    expect(await lireBrouillon(B)).not.toBeNull();
  });

  it('aucune image dans le brouillon enregistré (texte uniquement)', async () => {
    const a = saisir(brouillonG1D2(A), 'DUPONT');
    await enregistrerBrouillon(a);
    const brut = JSON.stringify(await lireBrouillon(A));
    expect(brut).not.toMatch(/data:image|blob:/);
  });
});
