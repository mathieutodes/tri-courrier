import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, tourneePrincipale } from '../db/testSupport';
import { addPerson, createTournee, getPersons, importerDansTournee, listTournees, updatePerson } from '../db/database';
import { listerCopiesSecurite } from '../db/backupStore';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests, changerTournee, chargerTournees, getEtatTournees } from '../db/tourneeStore';
import {
  __moteurPourTests,
  __resetControleurForTests,
  apercuEnvoi,
  choisirTournee,
  compterSynchronises,
  creerLienInscription,
  demarrerSynchronisation,
  envoyerDonneesTelephone,
  fermerSessionAdmin,
  getEtatControleur,
  inscrireAvecLienColle,
  invitationUtilisee,
  jetonDepuisTexte,
  ouvrirSessionAdmin,
  preparerInscription,
  synchroniserMaintenant,
  tourneesAChoisir,
} from './controleur';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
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
let ceTelephone = '';
/** Téléphone administrateur simulé (crée les liens, retire les accès). */
let admin: Telephone;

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
async function lancerApplication(hash = '') {
  __resetControleurForTests();
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  await demarrerSynchronisation({ config: { mode: 'simule' }, serveur: reseau, planificateur: false, hash });
  await chargerTournees();
}

async function attendreSynchro() {
  await synchroniserMaintenant();
  await __moteurPourTests()?.lireEtat(); // vide la file du moteur
}

async function lien(): Promise<string> {
  return (await admin.reseau.creerInvitation('Téléphone fictif')).jeton;
}

/** Inscription avec la PREMIÈRE tournée proposée (créée au besoin). */
async function inscrire(texte: string) {
  const [t] = await s.admin('select id from tri.tournees where supprime_le is null order by nom limit 1');
  return inscrireAvecLienColle(texte, String(t?.id ?? uuid('b')));
}

async function tourneeServeur(nom = 'Tournée 21'): Promise<string> {
  const t = uuid('b');
  admin.depot.ajouterTournee(t, nom);
  await admin.sync();
  return t;
}

/** Ouverture du lien d'inscription, puis validation explicite. */
async function lancerParLien() {
  const jeton = await lien();
  await lancerApplication(`#/inscription/${jeton}`);
  // Ouvrir le lien ne l'utilise pas : validation explicite nécessaire.
  expect(getEtatControleur()).toMatchObject({ acces: 'non-inscrit', lienRecu: `#/inscription/${jeton}` });
  expect(await s.admin('select utilise_le from tri.invitations where utilise_le is not null')).toEqual([]);
  expect(await inscrire(getEtatControleur().lienRecu ?? '')).toMatchObject({ ok: true });
  await attendreSynchro();
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  reinitialiserIndexedDB();
  ceTelephone = uuid('a');
  reseau = new TransportPglite(s, ceTelephone);
  admin = new Telephone(s, uuid('a'));
  expect(await admin.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
  await admin.sync(); // liaison (téléphone administrateur vierge)
});

describe('Sans configuration Supabase', () => {
  it('mode local : rien ne démarre, aucune tournée masquée', async () => {
    __resetControleurForTests();
    __resetTourneeStoreForTests();
    await tourneePrincipale();
    await demarrerSynchronisation({ config: { mode: 'local' } });
    expect(getEtatControleur()).toMatchObject({ mode: 'local', pret: true, admin: { actif: false } });
    expect(__moteurPourTests()).toBeNull();
    await chargerTournees();
    expect(getEtatTournees().tournees.map((t) => t.nom)).toEqual(['Tournée principale']);
  });
});

