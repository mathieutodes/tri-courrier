// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, seedRueV3, tourneePrincipale } from '../db/testSupport';
import { createTournee, getPersons, getTourneeActiveId, setTourneeActiveId } from '../db/database';
import { __resetBoitesForTests, enregistrerBoite, lireBoites, nouvelleBoite } from '../db/boiteStore';
import { ligneDestinataire } from '../sync/modele';
import type { Boite } from '../types/boite';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests } from '../db/tourneeStore';
import { __resetControleurForTests, demarrerSynchronisation, initialiserMotDePasseLocal } from '../sync/controleur';
import App from '../App';

/**
 * Parcours FACTEUR et accès ADMIN (mode local, données FICTIVES) :
 *  - le facteur modifie une fiche (remarque) sans aucun mot de passe ;
 *  - la page ADMIN exige le mot de passe (créé à la première ouverture,
 *    sans toucher aux données) ; la suppression n'existe que dans ADMIN.
 */

let A = '';

function allerA(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  localStorage.clear();
  A = await tourneePrincipale();
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedPersonV3(A, personneBrute('a1', 'DUPONT', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3, colonne: 3 }));
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  __resetControleurForTests();
  await demarrerSynchronisation({ config: { mode: 'local' } });
  window.location.hash = '#/';
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
  localStorage.clear();
  __resetControleurForTests();
});

describe('Facteur : fiche', () => {
  it('modifier une fiche (remarque) par son ID, sans mot de passe, puis retour à la recherche', async () => {
    render(<App />);
    await screen.findByPlaceholderText('Nom ou prénom');
    allerA('#/fiche/a1');
    expect(await screen.findByText('Modifier la fiche')).not.toBeNull();
    const remarque = (await screen.findByPlaceholderText(/Boîte au nom de MARTIN/)) as HTMLTextAreaElement;
    fireEvent.change(remarque, { target: { value: 'Boîte au fond de la cour' } });
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect((await getPersons(A))[0].remarque).toBe('Boîte au fond de la cour');
  });

  it('fiche inexistante : message, aucun plantage', async () => {
    render(<App />);
    allerA('#/fiche/inconnue');
    expect(await screen.findByText(/Cette fiche n’existe plus/)).not.toBeNull();
  });

  it('bouton + de l’accueil : formulaire d’ajout (page facteur, pas la page ADMIN)', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une personne' }));
    expect(await screen.findByText('Ajouter un destinataire')).not.toBeNull();
    expect(screen.queryByLabelText('Mot de passe administrateur')).toBeNull();
  });
});

describe('Facteur : ajout avec choix de la tournée', () => {
  let B = '';
  beforeEach(async () => {
    B = (await createTournee('Tournée 21')).id;
    await setTourneeActiveId(A);
    await seedRueV3(B, 'rb', 'Rue Bravo');
    await seedPersonV3(B, personneBrute('b1', 'DURAND', { adresse: '8 Rue Bravo', rueId: 'rb', numeroRue: 8, colonne: 3 }));
    __resetTourneeStoreForTests();
    __resetPersonStoreForTests();
    __resetRueStoreForTests();
  });

  const tournee = () => screen.getByLabelText(/^Tournée/) as HTMLSelectElement;
  const rue = () => screen.getByLabelText(/^Rue/) as HTMLSelectElement;
  const libelles = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent);
  const saisir = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  async function ouvrir() {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une personne' }));
    await screen.findByLabelText(/^Nom/);
  }

  it('active présélectionnée ; rues de la destination ; enregistré dans B ; A reste active', async () => {
    await ouvrir();
    expect(tournee().value).toBe(A);
    expect(libelles(rue())).toContain('Rue Alpha');
    saisir(/^Nom/, 'GEDEON');
    saisir(/^Prénom/, 'Isley');
    saisir(/^Numéro \*/, '3');
    saisir(/^Rue/, 'ra');
    saisir(/^Colonne/, '4');

    fireEvent.change(tournee(), { target: { value: B } });
    await waitFor(() => expect(tournee().value).toBe(B));
    expect(libelles(rue())).toEqual(['— Choisir une rue —', 'Rue Bravo']);
    expect(rue().value).toBe('');
    expect((screen.getByLabelText(/^Colonne/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/^Nom/) as HTMLInputElement).value).toBe('GEDEON');
    expect((screen.getByLabelText(/^Prénom/) as HTMLInputElement).value).toBe('Isley');

    saisir(/^Numéro \*/, '8');
    saisir(/^Rue/, 'rb');
    saisir(/^Colonne/, '5');
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    expect(await screen.findByText('Destinataire ajouté à la tournée 21')).not.toBeNull();
    expect((await getPersons(B)).find((p) => p.nom === 'GEDEON')).toMatchObject({ rueId: 'rb', tourneeId: B, colonne: 5 });
    expect((await getPersons(A)).map((p) => p.nom)).toEqual(['DUPONT']);
    expect(await getTourneeActiveId()).toBe(A);
    expect(screen.getByLabelText(/^Tournée active/)).toMatchObject({ value: A });
  });

  it('doublon recherché dans la tournée de destination, ajout possible après confirmation', async () => {
    await ouvrir();
    fireEvent.change(tournee(), { target: { value: B } });
    await waitFor(() => expect(tournee().value).toBe(B));
    saisir(/^Nom/, 'durand');
    saisir(/^Numéro \*/, '8');
    saisir(/^Rue/, 'rb');
    saisir(/^Colonne/, '3');
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    expect(await screen.findByRole('dialog', { name: 'Doublon possible' })).not.toBeNull();
    expect(await getPersons(B)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'AJOUTER QUAND MÊME' }));
    await waitFor(async () => expect(await getPersons(B)).toHaveLength(2));
  });
});

