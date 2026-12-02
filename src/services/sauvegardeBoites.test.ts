import { beforeEach, describe, expect, it } from 'vitest';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, seedRueV3, tourneePrincipale } from '../db/testSupport';
import { getPersons, listTournees, type DonneesCompletes } from '../db/database';
import { enregistrerBoite, lireToutesLesBoites, nouvelleBoite } from '../db/boiteStore';
import { restaurerACoteSynced, restaurerSauvegarde } from '../db/tourneeStore';
import { analyserSauvegarde, genererSauvegardeComplete, serialiserSauvegarde } from './sauvegardeComplete';

/** Sauvegarde complète et restauration des boîtes aux lettres (données FICTIVES). */

let A = '';
let B1 = '';

beforeEach(async () => {
  reinitialiserIndexedDB();
  A = await tourneePrincipale();
  await seedRueV3(A, 'rue-a', 'Rue des Lilas');
  // Deux occupants d'une même boîte, une boîte vide, une boîte en cours de contrôle.
  const boite = await enregistrerBoite(
    nouvelleBoite(A, { adresse: '8 Rue des Lilas', numeroRue: 8, rueId: 'rue-a', panneau: 1, colonne: 3, etat: 'confirme', verifieLe: '2027-03-05T09:00:00.000Z', signature: '2-abc', nbAjoutes: 1 }),
  );
  B1 = boite.id;
  await enregistrerBoite(nouvelleBoite(A, { adresse: '8 Rue des Lilas', panneau: 2, colonne: 1, controleCompletLe: '2027-03-01T08:00:00.000Z' }));
  await seedPersonV3(A, { ...personneBrute('p1', 'MARTIN', { adresse: '8 Rue des Lilas', colonne: 3, panneau: 1 }), boiteId: B1 } as never);
  await seedPersonV3(A, { ...personneBrute('p2', 'DURAND', { adresse: '8 Rue des Lilas', colonne: 3, panneau: 1 }), boiteId: B1 } as never);
});

async function sauvegarde(): Promise<DonneesCompletes> {
  const s = await genererSauvegardeComplete();
  const a = analyserSauvegarde(s.json);
  expect(a.ok).toBe(true);
  return a.donnees as DonneesCompletes;
}

describe('Sauvegarde complète : boîtes aux lettres', () => {
  it('générée et vérifiée avec boîtes, boîte vide, rattachements, états, dates et progression', async () => {
    const d = await sauvegarde();
    expect(d.boites).toHaveLength(2);
    expect(d.boites?.find((b) => b.id === B1)).toMatchObject({ etat: 'confirme', verifieLe: '2027-03-05T09:00:00.000Z', nbAjoutes: 1 });
    expect(d.boites?.some((b) => b.controleCompletLe === '2027-03-01T08:00:00.000Z')).toBe(true);
    expect(d.destinataires.filter((p) => p.boiteId === B1)).toHaveLength(2);
  });

  it('fichier modifié refusé ; ancienne sauvegarde sans boîtes toujours acceptée', async () => {
    const json = JSON.parse((await genererSauvegardeComplete()).json);
    json.boites[0].etat = 'modifie';
    expect(analyserSauvegarde(JSON.stringify(json)).erreurs.join(' ')).toMatch(/Empreinte des boîtes/);
    const ancienne = JSON.parse(
      serialiserSauvegarde({ tournees: [{ id: 'T9', nom: 'Ancienne', creeLe: '2026-01-01T00:00:00.000Z' }], rues: [], destinataires: [] }),
    );
    delete ancienne.boites;
    delete ancienne.empreinteBoites;
    const a = analyserSauvegarde(JSON.stringify(ancienne));
    expect(a.ok).toBe(true);
    expect(a.donnees?.boites).toEqual([]);
  });

  it('restauration sur base vierge : identifiants et relations conservés', async () => {
    const d = await sauvegarde();
    reinitialiserIndexedDB();
    await tourneePrincipale(); // nouvelle installation vierge
    await restaurerSauvegarde(d);
    const boites = await lireToutesLesBoites();
    expect(boites.map((b) => b.id).sort()).toEqual(d.boites?.map((b) => b.id).sort());
    expect((await getPersons(A)).map((p) => p.boiteId)).toEqual([B1, B1]);
  });

  it('restauration à côté : nouvelles boîtes, occupants rattachés aux nouvelles, existant intact', async () => {
    const d = await sauvegarde();
    const [restauree] = await restaurerACoteSynced(d);
    const toutes = await lireToutesLesBoites();
    expect(toutes).toHaveLength(4);
    const nouvelles = toutes.filter((b) => b.tourneeId === restauree.id);
    expect(nouvelles).toHaveLength(2);
    expect(nouvelles.every((b) => !d.boites?.some((x) => x.id === b.id))).toBe(true);
    const confirmee = nouvelles.find((b) => b.etat === 'confirme');
    expect(confirmee?.rueId).not.toBe('rue-a');
    expect(confirmee?.rueId).toBeTruthy();
    const occupants = await getPersons(restauree.id);
    expect(occupants.map((p) => p.boiteId)).toEqual([confirmee?.id, confirmee?.id]);
    expect((await getPersons(A)).map((p) => p.boiteId)).toEqual([B1, B1]);
    expect(await listTournees()).toHaveLength(2);
  });

  it('emplacements sans panneau, à panneau alphabétique ou sans colonne (anciens) : sauvegardés et restaurés à l’identique', async () => {
    const lieux = [
      { colonne: 5, panneau: null, logement: '314' },
      { colonne: 6, panneau: 'G', logement: 'A12' },
      { colonne: null, panneau: 2, logement: '09' },
      { colonne: null, panneau: null, logement: null },
      { colonne: null, panneau: 'GAUCHE', logement: null },
    ];
    for (const [i, l] of lieux.entries()) await seedPersonV3(A, personneBrute(`q${i}`, `LIEU${i}`, l as never));
    await enregistrerBoite(nouvelleBoite(A, { adresse: '8 Rue des Lilas', colonne: 5, panneau: 'D', logement: '1' }));
    const d = await sauvegarde();
    reinitialiserIndexedDB();
    await tourneePrincipale();
    await restaurerSauvegarde(d);
    const fiches = (await getPersons(A)).filter((p) => p.nom.startsWith('LIEU')).sort((x, y) => x.nom.localeCompare(y.nom));
    expect(fiches.map(({ colonne, panneau, logement }) => ({ colonne, panneau, logement }))).toEqual(lieux);
    expect((await lireToutesLesBoites()).some((b) => b.panneau === 'D' && b.logement === '1')).toBe(true);
  });
});