describe('Inscription par lien individuel', () => {
  it('téléphone non inscrit : données locales utilisables, rien n’est envoyé ni reçu', async () => {
    const principale = await tourneePrincipale();
    await addPerson(principale, fiche('LOCAL'));
    await lancerApplication();
    expect(getEtatControleur()).toMatchObject({ acces: 'non-inscrit', relie: false });
    await attendreSynchro();
    expect(reseau.appelsEnvoi).toBe(0);
    expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([principale]);
  });

  it('lien ouvert puis validé : téléphone inscrit, tournées communes reçues, données locales jamais envoyées', async () => {
    const t = uuid('b');
    admin.depot.ajouterTournee(t, 'Tournée 21');
    admin.depot.ajouter(uuid('d'), t, { nom: 'COMMUN' });
    await admin.sync();

    const principale = await tourneePrincipale();
    await addPerson(principale, fiche('LOCAL'));
    await lancerParLien();
    // L'état affiché est recalculé en arrière-plan après la synchronisation.
    await vi.waitFor(() =>
      expect(getEtatControleur()).toMatchObject({ acces: 'inscrit', relie: true, donneesNonEnvoyees: [principale] }),
    );
    expect(getEtatControleur().messageInscription?.ok).toBe(true);
    expect((await listTournees()).map((x) => x.nom).sort()).toEqual(['Tournée 21', 'Tournée principale']);
    expect(reseau.appelsEnvoi).toBe(0);
    expect(await s.admin('select nom from tri.destinataires')).toEqual([{ nom: 'COMMUN' }]);
  });

  it('tournée commune reçue APRÈS l’inscription : la tournée locale vide est masquée sans redémarrage', async () => {
    await tourneePrincipale(); // installation neuve : tournée locale VIDE
    await lancerApplication();
    await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST); // aucune tournée commune encore : la locale reste visible
    await attendreSynchro();
    expect(getEtatTournees().tournees.map((x) => x.nom)).toEqual(['Tournée principale']);
    admin.depot.ajouterTournee(uuid('b'), 'Tournée Essai 01');
    await admin.sync();
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatTournees().tournees.map((x) => x.nom)).toEqual(['Tournée Essai 01']));
  });

  it('import hors connexion : enregistré localement, compté « synchronisé » seulement après acceptation du serveur', async () => {
    const [t, autre] = [uuid('b'), uuid('b')];
    admin.depot.ajouterTournee(t, 'Tournée 21');
    admin.depot.ajouterTournee(autre, 'Tournée 22');
    await admin.sync();
    await tourneePrincipale();
    await lancerApplication();
    await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await attendreSynchro();
    reseau.horsLigne = true;
    // Plus d'un lot d'envoi (500), avec une rue à créer.
    const { ids } = await importerDansTournee(
      { kind: 'existante', tourneeId: t },
      Array.from({ length: 620 }, (_, i) => fiche(`IMPORT ${i}`, { colonne: null, adresse: `${i + 1} Rue Importée` })),
    );
    await attendreSynchro();
    expect(await getPersons(t)).toHaveLength(620);
    expect(await compterSynchronises(ids)).toBe(0);
    reseau.horsLigne = false;
    await attendreSynchro();
    expect(await compterSynchronises(ids)).toBe(620);
    expect(await s.admin('select tournee_id, count(*)::int as n from tri.destinataires group by 1')).toEqual([{ tournee_id: t, n: 620 }]);
  }, 60000);

  it('lien COLLÉ dans l’application installée (iPhone) : inscription ; texte quelconque refusé', async () => {
    expect(jetonDepuisTexte('https://exemple.test/#/inscription/A80C533DFFBA2B19')).toBe('a80c533dffba2b19');
    expect(jetonDepuisTexte('bonjour')).toBeNull();
    await tourneeServeur();
    await tourneePrincipale();
    await lancerApplication();
    expect(await inscrire('n’importe quoi')).toMatchObject({ ok: false });
    expect(await inscrire(`  https://tri-courrier.test/#/inscription/${await lien()}  `)).toMatchObject({ ok: true });
    expect(getEtatControleur().acces).toBe('inscrit');
  });

  it('statut d’une invitation précise, par son empreinte : deux invitations du même nom n’interfèrent pas', async () => {
    await lancerApplication();
    expect(await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
    const a = await creerLienInscription('Léa');
    const b = await creerLienInscription('Léa');
    expect(a.empreinte).toMatch(/^[0-9a-f]{64}$/);
    const jetonB = jetonDepuisTexte(b.lien) ?? '';
    expect(await new TransportPglite(s, uuid('a')).inscrireAppareil(jetonB, await tourneeServeur('Autre'))).toEqual({ ok: true });
    expect(await invitationUtilisee(a.empreinte)).toBe(false);
    expect(await invitationUtilisee(b.empreinte)).toBe(true);
    await attendreSynchro(); // ne laisse aucun cycle en cours au test suivant
  });

  it('lien déjà utilisé : message clair, téléphone non inscrit', async () => {
    const jeton = await lien();
    expect(await new TransportPglite(s, uuid('a')).inscrireAppareil(jeton, await tourneeServeur('Autre'))).toEqual({ ok: true });
    await tourneePrincipale();
    await lancerApplication();
    const r = await inscrire(jeton);
    expect(r).toMatchObject({ ok: false, texte: expect.stringMatching(/plus valable/) });
    expect(getEtatControleur().acces).toBe('non-inscrit');
  });

  it('lien ouvert hors connexion : conservé, l’inscription aboutit au retour du réseau', async () => {
    await tourneePrincipale();
    await lancerApplication();
    await tourneeServeur();
    const jeton = await lien();
    reseau.horsLigne = true;
    expect(await inscrire(jeton)).toMatchObject({ ok: false, texte: expect.stringMatching(/automatiquement/) });
    reseau.horsLigne = false;
    expect(await inscrire(jeton)).toMatchObject({ ok: true });
    expect(getEtatControleur().acces).toBe('inscrit');
  });
});