async function ouvrirListeAdmin() {
  fireEvent.click(await screen.findByRole('button', { name: 'Base de données' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Paramètres' }));
  fireEvent.change(await screen.findByLabelText('Mot de passe administrateur'), { target: { value: 'mot-de-passe-local-fictif' } });
  fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'mot-de-passe-local-fictif' } });
  fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
  fireEvent.click(await screen.findByRole('button', { name: /Destinataires/ }));
  await screen.findAllByRole('button', { name: 'Modifier' });
}

describe('ADMIN : ajout dans une autre tournée', () => {
  it('même sélecteur, rues et doublons de la destination, tournée active conservée', async () => {
    const B = (await createTournee('21')).id;
    await setTourneeActiveId(A);
    await seedRueV3(B, 'rb', 'Rue Bravo');
    await seedPersonV3(B, personneBrute('b1', 'DURAND', { adresse: '8 Rue Bravo', rueId: 'rb', numeroRue: 8, colonne: 3 }));
    __resetTourneeStoreForTests();
    render(<App />);
    await ouvrirListeAdmin();
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une personne' }));
    const tournee = (await screen.findByLabelText(/^Tournée/)) as HTMLSelectElement;
    expect(tournee.value).toBe(A);
    fireEvent.change(tournee, { target: { value: B } });
    await waitFor(() => expect(tournee.value).toBe(B));
    expect([...(screen.getByLabelText(/^Rue/) as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'rb']);
    for (const [l, v] of [[/^Nom/, 'DURAND'], [/^Numéro \*/, '8'], [/^Rue/, 'rb'], [/^Colonne/, '3']] as const) {
      fireEvent.change(screen.getByLabelText(l), { target: { value: v } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    fireEvent.click(await screen.findByRole('button', { name: 'AJOUTER QUAND MÊME' }));
    expect(await screen.findByText('Destinataire ajouté à la tournée 21')).not.toBeNull();
    expect(await getPersons(B)).toHaveLength(2);
    expect(await getPersons(A)).toHaveLength(1);
    expect(await getTourneeActiveId()).toBe(A);
  });
});

describe('Rattachement à la boîte aux lettres', () => {
  let boite: Boite;
  // Boîte avec colonne ET logement : non représentable telle quelle dans le formulaire.
  const lieu = { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3, panneau: 1, colonne: 3, logement: 'A12' };
  beforeEach(async () => {
    __resetBoitesForTests();
    boite = await enregistrerBoite(nouvelleBoite(A, lieu));
    await seedPersonV3(A, personneBrute('a1', 'DUPONT', { ...lieu, boiteId: boite.id }));
    await seedPersonV3(A, personneBrute('a2', 'MARTIN', { ...lieu, boiteId: boite.id }));
  });
  const fiche = async (id: string) => (await getPersons(A)).find((p) => p.id === id)!;
  const saisir = (l: RegExp, value: string) => fireEvent.change(screen.getByLabelText(l), { target: { value } });
  const enregistrer = () => fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));

  const ouvertures: [string, () => Promise<void>][] = [
    ['facteur', async () => allerA('#/fiche/a1')],
    ['ADMIN', async () => {
      await ouvrirListeAdmin();
      fireEvent.click(screen.getAllByRole('button', { name: 'Modifier' })[0]);
    }],
  ];

  it.each(ouvertures)('%s : nom, prénom, remarque, réexpédition → boîte et emplacement conservés', async (_, ouvrir) => {
    render(<App />);
    await ouvrir();
    await screen.findByLabelText(/^Nom/);
    saisir(/^Nom/, 'DUPOND');
    saisir(/^Prénom/, 'Jean');
    saisir(/^Remarque/, 'Au fond');
    fireEvent.click(screen.getByLabelText('Réexpédition'));
    enregistrer();
    await waitFor(async () => expect((await fiche('a1')).nom).toBe('DUPOND'));
    const p = await fiche('a1');
    expect(p).toMatchObject({ ...lieu, boiteId: boite.id, prenom: 'Jean', remarque: 'Au fond', reexpedition: true });
    expect(ligneDestinataire(p as Parameters<typeof ligneDestinataire>[0])).toMatchObject({ boite_id: boite.id });
  });

  it.each(ouvertures)('%s : emplacement incompatible → confirmation ; boîte et autres occupants intacts', async (_, ouvrir) => {
    render(<App />);
    await ouvrir();
    await screen.findByLabelText(/^Nom/);
    saisir(/^Colonne/, '9');
    enregistrer();
    await screen.findByRole('dialog', { name: 'Boîte aux lettres' });
    expect(await fiche('a1')).toMatchObject({ colonne: 3, boiteId: boite.id });
    fireEvent.click(screen.getByRole('button', { name: 'DÉTACHER ET ENREGISTRER' }));
    await waitFor(async () => expect((await fiche('a1')).colonne).toBe(9));
    expect((await fiche('a1')).boiteId).toBeUndefined();
    expect(await fiche('a2')).toMatchObject({ ...lieu, boiteId: boite.id });
    expect(await lireBoites(A)).toEqual([boite]);
  });
});

describe('Accès ADMIN (mode local)', () => {
  it('carnet : liste sans mot de passe ni suppression ; roue dentée : mot de passe demandé, la liste reste en place', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Base de données' }));
    expect(await screen.findByText('DUPONT')).not.toBeNull();
    expect(window.location.hash).toBe('#/base');
    expect(screen.queryByLabelText('Mot de passe administrateur')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();

    // Fiche individuelle, puis retour à la liste.
    fireEvent.click(screen.getByRole('button', { name: 'Consulter' }));
    expect(screen.getByText('COLONNE')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Destinataires' }));

    const roue = () => fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    roue();
    expect(screen.getByText('Créer le mot de passe administrateur')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ANNULER' }));
    expect(screen.queryByLabelText('Mot de passe administrateur')).toBeNull();
    expect(screen.getByText('DUPONT')).not.toBeNull();

    roue();
    fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'autre-saisie-fictive' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    expect(await screen.findByText('Les deux saisies ne correspondent pas.')).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    expect(await screen.findByText(/Session administrateur jusqu’à/)).not.toBeNull();

    // Session active : accès direct ; suppression réservée à l'ADMIN.
    fireEvent.click(screen.getByRole('button', { name: /Destinataires/ }));
    expect(screen.getByRole('button', { name: 'Supprimer' })).not.toBeNull();
    roue();
    expect(screen.getByText('Zone de danger')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    allerA('#/base');
    await screen.findByText('DUPONT');
    roue();
    fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: 'mauvais-mot-de-passe' } });
    fireEvent.click(screen.getByRole('button', { name: 'OUVRIR LA SESSION ADMIN' }));
    expect(await screen.findByText('Mot de passe incorrect.')).not.toBeNull();
    expect(screen.getByText('DUPONT')).not.toBeNull();
    expect(screen.queryByText('Zone de danger')).toBeNull();
  });

  it('expiration de la session : réglages et suppressions refermés, liste conservée', async () => {
    render(<App />);
    allerA('#/base');
    await screen.findByText('DUPONT');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      act(() => void initialiserMotDePasseLocal('mot-de-passe-local-fictif', 'mot-de-passe-local-fictif'));
      fireEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
      expect(screen.getByText('Supprimer DUPONT ?')).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
      expect(screen.getByText('Zone de danger')).not.toBeNull();
      act(() => void vi.advanceTimersByTime(12 * 3600_000 + 1000));
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByText('Zone de danger')).toBeNull();
    expect(screen.queryByText('Supprimer DUPONT ?')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Accès aux paramètres' })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ANNULER' }));
    expect(screen.getByText('DUPONT')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
  });
});

