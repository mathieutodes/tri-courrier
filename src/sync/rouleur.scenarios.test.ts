import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
import { Telephone, uuid } from './test/simulation';
import type { PageChangements } from './contrats';

/**
 * Rôle ROULEUR : moteur de synchronisation réel face au vrai schéma SQL
 * (PostgreSQL en mémoire), plusieurs téléphones. Données fictives uniquement.
 */

let s: ServeurPglite;
let A: Telephone; // ADMIN
let R: Telephone; // rouleur
let T1 = '';
let T2 = '';
const D1 = 'd0000000-0000-4000-8000-0000000000a1';
const D2 = 'd0000000-0000-4000-8000-0000000000a2';

const tournees = (t: Telephone) => [...new Set(t.depot.donnees.tournees.map((x) => x.id))].sort();
const noms = (t: Telephone, tournee: string) =>
  t.depot.donnees.destinataires
    .filter((p) => p.tourneeId === tournee)
    .map((p) => p.nom)
    .sort();
const serveur = (id: string) => s.admin('select nom, remarque, tournee_id, supprime_le from tri.destinataires where id = $1', [id]);

async function inscrire(t: Telephone, role: 'facteur' | 'rouleur', tournee: string | null) {
  const { jeton } = await A.reseau.creerInvitation(role === 'rouleur' ? 'Rouleur fictif' : 'Facteur fictif', role);
  expect(await t.reseau.tourneesPourInscription(jeton)).toMatchObject({ ok: true, role });
  expect(await t.reseau.inscrireAppareil(jeton, tournee)).toEqual({ ok: true });
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  A = new Telephone(s, uuid('a'));
  expect(await A.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
  await A.sync();
  T1 = uuid('b');
  T2 = uuid('b');
  A.depot.ajouterTournee(T1, 'Tournée 21');
  A.depot.ajouterTournee(T2, 'Tournée 22');
  A.depot.ajouter(D1, T1, { nom: 'ALPHA', adresse: '1 Rue Fictive' });
  A.depot.ajouter(D2, T2, { nom: 'BRAVO', adresse: '2 Rue Fictive' });
  await A.sync();
  R = new Telephone(s, uuid('a'));
  await inscrire(R, 'rouleur', null);
});