describe('Session administrateur (mode serveur)', () => {
  it('premier appareil administrateur : le mot de passe vérifié par le serveur inscrit le téléphone', async () => {
    await tourneePrincipale();
    await lancerApplication();
    expect(await ouvrirSessionAdmin('mauvais-mot-de-passe')).toEqual({ ok: false, message: 'Mot de passe incorrect.' });
    expect(getEtatControleur().admin.actif).toBe(false);
    expect(await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toEqual({ ok: true });
    const e = getEtatControleur();
    expect(e).toMatchObject({ acces: 'inscrit', admin: { actif: true } });
    expect(Date.parse(e.admin.jusqua ?? '') - Date.now()).toBeGreaterThan(11.9 * 3600_000);

    // La session est retrouvée au redémarrage, puis fermée par « Se déconnecter ».
    await lancerApplication();
    expect(getEtatControleur().admin.actif).toBe(true);
    await fermerSessionAdmin();
    expect(getEtatControleur()).toMatchObject({ acces: 'inscrit', admin: { actif: false } });
    expect(await s.rpc(ceTelephone, 'etat_acces')).toMatchObject({ autorise: true, admin: false });
  });

  it('hors connexion : la session administrateur ne peut pas s’ouvrir', async () => {
    await tourneePrincipale();
    await lancerApplication();
    reseau.horsLigne = true;
    expect(await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Connexion Internet/),
    });
  });
});

