import { beforeEach, describe, expect, it } from 'vitest';
import { openDB } from 'idb';
import {
  personneBrute,
  reinitialiserIndexedDB,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from './testSupport';
import {
  addPerson,
  createTournee,
  deleteTourneeVerifiee,
  getPersons,
  getRues,
  listTournees,
  lireToutesLesDonnees,
  nomsRestauration,
  restaurerACote,
  updatePerson,
} from './database';
import { empreinteDonnees, empreinteTournee } from './empreintes';
import { BACKUP_DB_NAME, listerCopiesSecurite, listerSauvegardes } from './backupStore';
import { __migrationTestHooks } from './testHooks';
import { analyserSauvegarde, genererSauvegardeComplete } from '../services/sauvegardeComplete';
import {
  __resetSauvegardeSessionForTests,
  creerCopieAvantSuppression,
  empreintesAttendues,
  enregistrerExportTournee,
  verifierPrerequisSuppression,
} from '../services/sauvegardeSession';
import { __resetPersonStoreForTests } from './personStore';
import { __resetRueStoreForTests } from './rueStore';
import { chargerTournees, getEtatTournees, supprimerTournee } from './tourneeStore';
import type { Tournee } from '../types/tournee';

/**
 * Suppression sécurisée (copie locale vérifiée, empreintes revérifiées dans
 * la transaction de suppression) et restauration « à côté ».
 * Données FICTIVES : A « Tournée principale » (DUPONT), B « Tournée 22 » (DURAND).
 */

let A = '';
let B = '';
let tB: Tournee;

const NOUVEAU = {
  nom: 'NOUVEAU',
  prenom: null,
  adresse: '9 Rue Alpha',
  numeroRue: null,
  rueId: null,
  colonne: 1,
  panneau: null,
  logement: null,
  reexpedition: false,
  remarque: null,
};

async function preuveExport(t: Tournee) {
  const [rues, persons] = await Promise.all([getRues(t.id), getPersons(t.id)]);
  enregistrerExportTournee(t.id, empreinteTournee(t, rues, persons));
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  __resetSauvegardeSessionForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  A = await tourneePrincipale();
  tB = await createTournee('Tournée 22');
  B = tB.id;
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedRueV3(B, 'rb', 'Rue Bravo');
  await seedPersonV3(A, personneBrute('a1', 'DUPONT', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3 }));
  await seedPersonV3(
    B,
    personneBrute('b1', 'DURAND', {
      adresse: '8 Rue Bravo',
      rueId: 'rb',
      numeroRue: 8,
      colonne: null,
      panneau: 2,
      logement: 'A12',
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
      remarque: 'Ligne 1\nLigne 2',
    }),
  );
  await chargerTournees();
});

describe('Copie de sécurité préalable : réellement conservée et récupérable', () => {
  it('enregistrée dans la base séparée, relue, complète et analysable', async () => {
    await creerCopieAvantSuppression(tB);
    const db = await openDB(BACKUP_DB_NAME);
    const brutes = await db.getAll('copies');
    db.close();
    expect(brutes).toHaveLength(1);
    const analyse = analyserSauvegarde(brutes[0].json);
    expect(analyse.ok).toBe(true);
    expect(analyse.donnees).toEqual({ ...(await lireToutesLesDonnees()), boites: [] });
    expect((await verifierPrerequisSuppression(tB)).copieOk).toBe(true);
  });

  it('échec de relecture de la copie : erreur, aucune preuve enregistrée', async () => {
    __migrationTestHooks.corruptBackupReadback = true;
    await expect(creerCopieAvantSuppression(tB)).rejects.toThrow(/relecture de la copie/);
    delete __migrationTestHooks.corruptBackupReadback;
    expect((await verifierPrerequisSuppression(tB)).copieOk).toBe(false);
    expect(empreintesAttendues(B)).toBeNull();
  });

  it('cycle complet : tournée supprimée puis récupérée depuis la copie locale (restauration à côté)', async () => {
    await creerCopieAvantSuppression(tB);
    await preuveExport(tB);
    await supprimerTournee(B, 'Tournée 22', empreintesAttendues(B)!);
    expect((await listTournees()).map((t) => t.nom)).toEqual(['Tournée principale']);

    const [copie] = await listerCopiesSecurite();
    const analyse = analyserSauvegarde(copie.json);
    const date = new Date(2027, 2, 5);
    const restaurees = await restaurerACote(
      { ...analyse.donnees!, tournees: analyse.donnees!.tournees.filter((t) => t.id === B), rues: analyse.donnees!.rues.filter((r) => r.tourneeId === B), destinataires: analyse.donnees!.destinataires.filter((p) => p.tourneeId === B) },
      date,
    );
    expect(restaurees.map((t) => t.nom)).toEqual(['Tournée 22 (Restaurée le 05/03/2027)']);
    const [durand] = await getPersons(restaurees[0].id);
    expect(durand).toMatchObject({
      nom: 'DURAND',
      panneau: 2,
      logement: 'A12',
      reexpeditionDebut: '2027-01-01',
      remarque: 'Ligne 1\nLigne 2',
    });
  });

  it('la mise à niveau du stockage de sauvegarde conserve les copies d’avant migration', async () => {
    expect(await listerSauvegardes()).toHaveLength(1); // copie de la migration v3
    await creerCopieAvantSuppression(tB);
    expect(await listerSauvegardes()).toHaveLength(1);
    expect(await listerCopiesSecurite()).toHaveLength(1);
  });
});