describe('Téléphone ROULEUR', () => {
  it('reçoit toutes les tournées, chacune isolée ; tournées marquées téléchargées à la fin seulement', async () => {
    await R.sync();
    expect(tournees(R)).toEqual([T1, T2].sort());
    expect(noms(R, T1)).toEqual(['ALPHA']);
    expect(noms(R, T2)).toEqual(['BRAVO']);
    const e = R.meta.lireDirect();
    expect(e).toMatchObject({ perimetre: 'rouleur', role: 'rouleur' });
    expect([...(e.tourneesTelechargees ?? [])].sort()).toEqual([T1, T2].sort());
    expect(R.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
  });

  it('première synchronisation interrompue (réseau perdu) : rien n’est présenté comme téléchargé, reprise sans perte', async () => {
    for (let i = 0; i < 120; i++) A.depot.ajouter(uuid('d'), T2, { nom: `FICTIF${i}`, adresse: '9 Rue Fictive' });
    await A.sync();
    const origine = R.reseau.changementsDepuis.bind(R.reseau);
    let pages = 0;
    R.reseau.changementsDepuis = async (c: number, l: number, p: string): Promise<PageChangements> => {
      if (p === 'rouleur' && ++pages > 1) {
        R.reseau.horsLigne = true;
      }
      return origine(c, l, p);
    };
    await R.sync();
    expect(R.moteur.etat.statut).toBe('hors-connexion');
    // Une partie seulement est arrivée : aucune tournée n'est déclarée complète.
    expect(R.meta.lireDirect().tourneesTelechargees).toEqual([]);
    expect(R.depot.donnees.destinataires.length).toBeGreaterThan(0);
    expect(R.depot.donnees.destinataires.length).toBeLessThan(122);
    R.reseau.horsLigne = false;
    R.reseau.changementsDepuis = origine;
    await R.sync();
    expect(noms(R, T2)).toHaveLength(121);
    expect([...(R.meta.lireDirect().tourneesTelechargees ?? [])].sort()).toEqual([T1, T2].sort());
  });

  it('modifications hors connexion dans DEUX tournées : conservées, chacune envoyée dans SA tournée au retour du réseau', async () => {
    await R.sync();
    R.reseau.horsLigne = true;
    R.depot.modifier(D1, { remarque: 'Rouleur T1' });
    R.depot.modifier(D2, { remarque: 'Rouleur T2' });
    const D3 = uuid('d');
    R.depot.ajouter(D3, T2, { nom: 'NOUVEAU', adresse: '3 Rue Fictive' });
    await R.sync();
    expect(R.moteur.etat).toMatchObject({ statut: 'hors-connexion', enAttente: 3 });
    // Consultation hors connexion : tout reste disponible.
    expect(noms(R, T1)).toEqual(['ALPHA']);
    R.reseau.horsLigne = false;
    await R.sync();
    expect(R.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    expect(await serveur(D1)).toEqual([{ nom: 'ALPHA', remarque: 'Rouleur T1', tournee_id: T1, supprime_le: null }]);
    expect(await serveur(D2)).toEqual([{ nom: 'BRAVO', remarque: 'Rouleur T2', tournee_id: T2, supprime_le: null }]);
    expect(await serveur(D3)).toMatchObject([{ nom: 'NOUVEAU', tournee_id: T2 }]);
    await A.sync();
    expect(A.depot.destinataire(D2)?.remarque).toBe('Rouleur T2');
  });

  it('suppression tentée par le rouleur : refusée par le serveur, fiche rétablie, rien n’est perdu', async () => {
    await R.sync();
    R.depot.supprimer(D2);
    await R.sync();
    expect(R.depot.destinataire(D2)?.nom).toBe('BRAVO');
    expect(await serveur(D2)).toMatchObject([{ supprime_le: null }]);
  });

  it('tournée créée ensuite par l’ADMIN : reçue automatiquement', async () => {
    await R.sync();
    const T3 = uuid('b');
    A.depot.ajouterTournee(T3, 'Tournée 23');
    A.depot.ajouter(uuid('d'), T3, { nom: 'CHARLIE', adresse: '4 Rue Fictive' });
    await A.sync();
    await R.sync();
    expect(noms(R, T3)).toEqual(['CHARLIE']);
    expect(R.meta.lireDirect().tourneesTelechargees).toContain(T3);
  });

  it('téléphone ROULEUR retiré : accès refusé, données locales conservées (verrouillage côté application)', async () => {
    await R.sync();
    R.depot.modifier(D1, { remarque: 'En attente' });
    await A.reseau.revoquerAppareil(R.session);
    await R.sync();
    expect(R.moteur.etat.statut).toBe('acces-requis');
    expect(R.depot.destinataire(D1)?.remarque).toBe('En attente');
    expect(await serveur(D1)).toMatchObject([{ remarque: null }]);
  });
});

describe('Changement de rôle (ADMIN), sans réinscription', () => {
  it('ROULEUR -> FACTEUR : saisies d’une tournée devenue interdite jamais appliquées, conservées pour l’ADMIN ; autres tournées retirées localement', async () => {
    await R.sync();
    R.reseau.horsLigne = true;
    R.depot.modifier(D1, { remarque: 'Saisie T1' });
    R.depot.modifier(D2, { remarque: 'Saisie T2' });
    await R.sync();
    await A.reseau.definirRole(R.session, 'facteur', T2);
    R.reseau.horsLigne = false;
    await R.sync();
    // Tournée interdite : rien n'est appliqué sur le serveur.
    expect(await serveur(D1)).toMatchObject([{ remarque: null }]);
    // Tournée d'affectation : la saisie est envoyée normalement.
    expect(await serveur(D2)).toMatchObject([{ remarque: 'Saisie T2' }]);
    expect(tournees(R)).toEqual([T2]);
    expect(R.meta.lireDirect()).toMatchObject({ perimetre: T2, role: 'facteur' });
    expect(R.moteur.etat).toMatchObject({ enAttente: 0, horsTournee: 0, transmises: 1 });
    const anomalies = await s.admin("select tournee_id from tri.conflits where message = 'tournee-non-autorisee'");
    expect(anomalies).toEqual([{ tournee_id: T1 }]);
    // Données serveur des autres tournées intactes.
    expect(await serveur(D1)).toMatchObject([{ nom: 'ALPHA', supprime_le: null }]);
  });

  it('FACTEUR -> ROULEUR : saisie en attente envoyée, toutes les tournées reçues, rien de retiré', async () => {
    const F = new Telephone(s, uuid('a'));
    await inscrire(F, 'facteur', T1);
    await F.sync();
    expect(tournees(F)).toEqual([T1]);
    F.reseau.horsLigne = true;
    F.depot.modifier(D1, { remarque: 'Avant changement' });
    await F.sync();
    await A.reseau.definirRole(F.session, 'rouleur', null);
    F.reseau.horsLigne = false;
    await F.sync();
    expect(await serveur(D1)).toMatchObject([{ remarque: 'Avant changement' }]);
    expect(tournees(F)).toEqual([T1, T2].sort());
    expect(noms(F, T2)).toEqual(['BRAVO']);
    expect(F.meta.lireDirect()).toMatchObject({ perimetre: 'rouleur', role: 'rouleur' });
    // Sa tournée était déjà complète : jamais signalée « non téléchargée ».
    expect(F.meta.lireDirect().tourneesTelechargees).toContain(T1);
    expect(F.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0, transmises: 0 });
  });
});