describe('Outil de migration : envoyer au serveur les données de ce téléphone', () => {
  it('ADMIN uniquement ; aperçu, copie vérifiée, référence de rue invalide retirée', async () => {
    const principale = await tourneePrincipale();
    await addPerson(principale, fiche('LOCAL'));
    // Ancienne fiche dont la rue a été supprimée (état hérité de la V1).
    await seedPersonV3(principale, personneBrute('ancien-1', 'ANCIEN', { rueId: 'rue-disparue' }));
    await tourneeServeur();
    await lancerParLien();
    await expect(envoyerDonneesTelephone([principale])).rejects.toThrow(/administrateur/);

    expect(await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toEqual({ ok: true });
    const apercu = await apercuEnvoi([principale]);
    expect(apercu[0]).toMatchObject({ destinataires: 2, referencesInvalides: 1, conflitNom: false });

    await envoyerDonneesTelephone([principale]);
    await attendreSynchro();
    expect(await s.admin('select nom, rue_id, adresse from tri.destinataires order by nom')).toEqual([
      { nom: 'ANCIEN', rue_id: null, adresse: '1 Rue ANCIEN' },
      { nom: 'LOCAL', rue_id: null, adresse: '1 Rue Test' },
    ]);
    expect(getEtatControleur().sync.statut).toBe('synchronise');
    const [copie] = await listerCopiesSecurite();
    expect(copie).toMatchObject({ type: 'avant-synchronisation', contexte: { raison: expect.stringMatching(/Avant envoi/) } });
    expect(getEtatControleur().donneesNonEnvoyees).toEqual([]);
  });

  it('conflit de nom avec une tournée du serveur : envoi refusé tant que la tournée n’est pas renommée', async () => {
    admin.depot.ajouterTournee(uuid('b'), 'Tournée 21');
    await admin.sync();
    await tourneePrincipale();
    const locale = await createTournee('tournee 21');
    await lancerApplication();
    expect(await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toEqual({ ok: true });
    await attendreSynchro();
    expect((await apercuEnvoi([locale.id]))[0].conflitNom).toBe(true);
    await expect(envoyerDonneesTelephone([locale.id])).rejects.toThrow(/renommez/);
  });
});

describe('Retrait de l’accès d’un téléphone', () => {
  async function prepareTelephoneSynchronise() {
    const t = uuid('b');
    admin.depot.ajouterTournee(t, 'Tournée 21');
    await admin.sync();
    const principale = await tourneePrincipale();
    await addPerson(principale, fiche('LOCAL')); // données propres à ce téléphone
    await lancerParLien();
    const p = await addPerson(t, fiche('COMMUN'));
    await attendreSynchro();
    return { principale, commune: t, p };
  }

  it('verrouillage dès que le retrait est connu ; données et modification en attente conservées ; réinscription', async () => {
    const { principale, commune, p } = await prepareTelephoneSynchronise();
    await admin.reseau.revoquerAppareil(ceTelephone);
    await updatePerson(commune, { ...p, remarque: 'En attente' });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().acces).toBe('revoque'));

    await vi.waitFor(() => expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([principale]));
    // Rien n'est supprimé : la fiche et sa modification sont toujours là.
    expect((await getPersons(commune))[0].remarque).toBe('En attente');
    expect(await __moteurPourTests()!.compterEnAttente()).toBe(1);

    // Redémarrage HORS CONNEXION : le verrouillage persiste.
    reseau.horsLigne = true;
    await lancerApplication();
    expect(getEtatControleur().acces).toBe('revoque');
    expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([principale]);

    // Nouveau lien : déverrouillage, la modification en attente est envoyée.
    reseau.horsLigne = false;
    expect(await inscrire(await lien())).toMatchObject({ ok: true });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatTournees().tournees.map((t) => t.nom)).toEqual(['Tournée 21']));
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [p.id])).toEqual([{ remarque: 'En attente' }]);
  });

  it('simple absence de réseau : JAMAIS de verrouillage', async () => {
    await prepareTelephoneSynchronise();
    reseau.horsLigne = true;
    await attendreSynchro();
    expect(getEtatControleur()).toMatchObject({ acces: 'inscrit', sync: { statut: 'hors-connexion' } });
    expect(getEtatTournees().tournees.map((t) => t.nom)).toEqual(['Tournée 21']);
  });

  it('expiration après 90 jours d’inactivité : même verrouillage, modifications conservées', async () => {
    const { commune, p } = await prepareTelephoneSynchronise();
    await s.admin(`update tri.appareils set dernier_acces = now() - interval '91 days' where user_id = $1`, [ceTelephone]);
    await updatePerson(commune, { ...p, remarque: 'Après expiration' });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().acces).toBe('revoque'));
    expect(await __moteurPourTests()!.compterEnAttente()).toBe(1);
    await inscrire(await lien());
    await attendreSynchro();
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [p.id])).toEqual([{ remarque: 'Après expiration' }]);
  });

  it('téléphone sans aucune donnée propre : tout est verrouillé (écran d’explication)', async () => {
    const t = uuid('b');
    admin.depot.ajouterTournee(t, 'Tournée 21');
    await admin.sync();
    await tourneePrincipale(); // installation neuve : tournée locale VIDE
    await lancerParLien();
    // La tournée vide jamais envoyée est masquée (pas supprimée).
    expect(getEtatControleur().donneesNonEnvoyees).toEqual([]);
    await vi.waitFor(() => expect(getEtatTournees().tournees.map((x) => x.nom)).toEqual(['Tournée 21']));
    await admin.reseau.revoquerAppareil(ceTelephone);
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().acces).toBe('revoque'));
    await vi.waitFor(() => expect(getEtatTournees().statut).toBe('verrouille'));
    expect((await listTournees()).length).toBeGreaterThan(0); // rien n'est supprimé
  });
});

