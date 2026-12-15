import { beforeEach, describe, expect, it } from 'vitest';
import { reinitialiserIndexedDB, tourneePrincipale } from './testSupport';
import {
  addPerson,
  annulerFusionLocale,
  fusionnerDestinatairesLocal,
  getPersons,
  lireFusionsLocales,
  lireToutesLesDonnees,
  updatePerson,
} from './database';
import { detecterDoublons } from '../doublons/detection';
import { apercuFusion, DECISIONS_VIDES } from '../doublons/fusion';
import { analyserSauvegarde, serialiserSauvegarde } from '../services/sauvegardeComplete';
import type { Person, PersonInput } from '../types/person';

/** Fusion en MODE LOCAL (ou tournée non partagée) : données fictives. */

const entree = (nom: string, prenom: string | null, extra: Partial<PersonInput> = {}): PersonInput => ({
  nom,
  prenom,
  adresse: '5 Rue des Essais',
  numeroRue: 5,
  rueId: null,
  colonne: null,
  panneau: null,
  logement: null,
  reexpedition: false,
  remarque: null,
  ...extra,
});

let T = '';
beforeEach(async () => {
  reinitialiserIndexedDB();
  T = await tourneePrincipale();
});

async function preparer() {
  const persons = await getPersons(T);
  const g = detecterDoublons(persons)[0];
  const a = apercuFusion(g, DECISIONS_VIDES, { boites: [], plans: [], occupants: persons, today: '2026-12-15' });
  return {
    id: crypto.randomUUID(),
    tourneeId: T,
    conserve: a.conserve as string,
    retires: a.retires,
    avant: Object.fromEntries(g.fiches.map((p) => [p.id, p])) as Record<string, Person>,
    finale: a.finale as Person,
  };
}

describe('Fusion locale', () => {
  it('atomique : fiche finale enregistrée, redondantes retirées, historique ; sauvegarde complète inchangée dans son format', async () => {
    await addPerson(T, entree('DUPONT', 'Jean', { remarque: 'Interphone HS' }));
    await addPerson(T, entree('DUPONT', 'Jean', { logement: '4', remarque: 'Boîte abîmée' }));
    await addPerson(T, entree('BERNARD', 'Lise'));
    const f = await preparer();
    expect(await fusionnerDestinatairesLocal(f)).toEqual({ statut: 'applique' });
    const apres = await getPersons(T);
    expect(apres).toHaveLength(2);
    const d = apres.find((p) => p.id === f.conserve) as Person;
    expect(d).toMatchObject({ logement: '4' });
    expect(d.remarque?.split('\n').sort()).toEqual(['Boîte abîmée', 'Interphone HS']);
    expect(await fusionnerDestinatairesLocal(f)).toEqual({ statut: 'deja-applique' });
    expect(await lireFusionsLocales(T)).toHaveLength(1);
    const analyse = analyserSauvegarde(serialiserSauvegarde(await lireToutesLesDonnees()));
    expect(analyse.ok).toBe(true);
  });

  it('fiche modifiée depuis l’aperçu : rien n’est fusionné', async () => {
    await addPerson(T, entree('DUPONT', 'Jean'));
    await addPerson(T, entree('DUPONT', 'Jean'));
    const f = await preparer();
    const autre = (await getPersons(T)).find((p) => p.id === f.retires[0]) as Person;
    await updatePerson(T, { ...autre, logement: '9' });
    expect(await fusionnerDestinatairesLocal(f)).toEqual({ statut: 'modifie', modifiees: [autre.id] });
    expect(await getPersons(T)).toHaveLength(2);
  });

  it('annulation : fiches rétablies ; une modification postérieure est signalée puis conservée', async () => {
    await addPerson(T, entree('DUPONT', 'Jean', { colonne: 4 }));
    await addPerson(T, entree('DUPONT', 'Jean', { remarque: 'Chien' }));
    const origine = await getPersons(T);
    const f = await preparer();
    await fusionnerDestinatairesLocal(f);
    const conservee = (await getPersons(T))[0];
    await updatePerson(T, { ...conservee, nom: 'DUPOND' });
    expect(await annulerFusionLocale(f.id, false)).toEqual({ statut: 'modifie-depuis', groupes: ['nom'] });
    expect(await annulerFusionLocale(f.id, true)).toEqual({ statut: 'annulee', groupes: ['nom'] });
    const retablies = await getPersons(T);
    expect(retablies).toHaveLength(2);
    const k = retablies.find((p) => p.id === f.conserve) as Person;
    const o = origine.find((p) => p.id === f.conserve) as Person;
    expect(k).toMatchObject({ nom: 'DUPOND', remarque: o.remarque, colonne: o.colonne });
    expect(await annulerFusionLocale(f.id, true)).toEqual({ statut: 'deja-annulee' });
  });
});
