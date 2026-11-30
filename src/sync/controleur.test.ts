import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, tourneePrincipale } from '../db/testSupport';
import { addPerson, createTournee, getPersons, listTournees, updatePerson } from '../db/database';
import { listerCopiesSecurite } from '../db/backupStore';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests, chargerTournees, getEtatTournees } from '../db/tourneeStore';
import {
  __moteurPourTests,
  __resetControleurForTests,
  apercuPartage,
  demarrerSynchronisation,
  getEtatControleur,
  partagerTournees,
  synchroniserMaintenant,
  validerCode,
} from './controleur';
import { CODE_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
import { TransportPglite } from './simulation/transportPglite';
import { Telephone, uuid } from './test/simulation';
import type { PersonInput } from '../types/person';

/**
 * Intégration du CONTRÔLEUR dans l'application : vraie base IndexedDB
 * (fake-indexeddb), vrai SQL (PGlite), plusieurs appareils simulés.
 * Données fictives.
 */

let s: ServeurPglite;
let reseau: TransportPglite;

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

/** Simule le lancement de l'application (état persistant conservé). */
async function lancerApplication() {
  __resetControleurForTests();
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  await demarrerSynchronisation({ config: { mode: 'simule' }, serveur: reseau, planificateur: false });
  await chargerTournees();
}

async function attendreSynchro() {
  await synchroniserMaintenant();
  await __moteurPourTests()?.lireEtat(); // vide la file du moteur
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  reinitialiserIndexedDB();
  reseau = new TransportPglite(s, uuid('a'));
});

describe('Sans configuration Supabase', () => {
  it('mode local : rien ne démarre, aucune tournée masquée', async () => {
    __resetControleurForTests();
    __resetTourneeStoreForTests();
    await tourneePrincipale();
    await demarrerSynchronisation({ config: { mode: 'local' } });
    expect(getEtatControleur()).toMatchObject({ mode: 'local', pret: true });
    expect(__moteurPourTests()).toBeNull();
    await chargerTournees();
    expect(getEtatTournees().tournees.map((t) => t.nom)).toEqual(['Tournée principale']);
  });
});

describe('Première utilisation et partage explicite', () => {
  it('données locales existantes : jamais envoyées ni écrasées ; partage choisi avec copie vérifiée', async () => {
    const principale = await tourneePrincipale();
    await addPerson(principale, fiche('LOCAL'));
    // Ancienne fiche dont la rue a été supprimée (état hérité de la V1).
    await seedPersonV3(principale, personneBrute('ancien-1', 'ANCIEN', { rueId: 'rue-disparue' }));
    await lancerApplication();
    expect(getEtatControleur().acces).toBe('requis');

    expect(await validerCode('mauvais-code')).toEqual({ ok: false, message: 'Code incorrect. Encore 4 essais.' });
    expect(await validerCode(CODE_TEST)).toEqual({ ok: true });
    await attendreSynchro();
    expect(getEtatControleur()).toMatchObject({ acces: 'autorise', relie: true, tourneesNonPartagees: [principale] });
    expect(reseau.appelsEnvoi).toBe(0);
    expect(await s.admin('select count(*)::int as n from tri.destinataires')).toEqual([{ n: 0 }]);

    // Référence de rue invalide : signalée dans l'aperçu, retirée au partage
    // (sinon le serveur refuserait la fiche), l'adresse est conservée.
    const apercu = await apercuPartage([principale]);
    expect(apercu[0]).toMatchObject({ destinataires: 2, referencesInvalides: 1, conflitNom: false });

    await partagerTournees([principale]);
    await attendreSynchro();
    expect(await s.admin('select nom, rue_id, adresse from tri.destinataires order by nom')).toEqual([
      { nom: 'ANCIEN', rue_id: null, adresse: '1 Rue ANCIEN' },
      { nom: 'LOCAL', rue_id: null, adresse: '1 Rue Test' },
    ]);
    expect(getEtatControleur().sync.statut).toBe('synchronise');
    const [copie] = await listerCopiesSecurite();
    expect(copie).toMatchObject({ type: 'avant-synchronisation', contexte: { raison: expect.stringMatching(/Avant partage/) } });
    expect(getEtatControleur().tourneesNonPartagees).toEqual([]);
  });

  it('téléphone vierge : récupère les tournées partagées, ne supprime rien sur le serveur', async () => {
    const autre = new Telephone(s, uuid('a'));
    await autre.reseau.validerCode(CODE_TEST);
    await autre.sync();
    const t = uuid('b');
    autre.depot.ajouterTournee(t, 'Tournée 21');
    autre.depot.ajouter(uuid('d'), t, { nom: 'PARTAGE' });
    await autre.sync();

    await tourneePrincipale(); // installation neuve : tournée vide locale
    await lancerApplication();
    await validerCode(CODE_TEST);
    await attendreSynchro();
    expect((await listTournees()).map((x) => x.nom).sort()).toEqual(['Tournée 21', 'Tournée principale']);
    expect(reseau.appelsEnvoi).toBe(0);
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is null')).toEqual([{ n: 1 }]);
  });

  it('conflit de nom avec une tournée partagée : partage refusé tant que la tournée locale n’est pas renommée', async () => {
    const autre = new Telephone(s, uuid('a'));
    await autre.reseau.validerCode(CODE_TEST);
    await autre.sync();
    autre.depot.ajouterTournee(uuid('b'), 'Tournée 21');
    await autre.sync();

    await tourneePrincipale();
    const locale = await createTournee('tournee 21');
    await lancerApplication();
    await validerCode(CODE_TEST);
    await attendreSynchro();
    expect((await apercuPartage([locale.id]))[0].conflitNom).toBe(true);
    await expect(partagerTournees([locale.id])).rejects.toThrow(/renommez/);
  });
});