describe('Suppression : empreintes revérifiées DANS la transaction', () => {
  it('modification survenue entre la vérification et la suppression : refus, rien supprimé', async () => {
    await creerCopieAvantSuppression(tB);
    await preuveExport(tB);
    expect(await verifierPrerequisSuppression(tB)).toEqual({ copieOk: true, exportOk: true });
    const attendu = empreintesAttendues(B)!;

    await addPerson(A, NOUVEAU); // écriture concurrente (autre écran, autre onglet…)

    await expect(supprimerTournee(B, 'Tournée 22', attendu)).rejects.toMatchObject({ code: 'donnees-modifiees' });
    expect((await listTournees()).map((t) => t.id).sort()).toEqual([A, B].sort());
    expect(await getPersons(B)).toHaveLength(1);
  });

  it('tournée modifiée depuis son export : refus', async () => {
    const [durand] = await getPersons(B);
    await preuveExport(tB);
    await updatePerson(B, { ...durand, remarque: 'Changée' });
    await creerCopieAvantSuppression(tB); // copie à jour, export périmé
    const attendu = empreintesAttendues(B)!;
    await expect(deleteTourneeVerifiee(B, 'Tournée 22', attendu)).rejects.toMatchObject({
      code: 'donnees-modifiees',
    });
    expect(await getPersons(B)).toHaveLength(1);
  });

  it('empreintes exactes : suppression de la seule tournée visée', async () => {
    const d = await lireToutesLesDonnees();
    const attendu = {
      base: empreinteDonnees(d),
      tournee: empreinteTournee(tB, await getRues(B), await getPersons(B)),
    };
    expect(await deleteTourneeVerifiee(B, 'Tournée 22', attendu)).toEqual({ destinataires: 1, rues: 1 });
    expect((await lireToutesLesDonnees()).destinataires.map((p) => p.id)).toEqual(['a1']);
  });

  it('suppression de la tournée active : bascule préalable vers une autre tournée', async () => {
    await import('./tourneeStore').then((m) => m.changerTournee(B));
    await creerCopieAvantSuppression(tB);
    await preuveExport(tB);
    await supprimerTournee(B, 'Tournée 22', empreintesAttendues(B)!);
    expect(getEtatTournees().activeId).toBe(A);
  });
});