describe('Page PARAMÈTRES (roue dentée)', () => {
  async function ouvrirAdmin() {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Base de données' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Paramètres' }));
    fireEvent.change(await screen.findByLabelText('Mot de passe administrateur'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    fireEvent.click(await screen.findByRole('button', { name: /Destinataires/ }));
    await screen.findByText('DUPONT');
  }

  it('adresse ouverte directement sans session ADMIN : mot de passe demandé, aucun réglage visible', async () => {
    window.location.hash = '#/admin/parametres';
    render(<App />);
    expect(await screen.findByText('Créer le mot de passe administrateur')).not.toBeNull();
    expect(screen.queryByText('Gestion des données')).toBeNull();
  });

  it('la liste ne contient plus les outils ; la roue dentée ouvre les sections façon iOS', async () => {
    await ouvrirAdmin();
    expect(screen.queryByText(/Supprimer tous les destinataires/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Se déconnecter' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    for (const titre of ['Gestion des données', 'Équipe et synchronisation', 'Zone de danger', 'Session administrateur']) {
      expect(screen.getByText(titre)).not.toBeNull();
    }
    expect(screen.getByRole('button', { name: /Gérer les tournées/ })).not.toBeNull();
    expect(screen.getByRole('button', { name: /Sauvegardes et restaurations/ })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Se déconnecter' })).not.toBeNull();
  });

  it('retour vers la liste : recherche conservée', async () => {
    await ouvrirAdmin();
    fireEvent.change(screen.getByPlaceholderText('Rechercher nom, prénom, adresse…'), { target: { value: 'DUP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Destinataires/ }));
    expect((screen.getByPlaceholderText('Rechercher nom, prénom, adresse…') as HTMLInputElement).value).toBe('DUP');
    expect(screen.getByText('DUPONT')).not.toBeNull();
  });
});


describe('Doublons', () => {
  it('modification qui recrée un doublon exact (faute corrigée) : signalée, jamais bloquante', async () => {
    await seedPersonV3(A, personneBrute('a2', 'DUPOND', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3, colonne: 3 }));
    __resetPersonStoreForTests();
    render(<App />);
    await screen.findByPlaceholderText('Nom ou prénom');
    allerA('#/fiche/a2');
    expect(await screen.findByText('Modifier la fiche')).not.toBeNull();
    fireEvent.change(await screen.findByLabelText(/^Nom/), { target: { value: 'DUPONT' } });
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    expect(await screen.findByRole('dialog', { name: 'Doublon possible' })).not.toBeNull();
    expect(screen.getByText(/Gérer les doublons/)).not.toBeNull();
    expect((await getPersons(A)).find((p) => p.id === 'a2')?.nom).toBe('DUPOND');
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER QUAND MÊME' }));
    await waitFor(async () => expect((await getPersons(A)).find((p) => p.id === 'a2')?.nom).toBe('DUPONT'));
  });

  it('ADMIN : Gérer les doublons, sélection des exacts sans conflit, fusion, compte rendu, compteur actualisé', async () => {
    await seedPersonV3(A, personneBrute('a2', 'Dupont', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3, colonne: 3, logement: '12', remarque: 'Interphone HS' }));
    await seedPersonV3(A, personneBrute('a3', 'DUPONT', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3, colonne: 3, rfx: true }));
    __resetPersonStoreForTests();
    render(<App />);
    await ouvrirListeAdmin();
    fireEvent.click(await screen.findByRole('button', { name: 'Paramètres' }));
    fireEvent.click(await screen.findByRole('button', { name: /Gérer les doublons/ }));
    expect(await screen.findByText('groupes exacts')).not.toBeNull();
    await screen.findByRole('button', { name: /SÉLECTIONNER LES EXACTS SANS CONFLIT \(1\)/ });
    fireEvent.click(screen.getByRole('button', { name: /SÉLECTIONNER LES EXACTS SANS CONFLIT/ }));
    fireEvent.click(screen.getByRole('button', { name: /FUSIONNER LA SÉLECTION \(1\)/ }));
    const dialogue = await screen.findByRole('dialog', { name: 'Fusion en masse' });
    expect(dialogue.textContent).toContain('2 fiches redondantes retirées');
    fireEvent.click(screen.getByRole('button', { name: 'FUSIONNER' }));
    const cr = await screen.findByRole('dialog', { name: 'Compte rendu de fusion' });
    expect(cr.textContent).toContain('1 groupe fusionné');
    expect(cr.textContent).toContain('2 fiches redondantes retirées');
    const restants = await getPersons(A);
    expect(restants).toHaveLength(1);
    expect(restants[0]).toMatchObject({ logement: '12', remarque: 'Interphone HS', rfx: true });
    fireEvent.click(screen.getByRole('button', { name: 'FERMER' }));
    expect(await screen.findByText('Aucun doublon détecté.')).not.toBeNull();
    expect(await screen.findByText(/Fiches d’origine : /)).not.toBeNull();
  });
});