describe('Tournée du téléphone', () => {
  it('facteur : seule sa tournée est visible, aussi hors connexion ; réaffectation appliquée à la synchronisation', async () => {
    const t1 = await tourneeServeur('Tournée 21');
    const t2 = await tourneeServeur('Tournée 22');
    admin.depot.ajouter(uuid('d'), t2, { nom: 'DE T2' });
    await admin.sync();
    await tourneePrincipale();
    await lancerApplication();
    const jeton = await lien();
    expect((await preparerInscription(jeton))?.tournees.map((t) => t.nom)).toEqual(['Tournée 21', 'Tournée 22']);
    expect(await inscrireAvecLienColle(jeton, t1)).toMatchObject({ ok: true });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur()).toMatchObject({ tourneeFixe: t1, choixTourneeRequis: false }));
    expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([t1]);
    expect(await getPersons(t2).catch(() => [])).toEqual([]);

    reseau.horsLigne = true;
    await lancerApplication();
    expect(getEtatControleur()).toMatchObject({ tourneeFixe: t1, acces: 'inscrit' });
    expect(getEtatTournees().activeId).toBe(t1);
    await admin.reseau.affecterTournee(ceTelephone, t2);
    reseau.horsLigne = false;
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatTournees().activeId).toBe(t2));
    expect((await listTournees()).some((t) => t.id === t1)).toBe(false);
    expect((await getPersons(t2)).map((p) => p.nom)).toEqual(['DE T2']);
    expect(getEtatControleur().tourneeFixe).toBe(t2);
  });

  it('ADMIN : accès à tout ; à la déconnexion sans tournée, choix obligatoire et aucune donnée visible', async () => {
    const t1 = await tourneeServeur('Tournée 21');
    await tourneeServeur('Tournée 22');
    await tourneePrincipale();
    await lancerApplication();
    await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatTournees().tournees).toHaveLength(2));
    expect(getEtatControleur()).toMatchObject({ tourneeFixe: null, choixTourneeRequis: false });
    await fermerSessionAdmin();
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur().choixTourneeRequis).toBe(true));
    await vi.waitFor(() => expect(getEtatTournees().tournees).toEqual([]));
    expect(await tourneesAChoisir()).toHaveLength(2);
    await choisirTournee(t1);
    await vi.waitFor(() => expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([t1]));
    expect(getEtatControleur()).toMatchObject({ choixTourneeRequis: false, tourneeFixe: t1 });
  });
});

describe('Téléphone ROULEUR (application)', () => {
  it('inscription sans tournée, toutes les tournées visibles et sélectionnables, tournée mémorisée, hors connexion', async () => {
    const t1 = await tourneeServeur('Tournée 21');
    const t2 = await tourneeServeur('Tournée 22');
    admin.depot.ajouter(uuid('d'), t1, { nom: 'DE T1' });
    admin.depot.ajouter(uuid('d'), t2, { nom: 'DE T2' });
    await admin.sync();
    await tourneePrincipale();
    await lancerApplication();
    const { jeton } = await admin.reseau.creerInvitation('Rouleur fictif', 'rouleur');
    expect(await preparerInscription(jeton)).toEqual({ role: 'rouleur', tournees: [] });
    // Avant la première synchronisation : rien n'est présenté comme téléchargé.
    expect(await inscrireAvecLienColle(jeton, null)).toMatchObject({ ok: true, texte: expect.stringMatching(/ROULEUR/) });
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur()).toMatchObject({ rouleur: true, tourneeFixe: null, choixTourneeRequis: false }));
    expect(getEtatTournees().tournees.map((t) => t.id).sort()).toEqual([t1, t2].sort());
    expect([...(getEtatControleur().tourneesTelechargees ?? [])]).toEqual(expect.arrayContaining([t1, t2]));
    // Les données restent isolées par tournée.
    expect((await getPersons(t1)).map((p) => p.nom)).toEqual(['DE T1']);
    expect((await getPersons(t2)).map((p) => p.nom)).toEqual(['DE T2']);
    await changerTournee(t2);
    expect(getEtatTournees().activeId).toBe(t2);

    // Relance de l'application HORS CONNEXION : rôle, tournées et dernière
    // tournée choisie retrouvés.
    reseau.horsLigne = true;
    await lancerApplication();
    expect(getEtatControleur()).toMatchObject({ rouleur: true, tourneeFixe: null, acces: 'inscrit' });
    expect(getEtatTournees().activeId).toBe(t2);
    expect(getEtatTournees().tournees.map((t) => t.id).sort()).toEqual([t1, t2].sort());

    // L'ADMIN le repasse FACTEUR : appliqué à la prochaine synchronisation.
    await admin.reseau.definirRole(ceTelephone, 'facteur', t1);
    reseau.horsLigne = false;
    await attendreSynchro();
    await vi.waitFor(() => expect(getEtatControleur()).toMatchObject({ rouleur: false, tourneeFixe: t1 }));
    await vi.waitFor(() => expect(getEtatTournees().tournees.map((t) => t.id)).toEqual([t1]));
    expect(getEtatTournees().activeId).toBe(t1);
  });
});