describe('Restauration « à côté »', () => {
  const DATE = new Date(2027, 2, 5, 10, 0);

  it('nouvelles tournées suffixées, nouveaux UUID, relations reconstruites, autres informations intactes', async () => {
    const sauvegarde = analyserSauvegarde((await genererSauvegardeComplete()).json).donnees!;
    const avant = await lireToutesLesDonnees();

    const restaurees = await restaurerACote(sauvegarde, DATE);

    expect(restaurees.map((t) => t.nom).sort()).toEqual([
      'Tournée 22 (Restaurée le 05/03/2027)',
      'Tournée principale (Restaurée le 05/03/2027)',
    ]);
    const apres = await lireToutesLesDonnees();
    const anciensIds = new Set([...avant.tournees, ...avant.rues, ...avant.destinataires].map((x) => x.id));
    const nouveaux = apres.destinataires.filter((p) => !anciensIds.has(p.id));
    expect(nouveaux).toHaveLength(2);
    for (const p of nouveaux) {
      const origine = sauvegarde.destinataires.find((o) => o.nom === p.nom)!;
      expect(p.id).not.toBe(origine.id);
      expect(anciensIds.has(p.tourneeId)).toBe(false);
      // Relation reconstruite : la rue est la NOUVELLE rue de même nom, dans la même nouvelle tournée.
      const rue = apres.rues.find((r) => r.id === p.rueId)!;
      expect(rue.tourneeId).toBe(p.tourneeId);
      expect(rue.nom).toBe(sauvegarde.rues.find((r) => r.id === origine.rueId)!.nom);
      const { id: _a, tourneeId: _b, rueId: _c, ...reste } = p;
      const { id: _d, tourneeId: _e, rueId: _f, ...resteOrigine } = origine;
      expect(reste).toEqual(resteOrigine);
    }
    // L'existant est strictement inchangé.
    expect(apres.tournees.filter((t) => anciensIds.has(t.id))).toEqual(avant.tournees);
    expect(apres.destinataires.filter((p) => anciensIds.has(p.id))).toEqual(avant.destinataires);
    expect(apres.rues.filter((r) => anciensIds.has(r.id))).toEqual(avant.rues);
  });

  it('conflits de noms : suffixe numéroté, unicité garantie ; nom long raccourci à 60 caractères', async () => {
    const sauvegarde = analyserSauvegarde((await genererSauvegardeComplete()).json).donnees!;
    await restaurerACote(sauvegarde, DATE);
    const seconde = await restaurerACote(sauvegarde, DATE);
    expect(seconde.map((t) => t.nom).sort()).toEqual([
      'Tournée 22 (Restaurée le 05/03/2027, 2)',
      'Tournée principale (Restaurée le 05/03/2027, 2)',
    ]);

    const long = 'Secteur avec un nom vraiment très long pour le test X';
    const noms = nomsRestauration([{ id: 'x', nom: long }], [], DATE);
    expect(noms.get('x')!.length).toBeLessThanOrEqual(60);
    expect(noms.get('x')).toMatch(/…\s\(Restaurée le 05\/03\/2027\)$/);
  });

  it('référence de rue déjà introuvable : retirée (jamais rattachée à une rue d’une autre tournée)', async () => {
    await seedPersonV3(A, personneBrute('a2', 'ORPHELIN', { rueId: 'rue-disparue' }));
    const analyse = analyserSauvegarde((await genererSauvegardeComplete()).json);
    expect(analyse.ok).toBe(true);
    expect(analyse.avertissements).toEqual([expect.stringMatching(/ORPHELIN.*rue référencée introuvable/)]);
    const restaurees = await restaurerACote(analyse.donnees!, DATE);
    const t = restaurees.find((r) => r.nomOrigine === 'Tournée principale')!;
    expect((await getPersons(t.id)).find((p) => p.nom === 'ORPHELIN')?.rueId).toBeNull();
  });

  it('une base incohérente ne peut pas produire de sauvegarde (relation entre deux tournées)', async () => {
    await seedPersonV3(A, personneBrute('a3', 'CROISE', { rueId: 'rb' })); // rue de B
    await expect(genererSauvegardeComplete()).rejects.toThrow(/rue d’une autre tournée/);
  });

  it('panne pendant la restauration : annulation complète', async () => {
    const sauvegarde = analyserSauvegarde((await genererSauvegardeComplete()).json).donnees!;
    const avant = await lireToutesLesDonnees();
    __migrationTestHooks.failDuringRestore = true;
    await expect(restaurerACote(sauvegarde, DATE)).rejects.toThrow('Panne simulée');
    delete __migrationTestHooks.failDuringRestore;
    expect(await lireToutesLesDonnees()).toEqual(avant);
  });

  it('jamais de remplacement : les identifiants d’origine ne sont jamais réutilisés', async () => {
    const sauvegarde = analyserSauvegarde((await genererSauvegardeComplete()).json).donnees!;
    await restaurerACote(sauvegarde, DATE);
    const ids = (await lireToutesLesDonnees()).destinataires.map((p) => p.id);
    expect(ids.filter((id) => id === 'a1' || id === 'b1')).toHaveLength(2); // seulement les originaux
    expect(new Set(ids).size).toBe(ids.length);
  });
});