describe('Révocation du code commun', () => {
  async function prepareTelephoneSynchronise() {
    const principale = await tourneePrincipale();
    await lancerApplication();
    await validerCode(CODE_TEST);
    await attendreSynchro();
    const partagee = await createTournee('Tournée 21');
    const p = await addPerson(partagee.id, fiche('PARTAGE'));
    await attendreSynchro();
    return { principale, partagee, p };
  }

  it('verrouillage des tournées partagées dès la révocation connue ; données et modification en attente conservées', async () => {
    const { principale, partagee, p } = await prepareTelephoneSynchronise();
    await s.admin(`select tri.definir_code('nouveau-code-fictif-2028')`);
    await updatePerson(partagee.id, { ...p, remarque: 'En attente' });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().acces).toBe('revoque'));

    await vi.waitFor(() => expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([principale])); // partagée masquée
    // Rien n'est supprimé : la fiche et sa modification sont toujours là.
    expect((await getPersons(partagee.id))[0].remarque).toBe('En attente');
    expect(await __moteurPourTests()!.compterEnAttente()).toBe(1);

    // Redémarrage HORS CONNEXION : le verrouillage persiste.
    reseau.horsLigne = true;
    await lancerApplication();
    expect(getEtatControleur().acces).toBe('revoque');
    expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([principale]);

    // Nouveau code : déverrouillage, la modification en attente est envoyée.
    reseau.horsLigne = false;
    expect(await validerCode('nouveau-code-fictif-2028')).toEqual({ ok: true });
    await attendreSynchro();
    expect(getEtatTournees().tournees.map((t) => t.nom).sort()).toEqual(['Tournée 21', 'Tournée principale']);
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [p.id])).toEqual([{ remarque: 'En attente' }]);
  });

  it('simple absence de réseau : JAMAIS de verrouillage', async () => {
    await prepareTelephoneSynchronise();
    reseau.horsLigne = true;
    await attendreSynchro();
    expect(getEtatControleur()).toMatchObject({ acces: 'autorise', sync: { statut: 'hors-connexion' } });
    expect(getEtatTournees().tournees).toHaveLength(2);
  });

  it('expiration après inactivité : même verrouillage, modifications conservées', async () => {
    const { partagee, p } = await prepareTelephoneSynchronise();
    await s.admin(`update tri.appareils set dernier_acces = now() - interval '91 days'`);
    await updatePerson(partagee.id, { ...p, remarque: 'Après expiration' });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().acces).toBe('revoque'));
    expect(getEtatControleur().acces).toBe('revoque');
    expect(await __moteurPourTests()!.compterEnAttente()).toBe(1);
    await validerCode(CODE_TEST);
    await attendreSynchro();
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [p.id])).toEqual([{ remarque: 'Après expiration' }]);
  });

  it('téléphone dont toutes les tournées sont partagées : tout est verrouillé (seul l’écran du code reste)', async () => {
    const { principale } = await prepareTelephoneSynchronise();
    await partagerTournees([principale]);
    await attendreSynchro();
    await s.admin(`select tri.definir_code('nouveau-code-fictif-2028')`);
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().acces).toBe('revoque'));
    await vi.waitFor(() => expect(getEtatTournees().statut).toBe('verrouille'));
    expect(await listTournees()).toHaveLength(2); // rien n'est supprimé
  });
});
